import type { AccountDto, MessageSummary } from "../rpc-contract.js";
import type { TabKey } from "./format.js";

export interface OptimisticTombstone {
  folder: TabKey | "*";
  expiresAt: number;
}

export interface OptimisticMessagePatch {
  isUnread?: boolean;
  isStarred?: boolean;
  expiresAt: number;
}

export type OptimisticFolderAction =
  | "archive"
  | "trash"
  | "unimportant"
  | "spam"
  | "snooze"
  | "restore"
  | "read"
  | "unread"
  | "star"
  | "unstar";

export interface FolderCounterSnapshot {
  inboxTotal: number;
  unreadTotal: number;
  starredTotal: number;
  starredUnreadTotal: number;
  snoozedTotal: number;
  snoozedUnreadTotal: number;
  archiveTotal: number;
  archiveUnreadTotal: number;
  trashTotal: number;
  trashUnreadTotal: number;
}

const clampZero = (n: number): number => (n < 0 ? 0 : n);

/**
 * Applies active in-flight tombstones and optimistic field patches on top of a
 * freshly loaded message list so background sync / realtime polls can never
 * resurrect a just-removed email or flicker a star/read toggle.
 */
export const applyOptimisticOverlay = (
  messages: MessageSummary[],
  tombstones: Map<string, OptimisticTombstone>,
  patches: Map<string, OptimisticMessagePatch>,
  currentTab: TabKey,
  onlyUnread: boolean,
  now = Date.now(),
): MessageSummary[] => {
  // Prune expired entries first
  for (const [id, t] of tombstones) {
    if (t.expiresAt <= now) tombstones.delete(id);
  }
  for (const [id, p] of patches) {
    if (p.expiresAt <= now) patches.delete(id);
  }

  if (tombstones.size === 0 && patches.size === 0) return messages;

  const result: MessageSummary[] = [];
  for (const msg of messages) {
    const tomb = tombstones.get(msg.id);
    if (tomb && (tomb.folder === "*" || tomb.folder === currentTab)) {
      continue;
    }

    const patch = patches.get(msg.id);
    if (!patch) {
      result.push(msg);
      continue;
    }

    const nextUnread = patch.isUnread ?? msg.isUnread;
    const nextStarred = patch.isStarred ?? msg.isStarred;

    if (currentTab === "important" && !nextStarred) continue;
    if (currentTab === "inbox" && onlyUnread && !nextUnread) continue;

    if (nextUnread !== msg.isUnread || nextStarred !== msg.isStarred) {
      result.push({ ...msg, isUnread: nextUnread, isStarred: nextStarred });
    } else {
      result.push(msg);
    }
  }
  return result;
};

/**
 * Computes optimistic next global folder counts for instant sidebar badge feedback.
 */
export const applyOptimisticCounterDeltas = (
  prev: FolderCounterSnapshot,
  affected: Pick<MessageSummary, "isUnread" | "isStarred">[],
  currentTab: TabKey,
  action: OptimisticFolderAction,
): FolderCounterSnapshot => {
  if (affected.length === 0) return prev;
  const next: FolderCounterSnapshot = { ...prev };
  const totalCount = affected.length;
  const unreadCount = affected.filter((m) => m.isUnread).length;
  const readCount = totalCount - unreadCount;
  const unstarredCount = affected.filter((m) => !m.isStarred).length;
  const unstarredUnreadCount = affected.filter(
    (m) => !m.isStarred && m.isUnread,
  ).length;
  const starredCount = affected.filter((m) => m.isStarred).length;
  const starredUnreadCount = affected.filter(
    (m) => m.isStarred && m.isUnread,
  ).length;

  const removeFromSourceFolder = () => {
    if (currentTab === "inbox") {
      next.inboxTotal = clampZero(next.inboxTotal - totalCount);
      next.unreadTotal = clampZero(next.unreadTotal - unreadCount);
    } else if (currentTab === "archive") {
      next.archiveTotal = clampZero(next.archiveTotal - totalCount);
      next.archiveUnreadTotal = clampZero(next.archiveUnreadTotal - unreadCount);
    } else if (currentTab === "trash") {
      next.trashTotal = clampZero(next.trashTotal - totalCount);
      next.trashUnreadTotal = clampZero(next.trashUnreadTotal - unreadCount);
    } else if (currentTab === "snoozed") {
      next.snoozedTotal = clampZero(next.snoozedTotal - totalCount);
      next.snoozedUnreadTotal = clampZero(next.snoozedUnreadTotal - unreadCount);
    }
  };

  if (action === "archive") {
    removeFromSourceFolder();
    if (currentTab !== "archive") {
      next.archiveTotal += totalCount;
      next.archiveUnreadTotal += unreadCount;
    }
  } else if (action === "trash" || action === "unimportant") {
    removeFromSourceFolder();
    if (currentTab !== "trash") {
      next.trashTotal += totalCount;
      next.trashUnreadTotal += unreadCount;
    }
    if (starredCount > 0) {
      next.starredTotal = clampZero(next.starredTotal - starredCount);
      next.starredUnreadTotal = clampZero(
        next.starredUnreadTotal - starredUnreadCount,
      );
    }
  } else if (action === "spam") {
    removeFromSourceFolder();
    if (starredCount > 0) {
      next.starredTotal = clampZero(next.starredTotal - starredCount);
      next.starredUnreadTotal = clampZero(
        next.starredUnreadTotal - starredUnreadCount,
      );
    }
  } else if (action === "snooze") {
    removeFromSourceFolder();
    if (currentTab !== "snoozed") {
      next.snoozedTotal += totalCount;
      next.snoozedUnreadTotal += unreadCount;
    }
  } else if (action === "restore") {
    removeFromSourceFolder();
    if (currentTab !== "inbox") {
      next.inboxTotal += totalCount;
      next.unreadTotal += unreadCount;
    }
  } else if (action === "read") {
    if (unreadCount > 0) {
      if (currentTab === "inbox") {
        next.unreadTotal = clampZero(next.unreadTotal - unreadCount);
      } else if (currentTab === "archive") {
        next.archiveUnreadTotal = clampZero(
          next.archiveUnreadTotal - unreadCount,
        );
      } else if (currentTab === "trash") {
        next.trashUnreadTotal = clampZero(next.trashUnreadTotal - unreadCount);
      } else if (currentTab === "snoozed") {
        next.snoozedUnreadTotal = clampZero(
          next.snoozedUnreadTotal - unreadCount,
        );
      }
      if (starredUnreadCount > 0) {
        next.starredUnreadTotal = clampZero(
          next.starredUnreadTotal - starredUnreadCount,
        );
      }
    }
  } else if (action === "unread") {
    if (readCount > 0) {
      if (currentTab === "inbox") {
        next.unreadTotal += readCount;
      } else if (currentTab === "archive") {
        next.archiveUnreadTotal += readCount;
      } else if (currentTab === "trash") {
        next.trashUnreadTotal += readCount;
      } else if (currentTab === "snoozed") {
        next.snoozedUnreadTotal += readCount;
      }
      const starredReadCount = starredCount - starredUnreadCount;
      if (starredReadCount > 0) {
        next.starredUnreadTotal += starredReadCount;
      }
    }
  } else if (action === "star") {
    next.starredTotal += unstarredCount;
    next.starredUnreadTotal += unstarredUnreadCount;
  } else if (action === "unstar") {
    next.starredTotal = clampZero(next.starredTotal - starredCount);
    next.starredUnreadTotal = clampZero(
      next.starredUnreadTotal - starredUnreadCount,
    );
  }

  return next;
};

/**
 * Updates per-account Inbox/Unread counters optimistically for the sidebar mailbox list.
 */
export const applyOptimisticAccountDeltas = (
  accounts: AccountDto[],
  affected: Pick<MessageSummary, "accountId" | "isUnread">[],
  currentTab: TabKey,
  action: OptimisticFolderAction,
): AccountDto[] => {
  if (affected.length === 0 || accounts.length === 0) return accounts;

  const deltaByAcc = new Map<string, { inbox: number; unread: number }>();
  const add = (accId: string, dInbox: number, dUnread: number) => {
    const cur = deltaByAcc.get(accId) ?? { inbox: 0, unread: 0 };
    cur.inbox += dInbox;
    cur.unread += dUnread;
    deltaByAcc.set(accId, cur);
  };

  for (const m of affected) {
    if (
      currentTab === "inbox" &&
      (action === "archive" ||
        action === "trash" ||
        action === "unimportant" ||
        action === "spam" ||
        action === "snooze")
    ) {
      add(m.accountId, -1, m.isUnread ? -1 : 0);
    } else if (currentTab !== "inbox" && action === "restore") {
      add(m.accountId, 1, m.isUnread ? 1 : 0);
    } else if (currentTab === "inbox" && action === "read" && m.isUnread) {
      add(m.accountId, 0, -1);
    } else if (currentTab === "inbox" && action === "unread" && !m.isUnread) {
      add(m.accountId, 0, 1);
    }
  }

  if (deltaByAcc.size === 0) return accounts;

  return accounts.map((acc) => {
    const d = deltaByAcc.get(acc.id);
    if (!d) return acc;
    return {
      ...acc,
      inboxCount: clampZero(acc.inboxCount + d.inbox),
      unreadCount: clampZero(acc.unreadCount + d.unread),
    };
  });
};
