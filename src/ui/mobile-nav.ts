import { isMailFolder, type TabKey } from "./format.js";

export type LayoutMode = "compact" | "medium" | "wide";

export type CompactScreen = "onboarding" | "compose" | "reader" | "list" | "secondary";

export const CONTAINER_COMPACT_MAX_PX = 679;
export const CONTAINER_WIDE_MIN_PX = 960;

export const resolveLayoutMode = (
  isCompactViewport: boolean,
  isWideViewport: boolean,
  containerWidth?: number | null,
): LayoutMode => {
  if (isCompactViewport) return "compact";
  if (
    typeof containerWidth === "number" &&
    Number.isFinite(containerWidth) &&
    containerWidth > 0
  ) {
    if (containerWidth <= CONTAINER_COMPACT_MAX_PX) return "compact";
    return containerWidth >= CONTAINER_WIDE_MIN_PX ? "wide" : "medium";
  }
  return isWideViewport ? "wide" : "medium";
};

export const shouldAutoSelectFirstMessage = (mode: LayoutMode): boolean =>
  mode !== "compact";

export const shouldAdvanceToNextOnRemove = (mode: LayoutMode): boolean =>
  mode !== "compact";

export const shouldAllowPointerFolderDrag = (
  mode: LayoutMode,
  pointerType: string,
): boolean => mode === "wide" && pointerType === "mouse";

export const resolveCompactScreen = (args: {
  showOnboarding: boolean;
  composeOpen: boolean;
  tab: TabKey;
  selectedId: string | null;
}): CompactScreen => {
  if (args.composeOpen) return "compose";
  if (args.showOnboarding) return "onboarding";
  if (!isMailFolder(args.tab)) return "secondary";
  if (args.selectedId !== null) return "reader";
  return "list";
};

export const getTabDisplayLabel = (
  tab: TabKey,
  serverSearchQuery: string | null,
): string => {
  if (serverSearchQuery) return `Search: ${serverSearchQuery}`;
  switch (tab) {
    case "inbox":
      return "Inbox";
    case "important":
      return "Starred";
    case "snoozed":
      return "Snoozed";
    case "sent":
      return "Sent";
    case "drafts":
      return "Drafts";
    case "archive":
      return "Archive";
    case "trash":
      return "Trash";
    case "rules":
      return "Rules";
    case "accounts":
      return "Accounts";
  }
};
