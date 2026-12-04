import { describe, expect, it } from "vitest";
import type { AccountDto, MessageSummary } from "../src/rpc-contract.js";
import {
  applyOptimisticAccountDeltas,
  applyOptimisticCounterDeltas,
  applyOptimisticOverlay,
  type FolderCounterSnapshot,
  type OptimisticMessagePatch,
  type OptimisticTombstone,
} from "../src/ui/optimistic.js";
import {
  evaluateSwipeRelease,
  getCardSwipeCapabilities,
  getSwipeThresholds,
  resolveSwipeArmedState,
  stepSpring,
} from "../src/ui/swipe-gesture.js";

const makeMsg = (overrides: Partial<MessageSummary> = {}): MessageSummary => ({
  id: "acc1:m1",
  accountId: "acc1",
  accountEmail: "user@example.com",
  accountColor: "#3b82f6",
  accountProvider: "gmail_oauth",
  gmailId: "m1",
  threadId: "t1",
  threadCount: 1,
  subject: "Hello",
  fromName: "Alice",
  fromEmail: "alice@example.com",
  replyTo: "",
  toAddr: "user@example.com",
  ccAddr: "",
  snippet: "Snippet",
  dateMs: 1_700_000_000_000,
  isUnread: true,
  isStarred: false,
  inSent: false,
  inTrash: false,
  snoozedUntil: null,
  hasAttachments: false,
  hasListId: false,
  hasUnsubscribe: false,
  ...overrides,
});

const makeCounts = (
  overrides: Partial<FolderCounterSnapshot> = {},
): FolderCounterSnapshot => ({
  inboxTotal: 10,
  unreadTotal: 4,
  starredTotal: 2,
  starredUnreadTotal: 1,
  snoozedTotal: 1,
  snoozedUnreadTotal: 0,
  archiveTotal: 20,
  archiveUnreadTotal: 3,
  trashTotal: 5,
  trashUnreadTotal: 1,
  ...overrides,
});

const makeAcc = (overrides: Partial<AccountDto> = {}): AccountDto => ({
  id: "acc1",
  provider: "gmail_oauth",
  email: "user@example.com",
  displayName: "User",
  color: "#3b82f6",
  canSend: true,
  notifyEnabled: true,
  syncIntervalMin: 5,
  signature: "",
  lastSyncAt: null,
  lastError: null,
  inboxCount: 10,
  unreadCount: 4,
  starredCount: 2,
  starredUnreadCount: 1,
  snoozedCount: 1,
  snoozedUnreadCount: 0,
  sentCount: 5,
  draftsCount: 0,
  archiveCount: 20,
  archiveUnreadCount: 3,
  trashCount: 5,
  trashUnreadCount: 1,
  ...overrides,
});

describe("optimistic UI overlay & counter reconciliation", () => {
  it("suppresses tombstoned messages during background sync until expiry", () => {
    const msgs = [makeMsg({ id: "m1" }), makeMsg({ id: "m2" })];
    const tombstones = new Map<string, OptimisticTombstone>([
      ["m1", { folder: "inbox", expiresAt: 2000 }],
    ]);
    const patches = new Map<string, OptimisticMessagePatch>();

    const active = applyOptimisticOverlay(
      msgs,
      tombstones,
      patches,
      "inbox",
      false,
      1000,
    );
    expect(active.map((m) => m.id)).toEqual(["m2"]);

    // After TTL expires, tombstone is pruned automatically
    const expired = applyOptimisticOverlay(
      msgs,
      tombstones,
      patches,
      "inbox",
      false,
      3000,
    );
    expect(expired.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(tombstones.size).toBe(0);
  });

  it("applies read/star patches and filters important & onlyUnread views", () => {
    const msgs = [
      makeMsg({ id: "m1", isUnread: true, isStarred: true }),
      makeMsg({ id: "m2", isUnread: true, isStarred: true }),
    ];
    const tombstones = new Map<string, OptimisticTombstone>();
    const patches = new Map<string, OptimisticMessagePatch>([
      ["m1", { isUnread: false, isStarred: false, expiresAt: 5000 }],
    ]);

    const unreadInbox = applyOptimisticOverlay(
      msgs,
      tombstones,
      patches,
      "inbox",
      true,
      1000,
    );
    expect(unreadInbox.map((m) => m.id)).toEqual(["m2"]);

    const starredView = applyOptimisticOverlay(
      msgs,
      tombstones,
      patches,
      "important",
      false,
      1000,
    );
    expect(starredView.map((m) => m.id)).toEqual(["m2"]);
  });

  it("reconciles global and per-account counters on archive, trash, restore, read & star", () => {
    const base = makeCounts();
    const unreadStarred = makeMsg({ isUnread: true, isStarred: true });

    const archived = applyOptimisticCounterDeltas(
      base,
      [unreadStarred],
      "inbox",
      "archive",
    );
    expect(archived.inboxTotal).toBe(9);
    expect(archived.unreadTotal).toBe(3);
    expect(archived.archiveTotal).toBe(21);
    expect(archived.archiveUnreadTotal).toBe(4);

    const trashed = applyOptimisticCounterDeltas(
      base,
      [unreadStarred],
      "inbox",
      "trash",
    );
    expect(trashed.inboxTotal).toBe(9);
    expect(trashed.trashTotal).toBe(6);
    expect(trashed.starredTotal).toBe(1);
    expect(trashed.starredUnreadTotal).toBe(0);

    const restored = applyOptimisticCounterDeltas(
      base,
      [unreadStarred],
      "archive",
      "restore",
    );
    expect(restored.archiveTotal).toBe(19);
    expect(restored.inboxTotal).toBe(11);
    expect(restored.unreadTotal).toBe(5);

    const accAfterTrash = applyOptimisticAccountDeltas(
      [makeAcc()],
      [unreadStarred],
      "inbox",
      "trash",
    );
    expect(accAfterTrash[0]?.inboxCount).toBe(9);
    expect(accAfterTrash[0]?.unreadCount).toBe(3);
  });
});

describe("120fps swipe threshold-snap, hysteresis & spring physics", () => {
  it("arms at 50% width and uses hysteresis band (~42%) for smooth reversible cancel", () => {
    const caps = getCardSwipeCapabilities("inbox", false);
    const width = 375;
    const { armPx, disarmPx } = getSwipeThresholds(width);
    expect(armPx).toBe(188);
    expect(disarmPx).toBeLessThan(armPx);

    // Below armPx (e.g. 35% = 131px) -> still tracking finger, NOT armed yet
    expect(
      resolveSwipeArmedState({
        rawDx: 131,
        cardWidth: width,
        caps,
        prevArmed: null,
      }),
    ).toBeNull();

    // Crosses 50% (armPx) -> armed for Archive ("хлоп!")
    expect(
      resolveSwipeArmedState({
        rawDx: armPx + 2,
        cardWidth: width,
        caps,
        prevArmed: null,
      }),
    ).toBe("archive");

    // Pulled slightly back into hysteresis band (between disarmPx and armPx) -> stays armed (no flicker)
    expect(
      resolveSwipeArmedState({
        rawDx: disarmPx + 4,
        cardWidth: width,
        caps,
        prevArmed: "archive",
      }),
    ).toBe("archive");

    // Pulled back below disarmPx -> cleanly disarms (user changed mind!)
    expect(
      resolveSwipeArmedState({
        rawDx: disarmPx - 4,
        cardWidth: width,
        caps,
        prevArmed: "archive",
      }),
    ).toBeNull();
  });

  it("commits on armed release or decisive fast flick past 38%, cancels on normal partial release", () => {
    const caps = getCardSwipeCapabilities("inbox", false);
    expect(
      evaluateSwipeRelease({
        rawDx: 195,
        velocityX: 0,
        cardWidth: 375,
        caps,
        armedIntent: "archive",
      }),
    ).toBe("archive");

    // Fast left flick past 38% (143px) at >950px/s commits Delete
    expect(
      evaluateSwipeRelease({
        rawDx: -155,
        velocityX: -1100,
        cardWidth: 375,
        caps,
        armedIntent: null,
      }),
    ).toBe("delete");

    // Moderate drag below 50% cancels cleanly
    expect(
      evaluateSwipeRelease({
        rawDx: -130,
        velocityX: -300,
        cardWidth: 375,
        caps,
        armedIntent: null,
      }),
    ).toBeNull();
  });

  it("converges critically-damped rAF spring cleanly to target", () => {
    let value = 0;
    let velocity = 0;
    let settled = false;
    for (let i = 0; i < 90; i += 1) {
      const next = stepSpring({
        value,
        velocity,
        target: 375,
        stiffness: 150,
        damping: 24,
        dtSec: 1 / 60,
      });
      value = next.value;
      velocity = next.velocity;
      settled = next.settled;
      if (settled) break;
    }
    expect(settled).toBe(true);
    expect(value).toBe(375);
  });
});
