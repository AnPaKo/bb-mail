import { describe, expect, it } from "vitest";
import {
  EMAIL_SCALE_MIN,
  computeEmailFitScale,
} from "../src/ui/email-scale.js";
import {
  CONTAINER_COMPACT_MAX_PX,
  CONTAINER_WIDE_MIN_PX,
  getTabDisplayLabel,
  resolveCompactScreen,
  resolveLayoutMode,
  shouldAdvanceToNextOnRemove,
  shouldAllowPointerFolderDrag,
  shouldAutoSelectFirstMessage,
} from "../src/ui/mobile-nav.js";
import {
  SWIPE_EDGE_BACK_GUARD_PX,
  SWIPE_MAX_OFFSET_PX,
  canStartCardSwipe,
  clampSwipeOffset,
  evaluateSwipeCommit,
  getCardSwipeCapabilities,
  resolveSwipeAxisLock,
} from "../src/ui/swipe-gesture.js";

describe("mobile-nav layout & navigation invariants", () => {
  it("resolves 3 layout modes from viewport flags and actual container width", () => {
    expect(resolveLayoutMode(true, false)).toBe("compact");
    expect(resolveLayoutMode(true, true)).toBe("compact");
    expect(resolveLayoutMode(false, false)).toBe("medium");
    expect(resolveLayoutMode(false, true)).toBe("wide");

    // Narrow plugin panel inside split BB shell falls back cleanly to compact/medium
    expect(resolveLayoutMode(false, false, 448)).toBe("compact");
    expect(resolveLayoutMode(false, true, CONTAINER_COMPACT_MAX_PX)).toBe("compact");
    expect(resolveLayoutMode(false, true, CONTAINER_COMPACT_MAX_PX + 1)).toBe("medium");
    expect(resolveLayoutMode(false, true, CONTAINER_WIDE_MIN_PX - 1)).toBe("medium");
    expect(resolveLayoutMode(false, true, CONTAINER_WIDE_MIN_PX)).toBe("wide");
  });

  it("disables auto-select and auto-advance only on compact phones", () => {
    expect(shouldAutoSelectFirstMessage("compact")).toBe(false);
    expect(shouldAutoSelectFirstMessage("medium")).toBe(true);
    expect(shouldAutoSelectFirstMessage("wide")).toBe(true);

    expect(shouldAdvanceToNextOnRemove("compact")).toBe(false);
    expect(shouldAdvanceToNextOnRemove("medium")).toBe(true);
    expect(shouldAdvanceToNextOnRemove("wide")).toBe(true);
  });

  it("gates pointer folder drag-and-drop strictly to wide + mouse", () => {
    expect(shouldAllowPointerFolderDrag("wide", "mouse")).toBe(true);
    expect(shouldAllowPointerFolderDrag("wide", "touch")).toBe(false);
    expect(shouldAllowPointerFolderDrag("wide", "pen")).toBe(false);
    expect(shouldAllowPointerFolderDrag("medium", "mouse")).toBe(false);
    expect(shouldAllowPointerFolderDrag("compact", "mouse")).toBe(false);
    expect(shouldAllowPointerFolderDrag("compact", "touch")).toBe(false);
  });

  it("derives compact mobile screens with correct priority", () => {
    expect(
      resolveCompactScreen({
        showOnboarding: true,
        composeOpen: false,
        tab: "inbox",
        selectedId: null,
      }),
    ).toBe("onboarding");

    expect(
      resolveCompactScreen({
        showOnboarding: false,
        composeOpen: true,
        tab: "inbox",
        selectedId: "msg-1",
      }),
    ).toBe("compose");

    expect(
      resolveCompactScreen({
        showOnboarding: false,
        composeOpen: false,
        tab: "inbox",
        selectedId: "msg-1",
      }),
    ).toBe("reader");

    expect(
      resolveCompactScreen({
        showOnboarding: false,
        composeOpen: false,
        tab: "inbox",
        selectedId: null,
      }),
    ).toBe("list");

    expect(
      resolveCompactScreen({
        showOnboarding: false,
        composeOpen: false,
        tab: "rules",
        selectedId: "msg-1",
      }),
    ).toBe("secondary");
  });

  it("formats folder labels and server search header cleanly", () => {
    expect(getTabDisplayLabel("inbox", null)).toBe("Inbox");
    expect(getTabDisplayLabel("important", null)).toBe("Starred");
    expect(getTabDisplayLabel("inbox", "invoice")).toBe("Search: invoice");
  });
});

describe("email-scale smart fit-to-width math", () => {
  it("scales 640px marketing HTML tables cleanly on 375px phones", () => {
    const res = computeEmailFitScale({
      contentWidth: 640,
      contentHeight: 1000,
      containerWidth: 375,
      plainOnly: false,
      fitToWidth: true,
    });
    expect(res.scaled).toBe(true);
    expect(res.scale).toBeCloseTo(375 / 640, 4);
    expect(res.scaledHeight).toBe(Math.ceil((1000 * 375) / 640));
  });

  it("leaves fluid/narrow emails and plain text emails unscaled", () => {
    expect(
      computeEmailFitScale({
        contentWidth: 375,
        contentHeight: 500,
        containerWidth: 375,
        plainOnly: false,
        fitToWidth: true,
      }),
    ).toEqual({ scale: 1, scaled: false, scaledHeight: 500 });

    expect(
      computeEmailFitScale({
        contentWidth: 640,
        contentHeight: 500,
        containerWidth: 375,
        plainOnly: true,
        fitToWidth: true,
      }),
    ).toEqual({ scale: 1, scaled: false, scaledHeight: 500 });
  });

  it("respects user toggle to 100% original width while still reporting scaled capability", () => {
    const res = computeEmailFitScale({
      contentWidth: 640,
      contentHeight: 900,
      containerWidth: 375,
      plainOnly: false,
      fitToWidth: false,
    });
    expect(res).toEqual({ scale: 1, scaled: true, scaledHeight: 900 });
  });

  it("clamps extremely wide emails to EMAIL_SCALE_MIN and skips desktop widths", () => {
    const tiny = computeEmailFitScale({
      contentWidth: 2000,
      contentHeight: 1000,
      containerWidth: 360,
      plainOnly: false,
      fitToWidth: true,
    });
    expect(tiny.scale).toBe(EMAIL_SCALE_MIN);

    const desktop = computeEmailFitScale({
      contentWidth: 900,
      contentHeight: 800,
      containerWidth: 800,
      plainOnly: false,
      fitToWidth: true,
    });
    expect(desktop.scaled).toBe(false);
    expect(desktop.scale).toBe(1);
  });
});

describe("swipe-gesture touch ergonomics & OS back-swipe safety", () => {
  it("blocks swipe initiation inside the 32px OS left-edge back-swipe deadzone", () => {
    expect(canStartCardSwipe(0)).toBe(false);
    expect(canStartCardSwipe(SWIPE_EDGE_BACK_GUARD_PX - 1)).toBe(false);
    expect(canStartCardSwipe(SWIPE_EDGE_BACK_GUARD_PX)).toBe(true);
    expect(canStartCardSwipe(120)).toBe(true);
  });

  it("locks axis accurately so vertical scrolling never triggers horizontal swipe", () => {
    expect(resolveSwipeAxisLock(3, 4)).toBe("pending");
    expect(resolveSwipeAxisLock(6, 20)).toBe("vertical");
    expect(resolveSwipeAxisLock(18, 16)).toBe("vertical");
    expect(resolveSwipeAxisLock(30, 8)).toBe("horizontal");
    expect(resolveSwipeAxisLock(-35, 10)).toBe("horizontal");
  });

  it("protects Trash from swipe-left deletion and switches right-swipe to restore", () => {
    const inboxCaps = getCardSwipeCapabilities("inbox", false);
    expect(inboxCaps).toEqual({ left: "delete", right: "archive" });

    const trashCaps = getCardSwipeCapabilities("trash", true);
    expect(trashCaps).toEqual({ left: null, right: "restore" });
    expect(clampSwipeOffset(-120, trashCaps)).toBe(0);

    const archiveCaps = getCardSwipeCapabilities("archive", false);
    expect(archiveCaps).toEqual({ left: "delete", right: "restore" });
  });

  it("applies rubber-band clamping and commits only past threshold", () => {
    const caps = getCardSwipeCapabilities("inbox", false);
    expect(clampSwipeOffset(-400, caps)).toBe(-SWIPE_MAX_OFFSET_PX);
    expect(clampSwipeOffset(400, caps)).toBe(SWIPE_MAX_OFFSET_PX);

    expect(
      evaluateSwipeCommit({ offsetX: -50, cardWidth: 375, caps }),
    ).toBeNull();
    expect(
      evaluateSwipeCommit({ offsetX: -120, cardWidth: 375, caps }),
    ).toBe("delete");
    expect(
      evaluateSwipeCommit({ offsetX: 120, cardWidth: 375, caps }),
    ).toBe("archive");
  });
});
