import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  definePluginApp,
  useBbNavigate,
  useRealtime,
  useRpc,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ResponsiveDrawerShell } from "@/components/ui/responsive-overlay";
import { cn } from "@/lib/utils";
import type {
  AccountDto,
  ActionResult,
  ActivityLogDto,
  DraftDto,
  MessageDetail,
  MessageSummary,
  rpcContract,
  RuleDto,
} from "./src/rpc-contract.js";
import { DEFAULT_AI_LANGUAGE, getAiLanguageOption } from "./src/ai-languages.js";
import { ActivityLogBar } from "./src/ActivityLogBar.js";
import { ImageLightbox, type LightboxImage } from "./src/ImageLightbox.js";
import { AccountsView } from "./src/ui/AccountsView.js";
import { AttachmentPreviewDialog } from "./src/ui/AttachmentPreviewDialog.js";
import {
  ComposePane,
  type ComposeInitialState,
  type ComposePaneHandle,
} from "./src/ui/ComposePane.js";
import { DraftsView } from "./src/ui/DraftsView.js";
import {
  buildQuotedReplyBlock,
  buildReplyComposerContent,
  computeSnoozePresets,
  extractEmailAddresses,
  extractGreetingName,
  formatFullDate,
  isMailFolder,
  readFilesAsAttachments,
  stripHtmlPreview,
  type FolderTab,
  type AttachmentPreviewTarget,
  type LocalAttachment,
  type MatchType,
  type PendingSendPayload,
  type TabKey,
} from "./src/ui/format.js";
import {
  ArrowLeftGlyph,
  ComposeGlyph,
  InboxMoveGlyph,
  MailOpenGlyph,
  MenuGlyph,
  RefreshGlyph,
  SearchGlyph,
  StarGlyph,
} from "./src/ui/glyphs.js";
import {
  buildGmailAgentSetupPrompt,
  buildNotificationsAssistPrompt,
} from "./src/ui/gmail-prompt.js";
import { MessageCard } from "./src/ui/MessageCard.js";
import {
  ConfirmActionDialog,
  GmailConfirmDialog,
  RawSourceDialog,
  SnoozeDropDialog,
  type ConfirmDialogState,
} from "./src/ui/Modals.js";
import {
  applyOptimisticAccountDeltas,
  applyOptimisticCounterDeltas,
  applyOptimisticOverlay,
  type FolderCounterSnapshot,
  type OptimisticFolderAction,
  type OptimisticMessagePatch,
  type OptimisticTombstone,
} from "./src/ui/optimistic.js";
import { OnboardingWizard } from "./src/ui/OnboardingWizard.js";
import { ReaderPane } from "./src/ui/ReaderPane.js";
import { RulesView } from "./src/ui/RulesView.js";
import { SidebarNav } from "./src/ui/SidebarNav.js";
import { SwipeToDismissSheetContent } from "./src/ui/SwipeToDismissSheetContent.js";
import {
  getTabDisplayLabel,
  resolveCompactScreen,
  shouldAdvanceToNextOnRemove,
  shouldAllowPointerFolderDrag,
  shouldAutoSelectFirstMessage,
} from "./src/ui/mobile-nav.js";
import { useLayoutMode } from "./src/ui/use-layout-mode.js";

const AUTO_ENTRY_SYNC_COOLDOWN_MS = 5_000;
const AUTO_VISIBILITY_SYNC_COOLDOWN_MS = 30_000;
let lastAutoEntrySyncAt = 0;

const PENDING_OPEN_STORAGE_KEY = "bb-email-pending-open";
let lastPendingConsumeTs = 0;
let pendingConsumeInFlight: Promise<string | null> | null = null;

const consumePendingOpenDeduped = (
  callConsume: () => Promise<{ messageId: string | null }>,
): Promise<string | null> => {
  const now = Date.now();
  if (pendingConsumeInFlight) return pendingConsumeInFlight;
  if (now - lastPendingConsumeTs < 350) return Promise.resolve(null);
  lastPendingConsumeTs = now;
  pendingConsumeInFlight = callConsume()
    .then((res) => res.messageId)
    .catch(() => null)
    .finally(() => {
      pendingConsumeInFlight = null;
    });
  return pendingConsumeInFlight;
};

const useEmailBadge = () => {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [unread, setUnread] = useState(0);

  const load = useCallback(() => {
    rpc
      .call("state_get")
      .then((s) => setUnread(s.unreadTotal))
      .catch(() => {});
  }, [rpc]);

  useEffect(() => {
    load();
  }, [load]);

  useRealtime("email:changed", load);

  const openEmailTarget = useCallback(
    (messageId: string) => {
      try {
        window.sessionStorage.setItem(PENDING_OPEN_STORAGE_KEY, messageId);
      } catch {
        // ignore storage restrictions
      }
      navigate.toPluginPanel("email", { subPath: messageId });
    },
    [navigate],
  );

  useRealtime("email:open", (payload: unknown) => {
    const p = payload as { messageId?: string } | null;
    if (p?.messageId) {
      openEmailTarget(p.messageId);
    }
  });

  useEffect(() => {
    const checkPending = () => {
      void consumePendingOpenDeduped(() =>
        rpc.call("pending_open_consume"),
      ).then((messageId) => {
        if (messageId) openEmailTarget(messageId);
      });
    };
    window.addEventListener("focus", checkPending);
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkPending();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", checkPending);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [rpc, openEmailTarget]);

  if (unread <= 0) return null;
  return {
    count: unread,
    tone: "neutral" as const,
    label: `${unread} unread emails`,
  };
};

interface ToastState {
  id: number;
  text: string;
  undoId?: string;
  unsubscribeUrl?: string | null;
  error?: boolean;
}

const EmailPage = ({ subPath }: PluginNavPanelProps) => {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const pluginRootRef = useRef<HTMLDivElement | null>(null);
  const {
    mode: layoutMode,
    isCompact,
    isMedium,
    isWide,
    isCoarsePointer,
  } = useLayoutMode(pluginRootRef);
  const layoutModeRef = useRef(layoutMode);
  layoutModeRef.current = layoutMode;

  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const mobileListScrollTopRef = useRef(0);

  useEffect(() => {
    if (isWide) {
      setNavDrawerOpen(false);
    }
    if (!isCompact) {
      setMobileSearchOpen(false);
    }
  }, [isWide, isCompact]);

  const [tab, setTab] = useState<TabKey>("inbox");
  const [stateLoaded, setStateLoaded] = useState(false);
  const [oauthConfigured, setOauthConfigured] = useState(true);
  const [keyStorageBackend, setKeyStorageBackend] = useState<
    "dpapi" | "keychain" | "secret-tool" | "plain"
  >("dpapi");
  const [osNotifications, setOsNotifications] = useState(true);
  const [osNotificationSupported, setOsNotificationSupported] = useState(true);
  const [osNotificationLabel, setOsNotificationLabel] = useState("");
  const [osNotificationHelperInstalled, setOsNotificationHelperInstalled] =
    useState(true);
  const [osNotificationButtonsReady, setOsNotificationButtonsReady] = useState(true);
  const [osNotificationCanAutoInstall, setOsNotificationCanAutoInstall] =
    useState(false);
  const [osNotificationInstallHint, setOsNotificationInstallHint] = useState<
    string | null
  >(null);
  const [osNotificationPermissionIssue, setOsNotificationPermissionIssue] =
    useState<string | null>(null);
  const [osNotificationPermissionFixSteps, setOsNotificationPermissionFixSteps] =
    useState<string | null>(null);
  const [osNotificationCanOpenSettings, setOsNotificationCanOpenSettings] =
    useState(false);
  const [installingNotifyHelper, setInstallingNotifyHelper] = useState(false);
  const [checkingNotifyStatus, setCheckingNotifyStatus] = useState(false);
  const [notifyBannerDismissed, setNotifyBannerDismissed] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [aiLanguage, setAiLanguage] = useState(DEFAULT_AI_LANGUAGE);
  const [autoUpdate, setAutoUpdate] = useState(true);
  const [pluginVersion, setPluginVersion] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [accounts, setAccounts] = useState<AccountDto[]>([]);
  const [inboxTotal, setInboxTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [starredTotal, setStarredTotal] = useState(0);
  const [starredUnreadTotal, setStarredUnreadTotal] = useState(0);
  const [snoozedTotal, setSnoozedTotal] = useState(0);
  const [snoozedUnreadTotal, setSnoozedUnreadTotal] = useState(0);
  const [sentTotal, setSentTotal] = useState(0);
  const [draftsTotal, setDraftsTotal] = useState(0);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveUnreadTotal, setArchiveUnreadTotal] = useState(0);
  const [trashTotal, setTrashTotal] = useState(0);
  const [trashUnreadTotal, setTrashUnreadTotal] = useState(0);
  const [rulesCount, setRulesCount] = useState(0);
  const [drafts, setDrafts] = useState<DraftDto[]>([]);
  const [rules, setRules] = useState<RuleDto[]>([]);
  const [syncingGmailRules, setSyncingGmailRules] = useState(false);
  const lastRulesSyncAtRef = useRef(0);
  const [activityLogs, setActivityLogs] = useState<ActivityLogDto[]>([]);
  const [activityLogOpen, setActivityLogOpen] = useState(false);

  // Filters & Server search
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    null,
  );
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [serverSearchQuery, setServerSearchQuery] = useState<string | null>(
    null,
  );
  const [searchingServer, setSearchingServer] = useState(false);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed === "") {
      setDebouncedSearchQuery("");
      return;
    }
    const t = window.setTimeout(() => setDebouncedSearchQuery(trimmed), 180);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  // Resizable panes
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("bb_email_sidebar_w"));
      return Number.isFinite(saved) && saved >= 160 && saved <= 360
        ? saved
        : 205;
    } catch {
      return 205;
    }
  });
  const [listWidth, setListWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("bb_email_list_w"));
      return Number.isFinite(saved) && saved >= 320 && saved <= 760
        ? saved
        : 395;
    } catch {
      return 395;
    }
  });
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;
  const [resizing, setResizing] = useState<"sidebar" | "list" | null>(null);
  const dragStartRef = useRef<{ x: number; startW: number } | null>(null);

  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: globalThis.MouseEvent) => {
      const st = dragStartRef.current;
      if (!st) return;
      const dx = e.clientX - st.x;
      if (resizing === "sidebar") {
        setSidebarWidth(Math.min(360, Math.max(160, st.startW + dx)));
      } else {
        setListWidth(Math.min(760, Math.max(320, st.startW + dx)));
      }
    };
    const onUp = () => {
      try {
        if (resizing === "sidebar") {
          localStorage.setItem(
            "bb_email_sidebar_w",
            String(Math.round(sidebarWidthRef.current)),
          );
        } else {
          localStorage.setItem(
            "bb_email_list_w",
            String(Math.round(listWidthRef.current)),
          );
        }
      } catch {
        // ignore storage errors
      }
      setResizing(null);
      dragStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
    };
  }, [resizing]);

  // Message list & detail state
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const messagesRef = useRef<MessageSummary[]>(messages);
  messagesRef.current = messages;
  const [loadingList, setLoadingList] = useState(true);
  const tombstonesRef = useRef<Map<string, OptimisticTombstone>>(new Map());
  const patchesRef = useRef<Map<string, OptimisticMessagePatch>>(new Map());
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const countsRef = useRef<FolderCounterSnapshot>({
    inboxTotal: 0,
    unreadTotal: 0,
    starredTotal: 0,
    starredUnreadTotal: 0,
    snoozedTotal: 0,
    snoozedUnreadTotal: 0,
    archiveTotal: 0,
    archiveUnreadTotal: 0,
    trashTotal: 0,
    trashUnreadTotal: 0,
  });
  countsRef.current = {
    inboxTotal,
    unreadTotal,
    starredTotal,
    starredUnreadTotal,
    snoozedTotal,
    snoozedUnreadTotal,
    archiveTotal,
    archiveUnreadTotal,
    trashTotal,
    trashUnreadTotal,
  };
  const applyOptimisticCounts = useCallback(
    (
      affected: Pick<MessageSummary, "accountId" | "isUnread" | "isStarred">[],
      currentTab: TabKey,
      action: OptimisticFolderAction,
    ) => {
      if (affected.length === 0) return;
      const next = applyOptimisticCounterDeltas(
        countsRef.current,
        affected,
        currentTab,
        action,
      );
      countsRef.current = next;
      setInboxTotal(next.inboxTotal);
      setUnreadTotal(next.unreadTotal);
      setStarredTotal(next.starredTotal);
      setStarredUnreadTotal(next.starredUnreadTotal);
      setSnoozedTotal(next.snoozedTotal);
      setSnoozedUnreadTotal(next.snoozedUnreadTotal);
      setArchiveTotal(next.archiveTotal);
      setArchiveUnreadTotal(next.archiveUnreadTotal);
      setTrashTotal(next.trashTotal);
      setTrashUnreadTotal(next.trashUnreadTotal);
      setAccounts((prev) =>
        applyOptimisticAccountDeltas(prev, affected, currentTab, action),
      );
    },
    [],
  );
  const markTombstones = useCallback((ids: string[], folder: TabKey | "*") => {
    const expiresAt = Date.now() + 12_000;
    for (const id of ids) {
      tombstonesRef.current.set(id, { folder, expiresAt });
    }
  }, []);
  const clearTombstones = useCallback((ids: string[]) => {
    for (const id of ids) {
      tombstonesRef.current.delete(id);
    }
  }, []);
  const markPatches = useCallback(
    (ids: string[], patch: { isUnread?: boolean; isStarred?: boolean }) => {
      const expiresAt = Date.now() + 8_000;
      for (const id of ids) {
        const existing = patchesRef.current.get(id);
        patchesRef.current.set(id, {
          ...existing,
          ...patch,
          expiresAt,
        });
      }
    },
    [],
  );
  const clearPatches = useCallback((ids: string[]) => {
    for (const id of ids) {
      patchesRef.current.delete(id);
    }
  }, []);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledSelectedIdRef = useRef<string | null>(null);
  const pendingAutoSelectRef = useRef(true);
  const suppressAutoSelectRef = useRef(false);
  const arrowOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});
  const lastCheckedIndexRef = useRef<number | null>(null);
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [expandedThreadIds, setExpandedThreadIds] = useState<
    Record<string, boolean>
  >({});
  const [darkCanvas, setDarkCanvas] = useState<boolean>(() => {
    try {
      return localStorage.getItem("bb_email_dark_canvas") === "1";
    } catch {
      return false;
    }
  });
  const toggleDarkCanvas = useCallback(() => {
    setDarkCanvas((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("bb_email_dark_canvas", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const [plainOnly, setPlainOnly] = useState(false);
  const [scopeMenuFor, setScopeMenuFor] = useState<
    "unimportant" | "spam" | null
  >(null);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [unsubBusy, setUnsubBusy] = useState(false);

  // Modals & Lightbox
  const [lightbox, setLightbox] = useState<{
    images: LightboxImage[];
    index: number;
  } | null>(null);
  const [rawModal, setRawModal] = useState<{
    filename: string;
    raw: string;
    size: number;
  } | null>(null);
  const [previewAttachment, setPreviewAttachment] =
    useState<AttachmentPreviewTarget | null>(null);
  const [rawLoading, setRawLoading] = useState(false);
  const [rawWrap, setRawWrap] = useState(true);
  const [rawCopied, setRawCopied] = useState(false);
  const [gmailConfirmModal, setGmailConfirmModal] = useState<{
    emails: string[];
    startFresh: boolean;
  } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(
    null,
  );
  const [connecting, setConnecting] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);

  // Pointer-based drag & drop onto sidebar folders
  const [draggingIds, setDraggingIds] = useState<string[]>([]);
  const draggingIdSet = useMemo(() => new Set(draggingIds), [draggingIds]);
  const [dropTargetTab, setDropTargetTab] = useState<TabKey | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    label: string;
    count: number;
  } | null>(null);
  const [snoozeDropIds, setSnoozeDropIds] = useState<string[] | null>(null);
  const dragGhostElRef = useRef<HTMLDivElement | null>(null);
  const dragGhostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pointerDragRef = useRef<{
    pointerId: number;
    ids: string[];
    label: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const lastDropTargetRef = useRef<TabKey | null>(null);
  const justDraggedRef = useRef(false);
  const tabRef = useRef<TabKey>(tab);
  tabRef.current = tab;

  // AI assist (with summary cache + stale-message guard)
  const [aiBusy, setAiBusy] = useState<"summarize" | "draft_reply" | null>(
    null,
  );
  const [aiSummary, setAiSummary] = useState<{
    messageId: string;
    text: string;
  } | null>(null);
  const aiSummaryCacheRef = useRef<Map<string, string>>(new Map());

  // Compose pane (isolated state in ComposePane component)
  const [composeInitial, setComposeInitial] =
    useState<ComposeInitialState | null>(null);
  const composeOpen = composeInitial !== null;
  const composePaneRef = useRef<ComposePaneHandle | null>(null);

  // Inline Reply / Reply All / Forward state
  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingReplyCaretRef = useRef<number | null>(null);
  const replyInitialTemplateRef = useRef<string>("");
  const savingReplyDraftRef = useRef(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replySessionId, setReplySessionId] = useState(0);
  const replyOpenRef = useRef(replyOpen);
  replyOpenRef.current = replyOpen;
  const [replyModeLabel, setReplyModeLabel] = useState("Reply");
  const [replyTo, setReplyTo] = useState("");
  const [replyCc, setReplyCc] = useState("");
  const [replySubject, setReplySubject] = useState("");
  const [replyText, setReplyText] = useState("");
  const [replyAttachments, setReplyAttachments] = useState<LocalAttachment[]>(
    [],
  );
  const [replyDraftId, setReplyDraftId] = useState<string | null>(null);

  // Undo Send (7 second countdown)
  const [pendingSend, setPendingSend] = useState<PendingSendPayload | null>(
    null,
  );
  const pendingSendIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const pendingSendRef = useRef<PendingSendPayload | null>(null);

  // Action busy & transient undo toast
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUndoIdRef = useRef<string | null>(null);

  const showToast = useCallback(
    (next: Omit<ToastState, "id">, durationMs = 7000) => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      const id = Date.now();
      if (next.undoId) lastUndoIdRef.current = next.undoId;
      setToast({ ...next, id });
      toastTimerRef.current = setTimeout(() => {
        setToast((cur) => (cur?.id === id ? null : cur));
      }, durationMs);
    },
    [],
  );

  // Cleanup all timers on unmount, flush any pending Undo Send, and warn before closing
  const transmitNowRef = useRef<((p: PendingSendPayload) => Promise<void>) | null>(
    null,
  );
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pendingSendRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (pendingSendIntervalRef.current) {
        clearInterval(pendingSendIntervalRef.current);
        pendingSendIntervalRef.current = null;
      }
      if (pendingSendRef.current && transmitNowRef.current) {
        const queued = pendingSendRef.current;
        pendingSendRef.current = null;
        void transmitNowRef.current(queued);
      }
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (arrowOpenTimerRef.current) clearTimeout(arrowOpenTimerRef.current);
    };
  }, []);

  const getSignatureBlock = useCallback(
    (accountId: string) => {
      const acc = accounts.find((a) => a.id === accountId);
      const sig = acc?.signature?.trim() ?? "";
      return sig ? `\n\n--\n${sig}` : "";
    },
    [accounts],
  );

  const messagesReqSeqRef = useRef(0);
  const detailReqSeqRef = useRef(0);
  const folderSyncSeqRef = useRef(0);
  const undoBusyRef = useRef(false);
  const replySendingRef = useRef(false);

  const dedupeMessagesById = useCallback(
    (list: MessageSummary[]): MessageSummary[] => {
      if (list.length <= 1) return list;
      const seen = new Set<string>();
      const out: MessageSummary[] = [];
      for (const m of list) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push(m);
      }
      return out.length === list.length ? list : out;
    },
    [],
  );

  const pruneCheckedIdsTo = useCallback((visible: MessageSummary[]) => {
    setCheckedIds((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const visibleIds = new Set(visible.map((m) => m.id));
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const k of keys) {
        if (prev[k] && visibleIds.has(k)) {
          next[k] = true;
        } else if (prev[k]) {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const clearSelectedDetail = useCallback(() => {
    detailReqSeqRef.current += 1;
    if (replyOpenRef.current) {
      setReplyOpen(false);
    }
    setSelectedId(null);
    setDetail(null);
  }, []);

  const beginFolderTransition = useCallback(() => {
    messagesReqSeqRef.current += 1;
    setMessages([]);
    setCheckedIds({});
    lastCheckedIndexRef.current = null;
    setLoadingList(true);
    mobileListScrollTopRef.current = 0;
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, []);

  const switchTab = useCallback(
    (nextTab: TabKey) => {
      if (arrowOpenTimerRef.current) {
        clearTimeout(arrowOpenTimerRef.current);
        arrowOpenTimerRef.current = null;
      }
      if (composePaneRef.current) {
        void composePaneRef.current.saveAndClose();
      }
      setNavDrawerOpen(false);
      setMobileSearchOpen(false);
      setServerSearchQuery(null);
      if (layoutModeRef.current === "compact") {
        clearSelectedDetail();
      }
      if (nextTab !== tabRef.current && isMailFolder(nextTab)) {
        beginFolderTransition();
      }
      setTab(nextTab);
    },
    [beginFolderTransition, clearSelectedDetail],
  );

  const selectAccountFilter = useCallback(
    (accId: string | null) => {
      setNavDrawerOpen(false);
      setServerSearchQuery(null);
      if (accId !== selectedAccountId && isMailFolder(tabRef.current)) {
        beginFolderTransition();
      }
      setSelectedAccountId(accId);
    },
    [beginFolderTransition, selectedAccountId],
  );

  const toggleOnlyUnread = useCallback(() => {
    if (tabRef.current === "inbox") {
      beginFolderTransition();
    }
    setOnlyUnread((v) => !v);
  }, [beginFolderTransition]);

  const loadState = useCallback(async () => {
    try {
      const s = await rpc.call("state_get");
      setOauthConfigured(s.oauthConfigured);
      setKeyStorageBackend(s.keyStorageBackend);
      setOsNotifications(s.osNotifications);
      setOsNotificationSupported(s.osNotificationSupported);
      setOsNotificationLabel(s.osNotificationLabel);
      setOsNotificationHelperInstalled(s.osNotificationHelperInstalled);
      setOsNotificationButtonsReady(s.osNotificationButtonsReady);
      setOsNotificationCanAutoInstall(s.osNotificationCanAutoInstall);
      setOsNotificationInstallHint(s.osNotificationInstallHint);
      setOsNotificationPermissionIssue(s.osNotificationPermissionIssue);
      setOsNotificationPermissionFixSteps(s.osNotificationPermissionFixSteps);
      setOsNotificationCanOpenSettings(s.osNotificationCanOpenSettings);
      setAiLanguage(s.aiLanguage);
      setAutoUpdate(s.autoUpdate);
      setPluginVersion(s.pluginVersion);
      setSyncing(s.syncing);
      setAccounts(s.accounts);
      setInboxTotal(s.inboxTotal);
      setUnreadTotal(s.unreadTotal);
      setStarredTotal(s.starredTotal);
      setStarredUnreadTotal(s.starredUnreadTotal);
      setSnoozedTotal(s.snoozedTotal);
      setSnoozedUnreadTotal(s.snoozedUnreadTotal);
      setSentTotal(s.sentTotal);
      setDraftsTotal(s.draftsTotal);
      setArchiveTotal(s.archiveTotal);
      setArchiveUnreadTotal(s.archiveUnreadTotal);
      setTrashTotal(s.trashTotal);
      setTrashUnreadTotal(s.trashUnreadTotal);
      setRulesCount(s.rulesCount);
      setStateLoaded(true);
    } catch (e) {
      setStateLoaded(true);
      showToast({ text: `State error: ${String(e)}`, error: true });
    }
  }, [rpc, showToast]);

  const areMessageListsEqual = useCallback(
    (prev: MessageSummary[], next: MessageSummary[]) =>
      prev.length === next.length &&
      prev.every((p, i) => {
        const n = next[i];
        if (!n) return false;
        return (
          p.id === n.id &&
          p.isUnread === n.isUnread &&
          p.isStarred === n.isStarred &&
          p.threadCount === n.threadCount &&
          p.dateMs === n.dateMs &&
          p.snoozedUntil === n.snoozedUntil &&
          p.subject === n.subject &&
          p.snippet === n.snippet &&
          p.fromName === n.fromName &&
          p.toAddr === n.toAddr &&
          p.accountColor === n.accountColor &&
          p.hasAttachments === n.hasAttachments
        );
      }),
    [],
  );

  const loadMessages = useCallback(async () => {
    if (serverSearchQuery) return;
    if (!isMailFolder(tab)) return;
    const seq = ++messagesReqSeqRef.current;
    try {
      const input: {
        accountId?: string;
        query?: string;
        onlyUnread?: boolean;
        folder?: FolderTab;
        limit?: number;
      } = { limit: 1000, folder: tab };
      if (selectedAccountId) input.accountId = selectedAccountId;
      if (debouncedSearchQuery) input.query = debouncedSearchQuery;
      if (onlyUnread && tab === "inbox") input.onlyUnread = true;

      const res = await rpc.call("messages_list", input);
      if (seq !== messagesReqSeqRef.current) return;
      const overlaid = dedupeMessagesById(
        applyOptimisticOverlay(
          res.messages,
          tombstonesRef.current,
          patchesRef.current,
          tab,
          onlyUnread,
        ),
      );
      setMessages((prev) =>
        areMessageListsEqual(prev, overlaid) ? prev : overlaid,
      );
      pruneCheckedIdsTo(overlaid);
      if (tombstonesRef.current.size === 0 && patchesRef.current.size === 0) {
        setUnreadTotal(res.unreadTotal);
      }
      if (pendingAutoSelectRef.current) {
        pendingAutoSelectRef.current = false;
        if (shouldAutoSelectFirstMessage(layoutModeRef.current)) {
          const first = overlaid[0];
          if (first) {
            void openMessageRef.current(first.id, { markRead: true });
          } else {
            clearSelectedDetail();
          }
        }
      }
    } catch (e) {
      if (seq !== messagesReqSeqRef.current) return;
      showToast({ text: `Failed to load messages: ${String(e)}`, error: true });
    } finally {
      if (seq === messagesReqSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, [
    rpc,
    tab,
    selectedAccountId,
    debouncedSearchQuery,
    onlyUnread,
    serverSearchQuery,
    areMessageListsEqual,
    clearSelectedDetail,
    dedupeMessagesById,
    pruneCheckedIdsTo,
    showToast,
  ]);

  const loadRules = useCallback(async () => {
    try {
      const input: { accountId?: string } = {};
      if (selectedAccountId) input.accountId = selectedAccountId;
      const res = await rpc.call("rules_list", input);
      setRules(res.rules);
    } catch (e) {
      showToast({ text: `Failed to load rules: ${String(e)}`, error: true });
    }
  }, [rpc, selectedAccountId, showToast]);

  const loadDrafts = useCallback(async () => {
    try {
      const input: { accountId?: string } = {};
      if (selectedAccountId) input.accountId = selectedAccountId;
      const res = await rpc.call("drafts_list", input);
      setDrafts(res.drafts);
    } catch (e) {
      showToast({ text: `Failed to load drafts: ${String(e)}`, error: true });
    }
  }, [rpc, selectedAccountId, showToast]);

  const loadActivityLogs = useCallback(async () => {
    try {
      const res = await rpc.call("activity_logs_list", { limit: 300 });
      setActivityLogs(res.entries);
    } catch {
      // non-fatal
    }
  }, [rpc]);

  const closeReplySaveDraft = useCallback(async () => {
    if (savingReplyDraftRef.current) return;
    if (!detail) {
      setReplyOpen(false);
      return;
    }
    savingReplyDraftRef.current = true;
    const accId = detail.accountId;
    const detailId = detail.id;
    const detailSubj = detail.subject;
    const toVal = replyTo.trim();
    const ccVal = replyCc.trim();
    const subjVal = replySubject.trim() || `Re: ${detailSubj}`;
    const textVal = replyText;
    const attachmentsVal = replyAttachments;
    const draftIdVal = replyDraftId;
    const modeVal = replyModeLabel;

    const sigOnly = getSignatureBlock(accId).trim();
    const isUntouchedTemplate =
      replyInitialTemplateRef.current !== "" &&
      textVal === replyInitialTemplateRef.current;
    const hasContent =
      ccVal !== "" ||
      attachmentsVal.length > 0 ||
      (!isUntouchedTemplate &&
        textVal.trim() !== "" &&
        textVal.trim() !== sigOnly);

    setReplyOpen(false);
    setReplyDraftId(null);
    setReplyCc("");
    setReplyText("");
    setReplyAttachments([]);

    try {
      if (hasContent) {
        await rpc.call("draft_save", {
          ...(draftIdVal ? { id: draftIdVal } : {}),
          accountId: accId,
          to: toVal,
          cc: ccVal,
          subject: subjVal,
          text: textVal,
          attachments: attachmentsVal,
          replyToMessageId: modeVal === "Forward" ? null : detailId,
        });
        showToast({ text: "Reply saved to Drafts." }, 3500);
        void loadStateRef.current();
        if (tabRef.current === "drafts") void loadDraftsRef.current();
      }
    } catch (e) {
      showToast({ text: `Failed to save draft: ${String(e)}`, error: true });
    } finally {
      savingReplyDraftRef.current = false;
    }
  }, [
    detail,
    getSignatureBlock,
    replyTo,
    replyCc,
    replySubject,
    replyText,
    replyAttachments,
    replyDraftId,
    replyModeLabel,
    rpc,
    showToast,
  ]);

  const closeReplySaveDraftRef = useRef(closeReplySaveDraft);
  closeReplySaveDraftRef.current = closeReplySaveDraft;

  const openMessage = useCallback(
    async (id: string, opts?: { markRead?: boolean }) => {
      if (arrowOpenTimerRef.current) {
        clearTimeout(arrowOpenTimerRef.current);
        arrowOpenTimerRef.current = null;
      }
      if (replyOpenRef.current) {
        void closeReplySaveDraftRef.current();
      }
      const shouldMarkRead = opts?.markRead ?? true;
      const seq = ++detailReqSeqRef.current;
      setSelectedId(id);
      setScopeMenuFor(null);
      setSnoozeMenuOpen(false);
      setLoadingDetail(true);
      // Optimistically clear unread dot & decrement counters on 0ms open
      if (shouldMarkRead) {
        const target = messagesRef.current.find((m) => m.id === id);
        if (target?.isUnread) {
          markPatches([id], { isUnread: false });
          applyOptimisticCounts([target], tabRef.current, "read");
          setMessages((prev) =>
            prev.map((m) => (m.id === id ? { ...m, isUnread: false } : m)),
          );
        }
      }
      try {
        const d = await rpc.call("message_get", {
          id,
          markRead: shouldMarkRead,
        });
        if (seq !== detailReqSeqRef.current) return;
        setDetail(d);
        const cachedSummary = aiSummaryCacheRef.current.get(d.id);
        setAiSummary(cachedSummary ? { messageId: d.id, text: cachedSummary } : null);
        const initialExpanded: Record<string, boolean> = {};
        if (d.threadMessages.length > 0) {
          const last = d.threadMessages[d.threadMessages.length - 1];
          if (last) initialExpanded[last.id] = true;
          initialExpanded[d.id] = true;
        }
        setExpandedThreadIds(initialExpanded);
        if (shouldMarkRead) {
          clearPatches([id]);
          setMessages((prev) =>
            prev.map((m) => (m.id === id ? { ...m, isUnread: false } : m)),
          );
        }
      } catch (e) {
        if (seq !== detailReqSeqRef.current) return;
        showToast({ text: `Failed to open message: ${String(e)}`, error: true });
        if (layoutModeRef.current === "compact") {
          clearSelectedDetail();
        }
      } finally {
        if (seq === detailReqSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [
      applyOptimisticCounts,
      clearPatches,
      clearSelectedDetail,
      markPatches,
      rpc,
      showToast,
    ],
  );

  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;
  const loadStateRef = useRef(loadState);
  loadStateRef.current = loadState;
  const loadRulesRef = useRef(loadRules);
  loadRulesRef.current = loadRules;
  const loadDraftsRef = useRef(loadDrafts);
  loadDraftsRef.current = loadDrafts;
  const openMessageRef = useRef(openMessage);
  openMessageRef.current = openMessage;

  const runServerSearch = useCallback(async () => {
    const q = searchQuery.trim();
    if (!q) {
      setServerSearchQuery(null);
      return;
    }
    const seq = ++messagesReqSeqRef.current;
    setSearchingServer(true);
    setServerSearchQuery(q);
    if (!isMailFolder(tab)) setTab("inbox");
    try {
      const input: { accountId?: string; query: string } = { query: q };
      if (selectedAccountId) input.accountId = selectedAccountId;
      const res = await rpc.call("messages_search_server", input);
      if (seq !== messagesReqSeqRef.current) return;
      const overlaidSearch = dedupeMessagesById(
        applyOptimisticOverlay(
          res.messages,
          tombstonesRef.current,
          patchesRef.current,
          tab,
          false,
        ),
      );
      setMessages((prev) =>
        areMessageListsEqual(prev, overlaidSearch) ? prev : overlaidSearch,
      );
      pruneCheckedIdsTo(overlaidSearch);
      showToast(
        { text: `Found ${overlaidSearch.length} messages on server.` },
        3500,
      );
    } catch (e) {
      if (seq !== messagesReqSeqRef.current) return;
      showToast({ text: `Server search error: ${String(e)}`, error: true });
    } finally {
      if (seq === messagesReqSeqRef.current) {
        setSearchingServer(false);
      }
    }
  }, [
    rpc,
    searchQuery,
    selectedAccountId,
    tab,
    areMessageListsEqual,
    dedupeMessagesById,
    pruneCheckedIdsTo,
    showToast,
  ]);

  // Initial state & activity log load on mount
  useEffect(() => {
    void loadState();
    void loadActivityLogs();
  }, [loadState, loadActivityLogs]);

  // Reload visible message list when folder, mailbox, unread filter, or debounced search changes
  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  // Tab & mailbox switch side-effects
  useEffect(() => {
    setCheckedIds({});
    lastCheckedIndexRef.current = null;
    if (isMailFolder(tab)) {
      if (suppressAutoSelectRef.current) {
        suppressAutoSelectRef.current = false;
      } else {
        pendingAutoSelectRef.current = shouldAutoSelectFirstMessage(
          layoutModeRef.current,
        );
      }
    }
    mobileListScrollTopRef.current = 0;
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
    if (tab === "rules") void loadRulesRef.current();
    if (tab === "drafts") void loadDraftsRef.current();
    if (tab === "trash" || tab === "archive") {
      const syncSeq = ++folderSyncSeqRef.current;
      const input: { folder: "trash" | "archive"; accountId?: string } = {
        folder: tab,
      };
      if (selectedAccountId) input.accountId = selectedAccountId;
      void rpc
        .call("folder_sync", input)
        .then((res) => {
          if (syncSeq !== folderSyncSeqRef.current) return;
          if (res.fetched > 0) void loadStateRef.current();
        })
        .catch(() => {});
    }
  }, [tab, selectedAccountId, rpc]);

  // Automatically sync all mailboxes whenever the user opens BB Mail (or returns to the window)
  const autoEntrySyncedRef = useRef(false);
  useEffect(() => {
    if (!stateLoaded || accounts.length === 0) return;
    if (autoEntrySyncedRef.current) return;
    autoEntrySyncedRef.current = true;
    const now = Date.now();
    if (syncing || now - lastAutoEntrySyncAt < AUTO_ENTRY_SYNC_COOLDOWN_MS) {
      return;
    }
    lastAutoEntrySyncAt = now;
    void rpc.call("sync_now", {}).catch(() => {});
  }, [stateLoaded, accounts.length, syncing, rpc]);

  useEffect(() => {
    if (!stateLoaded || accounts.length === 0) return;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastAutoEntrySyncAt < AUTO_VISIBILITY_SYNC_COOLDOWN_MS) return;
      lastAutoEntrySyncAt = now;
      void rpc.call("sync_now", {}).catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [stateLoaded, accounts.length, rpc]);

  // Clear bulk selection when search/unread filters change
  useEffect(() => {
    setCheckedIds({});
    lastCheckedIndexRef.current = null;
  }, [onlyUnread, debouncedSearchQuery, serverSearchQuery]);

  // Realtime subscriptions
  useRealtime("email:changed", (payload: unknown) => {
    const p = payload as {
      kind?: "sync" | "sync_status" | "action" | "read";
    } | null;
    void loadStateRef.current();
    if (p?.kind !== "read" && p?.kind !== "sync_status") {
      void loadMessagesRef.current();
      if (tabRef.current === "rules") void loadRulesRef.current();
      if (tabRef.current === "drafts") void loadDraftsRef.current();
    }
  });

  useRealtime("email:log", (payload: unknown) => {
    const entry = payload as ActivityLogDto | null;
    if (!entry || typeof entry.id !== "number") return;
    setActivityLogs((prev) => {
      if (prev.some((e) => e.id === entry.id)) return prev;
      const next = [...prev, entry];
      return next.length > 500 ? next.slice(next.length - 500) : next;
    });
  });

  const navigateToNotificationMessage = useCallback((messageId: string) => {
    try {
      window.sessionStorage.removeItem(PENDING_OPEN_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (composePaneRef.current) {
      void composePaneRef.current.saveAndClose();
    }
    setNavDrawerOpen(false);
    setMobileSearchOpen(false);
    setActivityLogOpen(false);
    setSelectedAccountId(null);
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setOnlyUnread(false);
    setServerSearchQuery(null);
    if (messageId === "__accounts__") {
      setOnboardingDismissed(true);
      setTab("accounts");
      return;
    }
    if (messageId !== "test:demo") {
      suppressAutoSelectRef.current = true;
      pendingAutoSelectRef.current = false;
    }
    setTab("inbox");
    if (messageId !== "test:demo") {
      void openMessageRef.current(messageId);
    }
  }, []);

  useRealtime("email:open", (payload: unknown) => {
    const p = payload as { messageId?: string } | null;
    if (p?.messageId) {
      void consumePendingOpenDeduped(() => rpc.call("pending_open_consume"));
      navigateToNotificationMessage(p.messageId);
    }
  });

  useEffect(() => {
    if (!subPath) return;
    let decoded = subPath;
    try {
      decoded = decodeURIComponent(subPath);
    } catch {
      // keep raw
    }
    if (!decoded || decoded === "test:demo") return;
    void consumePendingOpenDeduped(() => rpc.call("pending_open_consume"));
    navigateToNotificationMessage(decoded);
  }, [subPath, rpc, navigateToNotificationMessage]);

  useEffect(() => {
    let localId: string | null = null;
    try {
      localId = window.sessionStorage.getItem(PENDING_OPEN_STORAGE_KEY);
      if (localId) window.sessionStorage.removeItem(PENDING_OPEN_STORAGE_KEY);
    } catch {
      // ignore
    }
    void consumePendingOpenDeduped(() =>
      rpc.call("pending_open_consume"),
    ).then((serverId) => {
      const targetId = serverId || localId;
      if (targetId && targetId !== "test:demo") {
        navigateToNotificationMessage(targetId);
      }
    });
  }, [rpc, navigateToNotificationMessage]);

  useRealtime("email:connected", (payload: unknown) => {
    const p = payload as { email?: string } | null;
    setConnecting(false);
    setPendingAuthUrl(null);
    showToast({
      text: p?.email
        ? `Account ${p.email} connected. Syncing mail…`
        : "Account connected. Syncing mail…",
    });
    void loadStateRef.current();
    setTab("inbox");
  });

  useRealtime("email:connect_error", (payload: unknown) => {
    const p = payload as { message?: string } | null;
    setConnecting(false);
    setPendingAuthUrl(null);
    showToast({ text: p?.message ?? "Google authorization error", error: true });
  });

  const transmitNow = useCallback(
    async (payload: PendingSendPayload) => {
      try {
        await rpc.call("message_send", {
          accountId: payload.accountId,
          to: payload.to,
          ...(payload.cc ? { cc: payload.cc } : {}),
          ...(payload.bcc ? { bcc: payload.bcc } : {}),
          subject: payload.subject,
          text: payload.text,
          ...(payload.replyToMessageId
            ? { replyToMessageId: payload.replyToMessageId }
            : {}),
          ...(payload.draftId ? { draftId: payload.draftId } : {}),
          ...(payload.attachments.length > 0
            ? {
                attachments: payload.attachments.map((a) => ({
                  filename: a.filename,
                  mimeType: a.mimeType,
                  contentBase64: a.contentBase64,
                })),
              }
            : {}),
        });
        showToast({ text: `Sent to ${payload.to}.` }, 4000);
        void loadStateRef.current();
        if (tabRef.current === "drafts") void loadDraftsRef.current();
        if (tabRef.current === "sent") void loadMessagesRef.current();
      } catch (e) {
        // Recover failed send into Drafts so user never loses composed text!
        let savedToDrafts = false;
        try {
          await rpc.call("draft_save", {
            ...(payload.draftId ? { id: payload.draftId } : {}),
            accountId: payload.accountId,
            to: payload.to,
            cc: payload.cc,
            bcc: payload.bcc,
            subject: payload.subject,
            text: payload.text,
            attachments: payload.attachments,
            replyToMessageId: payload.replyToMessageId ?? null,
          });
          savedToDrafts = true;
          void loadStateRef.current();
          if (tabRef.current === "drafts") void loadDraftsRef.current();
        } catch {
          // ignore secondary failure
        }
        showToast(
          {
            text: savedToDrafts
              ? `Send failed — saved to Drafts: ${String(e)}`
              : `Send failed: ${String(e)}`,
            error: true,
          },
          9000,
        );
      }
    },
    [rpc, showToast],
  );
  transmitNowRef.current = transmitNow;

  const queueSendWithUndo = useCallback(
    (payload: Omit<PendingSendPayload, "id" | "secondsLeft">) => {
      if (pendingSendRef.current) {
        if (pendingSendIntervalRef.current) {
          clearInterval(pendingSendIntervalRef.current);
        }
        void transmitNow(pendingSendRef.current);
      }

      const item: PendingSendPayload = {
        ...payload,
        id: Date.now(),
        secondsLeft: 7,
      };
      pendingSendRef.current = item;
      setPendingSend(item);

      pendingSendIntervalRef.current = setInterval(() => {
        const cur = pendingSendRef.current;
        if (!cur) return;
        if (cur.secondsLeft <= 1) {
          if (pendingSendIntervalRef.current) {
            clearInterval(pendingSendIntervalRef.current);
            pendingSendIntervalRef.current = null;
          }
          pendingSendRef.current = null;
          setPendingSend(null);
          void transmitNow(cur);
        } else {
          const next = { ...cur, secondsLeft: cur.secondsLeft - 1 };
          pendingSendRef.current = next;
          setPendingSend(next);
        }
      }, 1000);
    },
    [transmitNow],
  );

  const cancelPendingSend = useCallback(() => {
    const cur = pendingSendRef.current;
    if (!cur) return;
    if (pendingSendIntervalRef.current) {
      clearInterval(pendingSendIntervalRef.current);
      pendingSendIntervalRef.current = null;
    }
    pendingSendRef.current = null;
    setPendingSend(null);

    setComposeInitial({
      key: Date.now(),
      draftId: cur.draftId ?? null,
      accountId: cur.accountId,
      to: cur.to,
      cc: cur.cc,
      bcc: cur.bcc,
      subject: cur.subject,
      text: cur.text,
      attachments: cur.attachments,
      replyToMessageId: cur.replyToMessageId ?? null,
    });
    showToast({ text: "Send cancelled — you can continue editing." }, 4000);
  }, [showToast]);

  const handleAction = useCallback(
    async (
      id: string,
      action: "trash" | "archive" | "unimportant" | "spam",
      matchType?: MatchType,
    ) => {
      if (inFlightIdsRef.current.has(id)) return;
      if (arrowOpenTimerRef.current) {
        clearTimeout(arrowOpenTimerRef.current);
        arrowOpenTimerRef.current = null;
      }
      inFlightIdsRef.current.add(id);
      setScopeMenuFor(null);
      setSnoozeMenuOpen(false);

      const currentTab = tabRef.current;
      const curList = messagesRef.current;
      const idx = curList.findIndex((m) => m.id === id);
      const removedMsg = idx >= 0 ? curList[idx] : null;
      const nextMsg =
        idx >= 0 ? (curList[idx + 1] ?? curList[idx - 1] ?? null) : null;

      markTombstones([id], currentTab);
      setMessages((prev) => prev.filter((m) => m.id !== id));
      setCheckedIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setCheckedIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (removedMsg) {
        applyOptimisticCounts([removedMsg], currentTab, action);
      }
      if (selectedIdRef.current === id) {
        if (nextMsg && shouldAdvanceToNextOnRemove(layoutModeRef.current)) {
          void openMessage(nextMsg.id);
        } else {
          clearSelectedDetail();
        }
      }

      const immediateLabel: Record<typeof action, string> = {
        archive: "Archived.",
        trash: "Moved to Trash.",
        unimportant: "Ignored & filter creating…",
        spam: "Marked as spam…",
      };
      showToast({ text: immediateLabel[action] }, 2500);

      try {
        const input: {
          id: string;
          action: "trash" | "archive" | "unimportant" | "spam";
          matchType?: MatchType;
        } = { id, action };
        if (matchType) input.matchType = matchType;

        const res: ActionResult = await rpc.call("message_action", input);
        showToast({
          text: res.summary,
          undoId: res.undoId,
          unsubscribeUrl:
            res.unsubscribeStatus === "web-link-only"
              ? res.unsubscribeUrl
              : null,
        });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
        clearTombstones([id]);
        if (tabRef.current === "rules") void loadRulesRef.current();
      } catch (e) {
        clearTombstones([id]);
        showToast({ text: `Action failed: ${String(e)}`, error: true });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      } finally {
        inFlightIdsRef.current.delete(id);
      }
    },
    [
      applyOptimisticCounts,
      clearSelectedDetail,
      clearTombstones,
      markTombstones,
      openMessage,
      rpc,
      showToast,
    ],
  );

  const handleToggleStar = useCallback(
    async (id: string, currentStarred: boolean) => {
      const next = !currentStarred;
      const currentTab = tabRef.current;
      const target = messagesRef.current.find((m) => m.id === id);
      markPatches([id], { isStarred: next });
      if (target) {
        applyOptimisticCounts([target], currentTab, next ? "star" : "unstar");
      }
      setMessages((prev) =>
        currentTab === "important" && !next
          ? prev.filter((m) => m.id !== id)
          : prev.map((m) => (m.id === id ? { ...m, isStarred: next } : m)),
      );
      if (detail?.id === id) {
        setDetail((cur) => (cur ? { ...cur, isStarred: next } : cur));
      }
      showToast(
        { text: next ? "Starred." : "Removed from Starred." },
        2000,
      );
      try {
        await rpc.call("message_set_starred", { id, starred: next });
        clearPatches([id]);
        void loadStateRef.current();
      } catch (e) {
        clearPatches([id]);
        setDetail((cur) =>
          cur && cur.id === id ? { ...cur, isStarred: currentStarred } : cur,
        );
        showToast({ text: `Error: ${String(e)}`, error: true });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      }
    },
    [applyOptimisticCounts, clearPatches, detail?.id, markPatches, rpc, showToast],
  );

  const handleToggleUnread = useCallback(
    async (id: string, nextUnread: boolean) => {
      const currentTab = tabRef.current;
      const target = messagesRef.current.find((m) => m.id === id);
      markPatches([id], { isUnread: nextUnread });
      if (target) {
        applyOptimisticCounts(
          [target],
          currentTab,
          nextUnread ? "unread" : "read",
        );
      }
      setMessages((prev) =>
        currentTab === "inbox" && onlyUnread && !nextUnread
          ? prev.filter((m) => m.id !== id)
          : prev.map((m) => (m.id === id ? { ...m, isUnread: nextUnread } : m)),
      );
      if (detail?.id === id) {
        setDetail((cur) => (cur ? { ...cur, isUnread: nextUnread } : cur));
      }
      showToast(
        { text: nextUnread ? "Marked as unread." : "Marked as read." },
        2000,
      );
      try {
        await rpc.call("message_set_unread", { id, unread: nextUnread });
        clearPatches([id]);
        void loadStateRef.current();
      } catch (e) {
        clearPatches([id]);
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, isUnread: !nextUnread } : m)),
        );
        setDetail((cur) =>
          cur && cur.id === id ? { ...cur, isUnread: !nextUnread } : cur,
        );
        showToast({ text: String(e), error: true });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      }
    },
    [
      applyOptimisticCounts,
      clearPatches,
      detail?.id,
      markPatches,
      onlyUnread,
      rpc,
      showToast,
    ],
  );

  const handleSnooze = useCallback(
    async (id: string, untilMs: number | null) => {
      if (inFlightIdsRef.current.has(id)) return;
      inFlightIdsRef.current.add(id);
      setSnoozeMenuOpen(false);
      const currentTab = tabRef.current;
      const curList = messagesRef.current;
      const idx = curList.findIndex((m) => m.id === id);
      const removedMsg = idx >= 0 ? curList[idx] : null;
      const nextMsg =
        idx >= 0 ? (curList[idx + 1] ?? curList[idx - 1] ?? null) : null;

      markTombstones([id], currentTab);
      setMessages((prev) => prev.filter((m) => m.id !== id));
      setCheckedIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (removedMsg) {
        applyOptimisticCounts(
          [removedMsg],
          currentTab,
          untilMs !== null ? "snooze" : "restore",
        );
      }
      if (selectedIdRef.current === id) {
        if (nextMsg && shouldAdvanceToNextOnRemove(layoutModeRef.current)) {
          void openMessage(nextMsg.id);
        } else {
          clearSelectedDetail();
        }
      }
      showToast(
        {
          text:
            untilMs !== null
              ? `Snoozed until ${formatFullDate(untilMs)}.`
              : "Moved back to Inbox.",
        },
        3500,
      );
      try {
        await rpc.call("message_snooze", { id, untilMs });
        await Promise.all([loadStateRef.current(), loadMessagesRef.current()]);
        clearTombstones([id]);
      } catch (e) {
        clearTombstones([id]);
        showToast({ text: String(e), error: true });
        await Promise.all([loadStateRef.current(), loadMessagesRef.current()]);
      } finally {
        inFlightIdsRef.current.delete(id);
      }
    },
    [
      applyOptimisticCounts,
      clearSelectedDetail,
      clearTombstones,
      markTombstones,
      openMessage,
      rpc,
      showToast,
    ],
  );

  const handleRestoreToInbox = useCallback(
    async (id: string) => {
      if (inFlightIdsRef.current.has(id)) return;
      inFlightIdsRef.current.add(id);
      const currentTab = tabRef.current;
      const curList = messagesRef.current;
      const idx = curList.findIndex((m) => m.id === id);
      const removedMsg = idx >= 0 ? curList[idx] : null;
      const nextMsg =
        idx >= 0 ? (curList[idx + 1] ?? curList[idx - 1] ?? null) : null;

      markTombstones([id], currentTab);
      setMessages((prev) => prev.filter((m) => m.id !== id));
      setCheckedIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (removedMsg) {
        applyOptimisticCounts([removedMsg], currentTab, "restore");
      }
      if (selectedIdRef.current === id) {
        if (nextMsg && shouldAdvanceToNextOnRemove(layoutModeRef.current)) {
          void openMessage(nextMsg.id);
        } else {
          clearSelectedDetail();
        }
      }
      showToast({ text: "Moved to Inbox." }, 3000);
      try {
        await rpc.call("message_restore", { id });
        await Promise.all([loadStateRef.current(), loadMessagesRef.current()]);
        clearTombstones([id]);
      } catch (e) {
        clearTombstones([id]);
        showToast({ text: String(e), error: true });
        await Promise.all([loadStateRef.current(), loadMessagesRef.current()]);
      } finally {
        inFlightIdsRef.current.delete(id);
      }
    },
    [
      applyOptimisticCounts,
      clearSelectedDetail,
      clearTombstones,
      markTombstones,
      openMessage,
      rpc,
      showToast,
    ],
  );

  const handleUnsubscribe = useCallback(
    async (id: string) => {
      if (unsubBusy) return;
      setUnsubBusy(true);
      try {
        const res = await rpc.call("message_unsubscribe", { id });
        if (res.status === "one-click-sent") {
          showToast({ text: "One-click unsubscribe sent successfully." }, 4500);
        } else if (res.status === "web-link-only" && res.url) {
          navigate.openUrl(res.url);
          showToast({
            text:
              res.httpStatus === 405
                ? "Sender rejected one-click POST (HTTP 405) — opened unsubscribe page in browser."
                : "Opened unsubscribe link in browser.",
            unsubscribeUrl: res.url,
          });
        } else if (res.status === "mailto-only" && res.mailto) {
          showToast({
            text: `Send an email to ${res.mailto} to unsubscribe.`,
          });
        } else if (res.status === "none") {
          showToast({ text: "No unsubscribe header found on this message." });
        } else {
          showToast({
            text: `Unsubscribe failed: ${res.detail ?? "unknown error"}`,
            error: true,
          });
        }
      } catch (e) {
        showToast({ text: `Unsubscribe failed: ${String(e)}`, error: true });
      } finally {
        setUnsubBusy(false);
      }
    },
    [unsubBusy, rpc, navigate, showToast],
  );

  const selectedBulkIds = useMemo(
    () => Object.keys(checkedIds).filter((k) => checkedIds[k]),
    [checkedIds],
  );

  const handleBulkCheck = useCallback(
    (
      idx: number,
      id: string,
      event:
        | MouseEvent<HTMLInputElement>
        | { shiftKey: boolean; stopPropagation: () => void },
    ) => {
      event.stopPropagation();
      const anchor = lastCheckedIndexRef.current;
      lastCheckedIndexRef.current = idx;
      setCheckedIds((prev) => {
        const isChecked = !prev[id];
        if (event.shiftKey && anchor !== null) {
          const start = Math.min(anchor, idx);
          const end = Math.max(anchor, idx);
          const next = { ...prev };
          for (let i = start; i <= end; i += 1) {
            const item = messages[i];
            if (item) next[item.id] = isChecked;
          }
          return next;
        }
        return { ...prev, [id]: isChecked };
      });
    },
    [messages],
  );

  const handleBulkAction = async (
    action: "read" | "unread" | "archive" | "trash" | "inbox" | "star",
  ) => {
    const ids = selectedBulkIds.filter((id) => !inFlightIdsRef.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) inFlightIdsRef.current.add(id);
    const affectedSet = new Set(ids);
    const currentTab = tabRef.current;
    const affectedMsgs = messagesRef.current.filter((m) => affectedSet.has(m.id));

    // Optimistic 0ms UI update
    setCheckedIds({});
    lastCheckedIndexRef.current = null;
    applyOptimisticCounts(
      affectedMsgs,
      currentTab,
      action === "inbox" ? "restore" : action,
    );
    if (action === "archive" || action === "trash" || action === "inbox") {
      markTombstones(ids, currentTab);
      setMessages((prev) => prev.filter((m) => !affectedSet.has(m.id)));
      if (selectedIdRef.current && affectedSet.has(selectedIdRef.current)) {
        clearSelectedDetail();
      }
    } else if (action === "read" || action === "unread") {
      const nextUnread = action === "unread";
      markPatches(ids, { isUnread: nextUnread });
      setMessages((prev) =>
        currentTab === "inbox" && onlyUnread && !nextUnread
          ? prev.filter((m) => !affectedSet.has(m.id))
          : prev.map((m) =>
              affectedSet.has(m.id) ? { ...m, isUnread: nextUnread } : m,
            ),
      );
      setDetail((cur) =>
        cur && affectedSet.has(cur.id) ? { ...cur, isUnread: nextUnread } : cur,
      );
    } else if (action === "star") {
      markPatches(ids, { isStarred: true });
      setMessages((prev) =>
        prev.map((m) =>
          affectedSet.has(m.id) ? { ...m, isStarred: true } : m,
        ),
      );
      setDetail((cur) =>
        cur && affectedSet.has(cur.id) ? { ...cur, isStarred: true } : cur,
      );
    }

    const labels: Record<typeof action, string> = {
      read: "marked as read",
      unread: "marked as unread",
      archive: "archived",
      trash: "moved to Trash",
      inbox: "moved to Inbox",
      star: "starred",
    };
    showToast(
      {
        text: `${ids.length} ${ids.length === 1 ? "message" : "messages"} ${labels[action]}.`,
      },
      3000,
    );

    try {
      await rpc.call("messages_bulk_action", { ids, action });
      await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      clearTombstones(ids);
      clearPatches(ids);
    } catch (e) {
      clearTombstones(ids);
      clearPatches(ids);
      showToast({ text: String(e), error: true });
      await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
    } finally {
      for (const id of ids) inFlightIdsRef.current.delete(id);
    }
  };

  const handleEmptyTrash = () => {
    setConfirmDialog({
      title: "Empty Trash?",
      description: selectedAccountId
        ? "Permanently delete all messages in Trash for the selected mailbox? This cannot be undone."
        : "Permanently delete all messages in Trash across all mailboxes? This cannot be undone.",
      confirmLabel: "Empty Trash",
      destructive: true,
      onConfirm: () => {
        void (async () => {
          const prevMessages = messagesRef.current;
          const prevIds = prevMessages.map((m) => m.id);
          const prevTrashTotal = countsRef.current.trashTotal;
          const prevTrashUnread = countsRef.current.trashUnreadTotal;
          markTombstones(prevIds, "trash");
          clearSelectedDetail();
          setMessages([]);
          setCheckedIds({});
          setTrashTotal(selectedAccountId ? Math.max(0, prevTrashTotal - prevMessages.length) : 0);
          setTrashUnreadTotal(
            selectedAccountId
              ? Math.max(0, prevTrashUnread - prevMessages.filter((m) => m.isUnread).length)
              : 0,
          );
          showToast({ text: "Emptying Trash…" }, 3000);
          try {
            const input: { accountId?: string } = {};
            if (selectedAccountId) input.accountId = selectedAccountId;
            const res = await rpc.call("trash_empty", input);
            showToast(
              {
                text: `Permanently deleted ${res.deleted} message${res.deleted === 1 ? "" : "s"} from Trash.`,
              },
              4500,
            );
            await Promise.all([
              loadStateRef.current(),
              loadMessagesRef.current(),
            ]);
            clearTombstones(prevIds);
          } catch (e) {
            clearTombstones(prevIds);
            setMessages(prevMessages);
            setTrashTotal(prevTrashTotal);
            setTrashUnreadTotal(prevTrashUnread);
            showToast({ text: `Empty Trash failed: ${String(e)}`, error: true });
            await Promise.all([
              loadStateRef.current(),
              loadMessagesRef.current(),
            ]);
          }
        })();
      },
    });
  };

  const handleUndo = useCallback(
    async (undoId: string) => {
      if (undoBusyRef.current) return;
      undoBusyRef.current = true;
      setActionBusy(true);
      try {
        tombstonesRef.current.clear();
        const res = await rpc.call("action_undo", { undoId });
        lastUndoIdRef.current = null;
        showToast({ text: res.summary }, 4500);
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
        if (tabRef.current === "rules") void loadRulesRef.current();
      } catch (e) {
        showToast({ text: `Undo failed: ${String(e)}`, error: true });
      } finally {
        undoBusyRef.current = false;
        setActionBusy(false);
      }
    },
    [rpc, showToast],
  );

  const handleSync = useCallback(async () => {
    if (syncing || accounts.length === 0) return;
    try {
      const input: { accountId?: string } = {};
      if (selectedAccountId) input.accountId = selectedAccountId;
      const res = await rpc.call("sync_now", input);
      if (res.errors.length > 0) {
        const first = res.errors[0]!;
        const extra =
          res.errors.length > 1 ? ` (+${res.errors.length - 1} more)` : "";
        showToast(
          {
            text: `Sync error (${first.email}): ${first.error}${extra}`,
            error: true,
          },
          8000,
        );
      } else {
        showToast(
          {
            text:
              res.newlyArrived > 0
                ? `Synced: ${res.newlyArrived} new message${res.newlyArrived === 1 ? "" : "s"}.`
                : "Up to date.",
          },
          3000,
        );
      }
      void loadMessagesRef.current();
      void loadStateRef.current();
    } catch (e) {
      showToast({ text: `Sync failed: ${String(e)}`, error: true });
    }
  }, [syncing, accounts.length, rpc, selectedAccountId, showToast]);

  const handleDropToFolder = useCallback(
    async (target: TabKey, rawIds: string[]) => {
      const ids = rawIds.filter((id) => !inFlightIdsRef.current.has(id));
      if (ids.length === 0 || target === tabRef.current) return;
      if (target === "snoozed") {
        setSnoozeDropIds(ids);
        return;
      }
      const actionMap: Partial<
        Record<TabKey, "inbox" | "star" | "archive" | "trash">
      > = {
        inbox: "inbox",
        important: "star",
        archive: "archive",
        trash: "trash",
      };
      const action = actionMap[target];
      if (!action) return;
      for (const id of ids) inFlightIdsRef.current.add(id);

      const idSet = new Set(ids);
      const currentTab = tabRef.current;
      const affectedMsgs = messagesRef.current.filter((m) => idSet.has(m.id));
      const optimisticAction: OptimisticFolderAction =
        action === "inbox" ? "restore" : action;
      applyOptimisticCounts(affectedMsgs, currentTab, optimisticAction);
      if (action === "star") {
        markPatches(ids, { isStarred: true });
        setMessages((prev) =>
          prev.map((m) => (idSet.has(m.id) ? { ...m, isStarred: true } : m)),
        );
        if (detail && idSet.has(detail.id)) {
          setDetail((cur) => (cur ? { ...cur, isStarred: true } : cur));
        }
      } else {
        markTombstones(ids, currentTab);
        setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
        if (selectedIdRef.current && idSet.has(selectedIdRef.current)) {
          clearSelectedDetail();
        }
      }
      setCheckedIds((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
      const n0 = ids.length;
      const msgWord0 = n0 === 1 ? "1 message" : `${n0} messages`;
      const optimisticText =
        action === "inbox"
          ? `Moved ${msgWord0} to Inbox.`
          : action === "star"
            ? `Starred ${msgWord0}.`
            : action === "archive"
              ? `Archived ${msgWord0}.`
              : `Moved ${msgWord0} to Trash.`;
      showToast({ text: optimisticText }, 3000);

      try {
        await rpc.call("messages_bulk_action", { ids, action });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
        clearTombstones(ids);
        clearPatches(ids);
      } catch (e) {
        clearTombstones(ids);
        clearPatches(ids);
        showToast({ text: String(e), error: true });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      } finally {
        for (const id of ids) inFlightIdsRef.current.delete(id);
      }
    },
    [
      applyOptimisticCounts,
      clearPatches,
      clearSelectedDetail,
      clearTombstones,
      detail,
      markPatches,
      markTombstones,
      rpc,
      showToast,
    ],
  );

  const handleConfirmSnoozeDrop = useCallback(
    async (untilMs: number) => {
      const rawIds = snoozeDropIds;
      setSnoozeDropIds(null);
      if (!rawIds || rawIds.length === 0) return;
      const ids = rawIds.filter((id) => !inFlightIdsRef.current.has(id));
      if (ids.length === 0) return;
      for (const id of ids) inFlightIdsRef.current.add(id);
      const idSet = new Set(ids);
      const currentTab = tabRef.current;
      const affectedMsgs = messagesRef.current.filter((m) => idSet.has(m.id));
      markTombstones(ids, currentTab);
      applyOptimisticCounts(affectedMsgs, currentTab, "snooze");
      setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
      if (selectedIdRef.current && idSet.has(selectedIdRef.current)) {
        clearSelectedDetail();
      }
      setCheckedIds((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
      const n0 = ids.length;
      showToast(
        {
          text: `Snoozed ${n0 === 1 ? "1 message" : `${n0} messages`} until ${formatFullDate(untilMs)}.`,
        },
        3500,
      );
      try {
        await rpc.call("messages_bulk_action", {
          ids,
          action: "snooze",
          untilMs,
        });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
        clearTombstones(ids);
      } catch (e) {
        clearTombstones(ids);
        showToast({ text: String(e), error: true });
        await Promise.all([loadMessagesRef.current(), loadStateRef.current()]);
      } finally {
        for (const id of ids) inFlightIdsRef.current.delete(id);
      }
    },
    [
      applyOptimisticCounts,
      clearSelectedDetail,
      clearTombstones,
      markTombstones,
      rpc,
      showToast,
      snoozeDropIds,
    ],
  );

  const handleDropToFolderRef = useRef(handleDropToFolder);
  handleDropToFolderRef.current = handleDropToFolder;

  const findDropFolderAt = (
    clientX: number,
    clientY: number,
    currentTab: TabKey,
  ): TabKey | null => {
    for (const dy of [0, -2, 2]) {
      const el = document.elementFromPoint(clientX, clientY + dy);
      const btn = el?.closest<HTMLElement>("[data-drop-folder]");
      const key = btn?.getAttribute("data-drop-folder") as TabKey | null;
      if (key && key !== currentTab) return key;
    }
    return null;
  };

  useLayoutEffect(() => {
    if (dragGhost && dragGhostElRef.current) {
      const { x, y } = dragGhostPosRef.current;
      dragGhostElRef.current.style.transform = `translate3d(${x + 14}px, ${y + 14}px, 0)`;
    }
  }, [dragGhost]);

  useEffect(() => {
    const cleanupDrag = () => {
      pointerDragRef.current = null;
      lastDropTargetRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setDraggingIds([]);
      setDropTargetTab(null);
      setDragGhost(null);
    };

    const onPointerMove = (e: PointerEvent) => {
      const d = pointerDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragGhostPosRef.current = { x: e.clientX, y: e.clientY };
      if (!d.active) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return;
        d.active = true;
        justDraggedRef.current = true;
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
        setDraggingIds(d.ids);
        setDragGhost({ label: d.label, count: d.ids.length });
      }
      if (dragGhostElRef.current) {
        dragGhostElRef.current.style.transform = `translate3d(${e.clientX + 14}px, ${e.clientY + 14}px, 0)`;
      }
      const hit = findDropFolderAt(e.clientX, e.clientY, tabRef.current);
      if (hit !== lastDropTargetRef.current) {
        lastDropTargetRef.current = hit;
        setDropTargetTab(hit);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const d = pointerDragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const wasActive = d.active;
      const ids = d.ids;
      const finalTarget = wasActive
        ? (findDropFolderAt(e.clientX, e.clientY, tabRef.current) ??
          lastDropTargetRef.current)
        : null;
      cleanupDrag();
      if (wasActive) {
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 80);
        if (finalTarget) {
          void handleDropToFolderRef.current(finalTarget, ids);
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pointerDragRef.current?.active) {
        e.preventDefault();
        e.stopPropagation();
        cleanupDrag();
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 80);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") cleanupDrag();
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", cleanupDrag);
    window.addEventListener("blur", cleanupDrag);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", cleanupDrag);
      window.removeEventListener("blur", cleanupDrag);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, []);

  const handleCardPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, m: MessageSummary) => {
      if (!shouldAllowPointerFolderDrag(layoutModeRef.current, e.pointerType)) {
        return;
      }
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, a, label, textarea, select")) return;
      const ids =
        checkedIds[m.id] && selectedBulkIds.length > 1
          ? selectedBulkIds
          : [m.id];
      const label =
        ids.length > 1
          ? `Move ${ids.length} messages`
          : (m.subject || "(No subject)").slice(0, 44);
      pointerDragRef.current = {
        pointerId: e.pointerId,
        ids,
        label,
        startX: e.clientX,
        startY: e.clientY,
        active: false,
      };
    },
    [checkedIds, selectedBulkIds],
  );

  const handleCardOpen = useCallback(
    (id: string) => {
      if (justDraggedRef.current) return;
      if (layoutModeRef.current === "compact" && listScrollRef.current) {
        mobileListScrollTopRef.current = listScrollRef.current.scrollTop;
      }
      if (composePaneRef.current) {
        void composePaneRef.current.saveAndClose();
      }
      void openMessage(id);
    },
    [openMessage],
  );

  const handleMobileBackFromReader = useCallback(() => {
    if (replyOpenRef.current) {
      void closeReplySaveDraftRef.current();
    }
    clearSelectedDetail();
  }, [clearSelectedDetail]);

  const openInlineComposer = useCallback(
    (mode: "reply" | "reply_all" | "forward", presetBody?: string) => {
      if (!detail) return;
      const acc = accounts.find((a) => a.id === detail.accountId);
      const sigRaw = acc?.signature?.trim() ?? "";
      setReplyDraftId(null);
      setReplyAttachments([]);

      const targetReplyAddr = detail.replyTo || detail.fromEmail;
      const quotedBlock = buildQuotedReplyBlock(
        detail.fromName || detail.fromEmail,
        detail.dateMs,
        detail.bodyText,
        detail.bodyHtml,
        detail.snippet,
      );

      const buildReplyBody = (): { text: string; caret: number } =>
        buildReplyComposerContent({
          presetBody,
          greetingName: extractGreetingName(detail.fromName, detail.fromEmail),
          signature: sigRaw,
          quotedBlock,
        });

      let nextText: string;
      let nextCaret: number;

      if (mode === "reply") {
        setReplyModeLabel("Reply");
        setReplyTo(targetReplyAddr);
        setReplyCc("");
        setReplySubject(
          /^re:/i.test(detail.subject)
            ? detail.subject
            : `Re: ${detail.subject}`,
        );
        const built = buildReplyBody();
        nextText = built.text;
        nextCaret = built.caret;
      } else if (mode === "reply_all") {
        setReplyModeLabel("Reply all");
        setReplyTo(targetReplyAddr);
        const myEmail = detail.accountEmail.toLowerCase();
        const others = [
          ...extractEmailAddresses(detail.toAddr),
          ...extractEmailAddresses(detail.ccAddr),
        ].filter(
          (addr) =>
            addr !== myEmail && addr !== targetReplyAddr.toLowerCase(),
        );
        setReplyCc(Array.from(new Set(others)).join(", "));
        setReplySubject(
          /^re:/i.test(detail.subject)
            ? detail.subject
            : `Re: ${detail.subject}`,
        );
        const built = buildReplyBody();
        nextText = built.text;
        nextCaret = built.caret;
      } else {
        setReplyModeLabel("Forward");
        setReplyTo("");
        setReplyCc("");
        setReplySubject(
          /^fwd?:/i.test(detail.subject)
            ? detail.subject
            : `Fwd: ${detail.subject}`,
        );
        const plain =
          detail.bodyText?.trim() ||
          (detail.bodyHtml ? stripHtmlPreview(detail.bodyHtml) : detail.snippet);
        const sigBlock = sigRaw ? `\n\n--\n${sigRaw}` : "";
        const quoted = `\n\n---------- Forwarded message ----------\nFrom: ${detail.fromName} <${detail.fromEmail}>\nDate: ${formatFullDate(detail.dateMs)}\nSubject: ${detail.subject}\nTo: ${detail.toAddr}\n\n${plain}`;
        nextText = `${sigBlock}${quoted}`;
        nextCaret = 0;
      }

      replyInitialTemplateRef.current = presetBody ? "" : nextText;
      pendingReplyCaretRef.current = nextCaret;
      setReplyText(nextText);
      setReplyOpen(true);
      setReplySessionId((n) => n + 1);
    },
    [detail, accounts],
  );

  const handleAiAssist = async (
    mode: "summarize" | "draft_reply",
    instruction?: string,
  ) => {
    if (!detail || aiBusy) return;
    const targetId = detail.id;
    if (mode === "summarize") {
      const cached = aiSummaryCacheRef.current.get(targetId);
      if (cached) {
        setAiSummary({ messageId: targetId, text: cached });
        return;
      }
    }
    setAiBusy(mode);
    try {
      const res = await rpc.call("ai_assist", {
        messageId: targetId,
        mode,
        ...(instruction ? { instruction } : {}),
      });
      if (mode === "summarize") {
        aiSummaryCacheRef.current.set(targetId, res.text);
        if (selectedIdRef.current === targetId) {
          setAiSummary({ messageId: targetId, text: res.text });
        }
      } else if (selectedIdRef.current === targetId) {
        openInlineComposer("reply", res.text);
        showToast({ text: "AI drafted a reply — review and send." }, 4000);
      }
    } catch (e) {
      showToast({ text: `AI error: ${String(e)}`, error: true });
    } finally {
      setAiBusy(null);
    }
  };

  useLayoutEffect(() => {
    if (!replyOpen || pendingReplyCaretRef.current === null) return;
    const pos = pendingReplyCaretRef.current;
    const el = replyTextareaRef.current;
    if (el) {
      const clamped = Math.min(pos, el.value.length);
      el.focus();
      el.setSelectionRange(clamped, clamped);
      el.scrollTop = 0;
      pendingReplyCaretRef.current = null;
    }
  }, [replyOpen, replySessionId]);

  const handleOpenRaw = useCallback(
    async (messageId: string) => {
      if (rawLoading) return;
      setRawLoading(true);
      setRawCopied(false);
      try {
        const res = await rpc.call("message_raw", { id: messageId });
        setRawModal(res);
      } catch (e) {
        showToast({ text: String(e), error: true });
      } finally {
        setRawLoading(false);
      }
    },
    [rawLoading, rpc, showToast],
  );

  const handleCopyRaw = useCallback(async () => {
    if (!rawModal) return;
    try {
      await navigator.clipboard.writeText(rawModal.raw);
      setRawCopied(true);
      window.setTimeout(() => setRawCopied(false), 2000);
    } catch (e) {
      showToast({ text: String(e), error: true });
    }
  }, [rawModal, showToast]);

  const handleDownloadRaw = useCallback(() => {
    if (!rawModal) return;
    const blob = new Blob([rawModal.raw], {
      type: "message/rfc822;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = rawModal.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [rawModal]);

  // Unified Escape stack for Activity Log, menus, and inline reply / compose (Radix dialogs handle their own Escape)
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (
        lightbox ||
        gmailConfirmModal ||
        snoozeDropIds ||
        rawModal ||
        previewAttachment ||
        confirmDialog ||
        navDrawerOpen
      ) {
        return;
      }
      if (mobileSearchOpen) {
        e.preventDefault();
        setMobileSearchOpen(false);
        return;
      }
      if (activityLogOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setActivityLogOpen(false);
        return;
      }
      if (snoozeMenuOpen) {
        e.preventDefault();
        setSnoozeMenuOpen(false);
        return;
      }
      if (scopeMenuFor) {
        e.preventDefault();
        setScopeMenuFor(null);
        return;
      }
      if (composeOpen && composePaneRef.current) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void composePaneRef.current.saveAndClose();
      } else if (replyOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void closeReplySaveDraft();
      }
    };
    window.addEventListener("keydown", onEsc, true);
    return () => window.removeEventListener("keydown", onEsc, true);
  }, [
    lightbox,
    gmailConfirmModal,
    snoozeDropIds,
    rawModal,
    previewAttachment,
    confirmDialog,
    navDrawerOpen,
    mobileSearchOpen,
    activityLogOpen,
    snoozeMenuOpen,
    scopeMenuFor,
    composeOpen,
    replyOpen,
    closeReplySaveDraft,
  ]);

  const ensureCardVisible = useCallback((id: string) => {
    const container = listScrollRef.current;
    if (!container) return;
    const cards = container.querySelectorAll<HTMLElement>("[data-email-card]");
    let target: HTMLElement | null = null;
    for (let i = 0; i < cards.length; i += 1) {
      if (cards[i]?.getAttribute("data-email-card") === id) {
        target = cards[i]!;
        break;
      }
    }
    if (!target) return;
    const contRect = container.getBoundingClientRect();
    const cardRect = target.getBoundingClientRect();
    if (cardRect.top < contRect.top) {
      container.scrollTop += Math.floor(cardRect.top - contRect.top);
    } else if (cardRect.bottom > contRect.bottom) {
      container.scrollTop += Math.ceil(cardRect.bottom - contRect.bottom);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) {
      lastScrolledSelectedIdRef.current = null;
      return;
    }
    if (lastScrolledSelectedIdRef.current === selectedId) return;
    const container = listScrollRef.current;
    if (!container) return;
    const cards = container.querySelectorAll<HTMLElement>("[data-email-card]");
    for (let i = 0; i < cards.length; i += 1) {
      if (cards[i]?.getAttribute("data-email-card") === selectedId) {
        lastScrolledSelectedIdRef.current = selectedId;
        ensureCardVisible(selectedId);
        break;
      }
    }
  }, [selectedId, messages, ensureCardVisible]);

  // Global keyboard triage shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !isMailFolder(tab) ||
        navDrawerOpen ||
        snoozeMenuOpen ||
        scopeMenuFor ||
        activityLogOpen ||
        composeOpen ||
        replyOpen ||
        lightbox ||
        rawModal ||
        previewAttachment ||
        snoozeDropIds ||
        gmailConfirmModal ||
        confirmDialog ||
        Boolean(
          document.querySelector(
            '[data-persistent-drawer-content][data-state="open"]',
          ),
        )
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const keyLower = e.key.toLowerCase();
      const canTriageFolder =
        tab !== "trash" && tab !== "archive" && tab !== "snoozed";

      if (keyLower === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        if (messages.length === 0) return;
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.min(idx + 1, messages.length - 1)];
        if (next) {
          setSelectedId(next.id);
          lastScrolledSelectedIdRef.current = next.id;
          ensureCardVisible(next.id);
          if (arrowOpenTimerRef.current)
            clearTimeout(arrowOpenTimerRef.current);
          arrowOpenTimerRef.current = setTimeout(() => {
            arrowOpenTimerRef.current = null;
            void openMessage(next.id);
          }, 120);
        }
      } else if (keyLower === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        if (messages.length === 0) return;
        const idx = messages.findIndex((m) => m.id === selectedId);
        const prev = messages[Math.max(idx - 1, 0)];
        if (prev) {
          setSelectedId(prev.id);
          lastScrolledSelectedIdRef.current = prev.id;
          ensureCardVisible(prev.id);
          if (arrowOpenTimerRef.current)
            clearTimeout(arrowOpenTimerRef.current);
          arrowOpenTimerRef.current = setTimeout(() => {
            arrowOpenTimerRef.current = null;
            void openMessage(prev.id);
          }, 120);
        }
      } else if (keyLower === "s" && selectedId) {
        e.preventDefault();
        const cur = messages.find((m) => m.id === selectedId);
        if (cur) void handleToggleStar(cur.id, cur.isStarred);
      } else if (keyLower === "e" && selectedId && canTriageFolder) {
        e.preventDefault();
        void handleAction(selectedId, "archive");
      } else if (
        (e.key === "Delete" || e.key === "Backspace" || e.key === "#") &&
        selectedId &&
        tab !== "trash"
      ) {
        e.preventDefault();
        void handleAction(selectedId, "trash");
      } else if (keyLower === "u" && selectedId && canTriageFolder) {
        e.preventDefault();
        void handleAction(selectedId, "unimportant");
      } else if (e.key === "!" && selectedId && canTriageFolder) {
        e.preventDefault();
        void handleAction(selectedId, "spam");
      } else if (keyLower === "z" && lastUndoIdRef.current) {
        e.preventDefault();
        void handleUndo(lastUndoIdRef.current);
      } else if (keyLower === "r" && !syncing && accounts.length > 0) {
        e.preventDefault();
        void handleSync();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    tab,
    navDrawerOpen,
    snoozeMenuOpen,
    scopeMenuFor,
    activityLogOpen,
    composeOpen,
    replyOpen,
    lightbox,
    rawModal,
    previewAttachment,
    snoozeDropIds,
    gmailConfirmModal,
    confirmDialog,
    messages,
    selectedId,
    syncing,
    accounts.length,
    ensureCardVisible,
    openMessage,
    handleToggleStar,
    handleAction,
    handleUndo,
    handleSync,
  ]);

  const handleReplyFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;
    try {
      const added = await readFilesAsAttachments(picked);
      setReplyAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      showToast({ text: String(err), error: true });
    }
  };

  const handleReplyPaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length === 0) return;
    e.preventDefault();
    try {
      const added = await readFilesAsAttachments(imageFiles);
      setReplyAttachments((prev) => [...prev, ...added]);
    } catch (err) {
      showToast({ text: String(err), error: true });
    }
  };

  const handleQueueReplySend = () => {
    if (replySendingRef.current) return;
    if (!detail || !replyTo.trim() || !replyText.trim()) return;
    replySendingRef.current = true;
    const payload = {
      accountId: detail.accountId,
      to: replyTo.trim(),
      cc: replyCc.trim(),
      bcc: "",
      subject: replySubject.trim() || `Re: ${detail.subject}`,
      text: replyText.trim(),
      ...(replyModeLabel !== "Forward" ? { replyToMessageId: detail.id } : {}),
      ...(replyDraftId ? { draftId: replyDraftId } : {}),
      attachments: replyAttachments,
    };
    setReplyOpen(false);
    setReplyCc("");
    setReplyText("");
    setReplyAttachments([]);
    setReplyDraftId(null);
    queueSendWithUndo(payload);
    window.setTimeout(() => {
      replySendingRef.current = false;
    }, 300);
  };

  const openNewCompose = () => {
    const sendable = accounts.filter((a) => a.canSend);
    const preferred =
      sendable.find((a) => a.id === selectedAccountId)?.id ??
      sendable[0]?.id ??
      accounts[0]?.id ??
      "";
    setComposeInitial({
      key: Date.now(),
      draftId: null,
      accountId: preferred,
      to: "",
      cc: "",
      bcc: "",
      subject: "",
      text: getSignatureBlock(preferred),
      attachments: [],
      replyToMessageId: null,
    });
  };

  const openDraftInCompose = (d: DraftDto) => {
    setComposeInitial({
      key: Date.now(),
      draftId: d.id,
      accountId: d.accountId,
      to: d.toAddr,
      cc: d.ccAddr,
      bcc: d.bccAddr,
      subject: d.subject,
      text: d.bodyText,
      attachments: d.attachments ?? [],
      replyToMessageId: d.replyToMessageId,
    });
  };

  const handleAutoSaveComposeDraft = useCallback(
    async (draft: {
      id?: string;
      accountId: string;
      to: string;
      cc: string;
      bcc: string;
      subject: string;
      text: string;
      attachments: LocalAttachment[];
      replyToMessageId: string | null;
    }): Promise<string | null> => {
      const res = await rpc.call("draft_save", draft);
      void loadStateRef.current();
      if (tabRef.current === "drafts") void loadDraftsRef.current();
      return res.id;
    },
    [rpc],
  );

  // Accounts callbacks
  const handleSaveOAuth = async (
    clientId: string,
    clientSecret: string,
  ): Promise<boolean> => {
    try {
      await rpc.call("config_save_oauth", { clientId, clientSecret });
      showToast({
        text: "Google OAuth saved. You can now connect Gmail accounts.",
      });
      void loadState();
      return true;
    } catch (e) {
      showToast({ text: String(e), error: true });
      return false;
    }
  };

  const handleConnectAccount = async () => {
    setConnecting(true);
    try {
      const { authUrl } = await rpc.call("account_connect");
      setPendingAuthUrl(authUrl);
      navigate.openUrl(authUrl);
    } catch (e) {
      setConnecting(false);
      setPendingAuthUrl(null);
      showToast({ text: String(e), error: true });
    }
  };

  const handleCancelOAuth = async () => {
    try {
      await rpc.call("oauth_cancel");
    } catch {
      // ignore
    }
    setConnecting(false);
    setPendingAuthUrl(null);
  };

  const handleRequestDisconnect = (acc: AccountDto) => {
    setConfirmDialog({
      title: `Disconnect ${acc.email}?`,
      description:
        "This removes locally cached emails, rules, and credentials for this mailbox from BB. Messages on your mail server are untouched.",
      confirmLabel: "Disconnect",
      destructive: true,
      onConfirm: () => {
        void (async () => {
          try {
            await rpc.call("account_disconnect", { id: acc.id });
            if (selectedAccountId === acc.id) setSelectedAccountId(null);
            if (detail?.accountId === acc.id) clearSelectedDetail();
            showToast({ text: `Disconnected ${acc.email}.` });
            void loadState();
            void loadMessages();
          } catch (e) {
            showToast({ text: String(e), error: true });
          }
        })();
      },
    });
  };

  const handleToggleAccountNotify = async (acc: AccountDto) => {
    try {
      const next = !acc.notifyEnabled;
      await rpc.call("account_set_notify", { id: acc.id, enabled: next });
      setAccounts((prev) =>
        prev.map((a) => (a.id === acc.id ? { ...a, notifyEnabled: next } : a)),
      );
      showToast({
        text: next
          ? `OS notifications enabled for ${acc.email}.`
          : `OS notifications disabled for ${acc.email}.`,
      });
    } catch (e) {
      showToast({ text: String(e), error: true });
    }
  };

  const handleChangeSyncInterval = async (acc: AccountDto, minutes: number) => {
    try {
      await rpc.call("account_set_sync_interval", { id: acc.id, minutes });
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === acc.id ? { ...a, syncIntervalMin: minutes } : a,
        ),
      );
      showToast({
        text:
          minutes === 0
            ? `Auto-sync disabled for ${acc.email} (manual only).`
            : `Sync interval for ${acc.email}: every ${minutes} min.`,
      });
    } catch (e) {
      showToast({ text: String(e), error: true });
    }
  };

  const handleSaveSignature = async (
    accId: string,
    signature: string,
  ): Promise<boolean> => {
    try {
      await rpc.call("account_set_signature", { id: accId, signature });
      setAccounts((prev) =>
        prev.map((a) => (a.id === accId ? { ...a, signature } : a)),
      );
      showToast({ text: "Signature saved." }, 3000);
      return true;
    } catch (e) {
      showToast({ text: String(e), error: true });
      return false;
    }
  };

  const handleSyncGmailRules = useCallback(
    async (silent = false) => {
      if (syncingGmailRules) return;
      setSyncingGmailRules(true);
      try {
        const res = await rpc.call("rules_sync_gmail", {});
        lastRulesSyncAtRef.current = Date.now();
        await Promise.all([loadRules(), loadState()]);
        if (!silent) {
          showToast({
            text:
              res.imported > 0 || res.pruned > 0
                ? `Synced Gmail filters: +${res.imported} imported, -${res.pruned} removed.`
                : `Gmail server filters are up to date (${res.checkedAccounts} mailbox${res.checkedAccounts === 1 ? "" : "es"} checked).`,
          });
        }
      } catch (e) {
        if (!silent) showToast({ text: String(e), error: true });
      } finally {
        setSyncingGmailRules(false);
      }
    },
    [syncingGmailRules, rpc, loadRules, loadState, showToast],
  );

  // Auto-sync server-side Gmail filters whenever the user opens the Rules tab (throttled 30s)
  useEffect(() => {
    if (tab !== "rules" || !stateLoaded) return;
    const hasGmail = accounts.some((a) => a.provider === "gmail_oauth");
    if (!hasGmail) return;
    if (Date.now() - lastRulesSyncAtRef.current < 30_000) return;
    void handleSyncGmailRules(true);
  }, [tab, stateLoaded, accounts, handleSyncGmailRules]);

  const handleDeleteRule = async (id: number) => {
    const prevRules = rules;
    const prevCount = rulesCount;
    setRules((prev) => prev.filter((r) => r.id !== id));
    setRulesCount((c) => Math.max(0, c - 1));
    showToast({ text: "Rule removed." }, 2500);
    try {
      await rpc.call("rule_delete", { id });
      void loadStateRef.current();
    } catch (e) {
      setRules(prevRules);
      setRulesCount(prevCount);
      showToast({ text: `Failed to delete rule: ${String(e)}`, error: true });
    }
  };

  const handleDeleteDraft = async (id: string) => {
    const prevDrafts = drafts;
    const prevTotal = draftsTotal;
    setDrafts((prev) => prev.filter((d) => d.id !== id));
    setDraftsTotal((c) => Math.max(0, c - 1));
    showToast({ text: "Draft deleted." }, 2500);
    try {
      await rpc.call("draft_delete", { id });
      void loadStateRef.current();
    } catch (e) {
      setDrafts(prevDrafts);
      setDraftsTotal(prevTotal);
      showToast({ text: String(e), error: true });
    }
  };

  const handleToggleOsNotifications = async () => {
    const prev = osNotifications;
    const next = !prev;
    setOsNotifications(next);
    showToast(
      {
        text: next ? "OS notifications enabled." : "OS notifications disabled.",
      },
      2500,
    );
    try {
      await rpc.call("config_set_notifications", { enabled: next });
    } catch (e) {
      setOsNotifications(prev);
      showToast({ text: String(e), error: true });
    }
  };

  const handleInstallNotificationHelper = async () => {
    if (installingNotifyHelper) return;
    setInstallingNotifyHelper(true);
    try {
      const res = await rpc.call("config_install_notifications_helper");
      setOsNotificationHelperInstalled(res.osNotificationHelperInstalled);
      setOsNotificationButtonsReady(res.osNotificationButtonsReady);
      setOsNotificationCanAutoInstall(res.osNotificationCanAutoInstall);
      setOsNotificationLabel(res.osNotificationLabel);
      setOsNotificationInstallHint(res.osNotificationInstallHint);
      setOsNotificationPermissionIssue(res.osNotificationPermissionIssue);
      setOsNotificationPermissionFixSteps(res.osNotificationPermissionFixSteps);
      setOsNotificationCanOpenSettings(res.osNotificationCanOpenSettings);
      showToast({ text: res.detail, error: !res.ok });
    } catch (e) {
      showToast({ text: String(e), error: true });
    } finally {
      setInstallingNotifyHelper(false);
    }
  };

  const handleOpenOsNotificationSettings = async () => {
    try {
      const res = await rpc.call("config_open_os_notification_settings");
      showToast({ text: res.detail, error: !res.ok });
    } catch (e) {
      showToast({ text: String(e), error: true });
    }
  };

  const handleRecheckAndTestNotifications = async () => {
    if (checkingNotifyStatus) return;
    setCheckingNotifyStatus(true);
    try {
      const res = await rpc.call("toast_test");
      await loadState();
      showToast({ text: res.detail, error: !res.sent });
    } catch (e) {
      showToast({ text: String(e), error: true });
    } finally {
      setCheckingNotifyStatus(false);
    }
  };

  // Automatically re-check OS notification permissions when the user switches back from OS Settings
  useEffect(() => {
    if (osNotificationButtonsReady || !osNotifications || !osNotificationSupported) {
      return;
    }
    const onFocus = () => {
      void loadState();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [osNotificationButtonsReady, osNotifications, osNotificationSupported, loadState]);

  const handleChangeAiLanguage = async (language: string) => {
    try {
      const res = await rpc.call("config_set_ai_language", { language });
      setAiLanguage(res.language);
      const opt = getAiLanguageOption(res.language);
      showToast({
        text: `AI summary language: ${opt.label}`,
      });
    } catch (e) {
      showToast({ text: String(e), error: true });
    }
  };

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    const prev = autoUpdate;
    setAutoUpdate(enabled);
    try {
      const res = await rpc.call("config_set_auto_update", { enabled });
      setAutoUpdate(res.enabled);
    } catch (e) {
      setAutoUpdate(prev);
      showToast({ text: String(e), error: true });
    }
  };

  const handleCheckUpdateNow = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await rpc.call("config_check_update");
      showToast({
        text: res.detail,
        error: res.status === "error",
      });
    } catch (e) {
      showToast({ text: String(e), error: true });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleDetectMailboxes = async (emails: string[]) => {
    const res = await rpc.call("mailboxes_detect", { emails });
    return res.mailboxes;
  };

  const handleConnectImap = async (payload: {
    email: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    imapUser: string;
    imapPassword: string;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUser: string;
    smtpPassword: string;
  }): Promise<boolean> => {
    try {
      const res = await rpc.call("account_connect_imap", payload);
      showToast({
        text: `Connected ${res.email} via IMAP/SMTP. Syncing mail…`,
      });
      void loadState();
      setTab("inbox");
      return true;
    } catch (e) {
      showToast({ text: String(e), error: true });
      return false;
    }
  };

  const matchTypeOptions = useMemo(() => {
    if (!detail) return [];
    const opts: Array<{ type: MatchType; label: string; hint: string }> = [];
    opts.push({
      type: "sender_subject",
      label: "Sender + Subject",
      hint: detail.suggestedRule.subjectPattern ?? detail.subject.slice(0, 48),
    });
    opts.push({ type: "sender", label: "Sender", hint: detail.fromEmail });
    if (detail.hasListId) {
      opts.push({
        type: "list_id",
        label: "Mailing list (List-ID)",
        hint: "Only this mailing list",
      });
    }
    const domain = detail.fromEmail.split("@")[1];
    if (domain) {
      opts.push({
        type: "domain",
        label: `Domain @${domain}`,
        hint: "All senders from this domain",
      });
    }
    return opts;
  }, [detail]);

  const snoozePresets = useMemo(
    () => (snoozeMenuOpen || snoozeDropIds ? computeSnoozePresets() : []),
    [snoozeMenuOpen, snoozeDropIds],
  );

  const activeCounts = useMemo(() => {
    if (selectedAccountId) {
      const acc = accounts.find((a) => a.id === selectedAccountId);
      if (acc) {
        return {
          inbox: acc.inboxCount,
          unread: acc.unreadCount,
          starred: acc.starredCount,
          starredUnread: acc.starredUnreadCount,
          snoozed: acc.snoozedCount,
          snoozedUnread: acc.snoozedUnreadCount,
          sent: acc.sentCount,
          drafts: acc.draftsCount,
          archive: acc.archiveCount,
          archiveUnread: acc.archiveUnreadCount,
          trash: acc.trashCount,
          trashUnread: acc.trashUnreadCount,
        };
      }
    }
    return {
      inbox: inboxTotal,
      unread: unreadTotal,
      starred: starredTotal,
      starredUnread: starredUnreadTotal,
      snoozed: snoozedTotal,
      snoozedUnread: snoozedUnreadTotal,
      sent: sentTotal,
      drafts: draftsTotal,
      archive: archiveTotal,
      archiveUnread: archiveUnreadTotal,
      trash: trashTotal,
      trashUnread: trashUnreadTotal,
    };
  }, [
    selectedAccountId,
    accounts,
    inboxTotal,
    unreadTotal,
    starredTotal,
    starredUnreadTotal,
    snoozedTotal,
    snoozedUnreadTotal,
    sentTotal,
    draftsTotal,
    archiveTotal,
    archiveUnreadTotal,
    trashTotal,
    trashUnreadTotal,
  ]);

  const getAccountCountsForActiveTab = (
    acc: AccountDto,
  ): { total: number; unread: number } => {
    switch (tab) {
      case "important":
        return { total: acc.starredCount, unread: acc.starredUnreadCount };
      case "snoozed":
        return { total: acc.snoozedCount, unread: acc.snoozedUnreadCount };
      case "sent":
        return { total: acc.sentCount, unread: 0 };
      case "drafts":
        return { total: acc.draftsCount, unread: 0 };
      case "archive":
        return { total: acc.archiveCount, unread: acc.archiveUnreadCount };
      case "trash":
        return { total: acc.trashCount, unread: acc.trashUnreadCount };
      default:
        return { total: acc.inboxCount, unread: acc.unreadCount };
    }
  };

  const allMailboxesCountsForActiveTab: { total: number; unread: number } = (() => {
    switch (tab) {
      case "important":
        return { total: starredTotal, unread: starredUnreadTotal };
      case "snoozed":
        return { total: snoozedTotal, unread: snoozedUnreadTotal };
      case "sent":
        return { total: sentTotal, unread: 0 };
      case "drafts":
        return { total: draftsTotal, unread: 0 };
      case "archive":
        return { total: archiveTotal, unread: archiveUnreadTotal };
      case "trash":
        return { total: trashTotal, unread: trashUnreadTotal };
      default:
        return { total: inboxTotal, unread: unreadTotal };
    }
  })();

  const renderCountLabel = (total: number, unread: number) => {
    if (unread > 0) {
      return (
        <>
          <span className="text-foreground">{total}</span>
          <span className="mx-0.5 text-muted-foreground/60">/</span>
          <span className="font-semibold text-foreground">{unread}</span>
        </>
      );
    }
    return <span className="text-muted-foreground">{total}</span>;
  };

  const navItems: Array<{
    key: TabKey;
    label: string;
    icon: string;
    iconClass: string;
    total: number;
    unread: number;
    title: string;
  }> = [
    {
      key: "inbox",
      label: "Inbox",
      icon: "Mail",
      iconClass: "text-sky-600 dark:text-sky-400",
      total: activeCounts.inbox,
      unread: activeCounts.unread,
      title:
        activeCounts.unread > 0
          ? `${activeCounts.inbox} in Inbox (${activeCounts.unread} unread)`
          : `${activeCounts.inbox} in Inbox`,
    },
    {
      key: "important",
      label: "Starred",
      icon: "Star",
      iconClass: "text-amber-500 dark:text-amber-400",
      total: activeCounts.starred,
      unread: activeCounts.starredUnread,
      title:
        activeCounts.starredUnread > 0
          ? `${activeCounts.starred} Starred (${activeCounts.starredUnread} unread)`
          : `${activeCounts.starred} Starred`,
    },
    {
      key: "snoozed",
      label: "Snoozed",
      icon: "Clock",
      iconClass: "text-violet-600 dark:text-violet-400",
      total: activeCounts.snoozed,
      unread: activeCounts.snoozedUnread,
      title:
        activeCounts.snoozedUnread > 0
          ? `${activeCounts.snoozed} Snoozed (${activeCounts.snoozedUnread} unread)`
          : `${activeCounts.snoozed} Snoozed`,
    },
    {
      key: "sent",
      label: "Sent",
      icon: "Send",
      iconClass: "text-blue-600 dark:text-blue-400",
      total: activeCounts.sent,
      unread: 0,
      title: `${activeCounts.sent} Sent`,
    },
    {
      key: "drafts",
      label: "Drafts",
      icon: "FileText",
      iconClass: "text-teal-600 dark:text-teal-400",
      total: activeCounts.drafts,
      unread: 0,
      title: `${activeCounts.drafts} Drafts`,
    },
    {
      key: "archive",
      label: "Archive",
      icon: "Archive",
      iconClass: "text-emerald-600 dark:text-emerald-400",
      total: activeCounts.archive,
      unread: activeCounts.archiveUnread,
      title:
        activeCounts.archiveUnread > 0
          ? `${activeCounts.archive} in Archive (${activeCounts.archiveUnread} unread)`
          : `${activeCounts.archive} in Archive`,
    },
    {
      key: "trash",
      label: "Trash",
      icon: "Trash2",
      iconClass: "text-rose-600 dark:text-rose-400",
      total: activeCounts.trash,
      unread: activeCounts.trashUnread,
      title:
        activeCounts.trashUnread > 0
          ? `${activeCounts.trash} in Trash (${activeCounts.trashUnread} unread)`
          : `${activeCounts.trash} in Trash`,
    },
  ];

  const handleCardToggleStar = useCallback(
    (id: string, cur: boolean) => {
      void handleToggleStar(id, cur);
    },
    [handleToggleStar],
  );

  const handleCardRestoreToInbox = useCallback(
    (id: string) => {
      void handleRestoreToInbox(id);
    },
    [handleRestoreToInbox],
  );

  const handleCardAction = useCallback(
    (id: string, action: "archive" | "trash" | "unimportant" | "spam") => {
      void handleAction(id, action);
    },
    [handleAction],
  );

  const handleClearActivityLogs = useCallback(() => {
    setActivityLogs([]);
    void rpc.call("activity_logs_clear").catch(() => {});
  }, [rpc]);

  const composePaneNode = composeInitial ? (
    <ComposePane
      key={composeInitial.key}
      ref={composePaneRef}
      isCompact={isCompact}
      initial={composeInitial}
      accounts={accounts}
      getSignatureBlock={getSignatureBlock}
      onAutoSaveDraft={handleAutoSaveComposeDraft}
      onCloseSaved={(saved) => {
        setComposeInitial(null);
        if (saved) showToast({ text: "Saved to Drafts." }, 3500);
      }}
      onDiscard={() => setComposeInitial(null)}
      onConfirmDiscard={(onConfirmed) =>
        setConfirmDialog({
          title: "Discard draft?",
          description: "Your unsaved message will be discarded.",
          confirmLabel: "Discard",
          destructive: true,
          onConfirm: onConfirmed,
        })
      }
      onQueueSend={(payload) => {
        setComposeInitial(null);
        queueSendWithUndo(payload);
      }}
      onOpenLightbox={(images, index) => setLightbox({ images, index })}
      onPreviewAttachment={setPreviewAttachment}
      onError={(msg) => showToast({ text: msg, error: true })}
    />
  ) : null;

  const canSendAny = accounts.some((a) => a.canSend);
  const activityLogErrorCount = useMemo(
    () => activityLogs.filter((e) => e.level === "error").length,
    [activityLogs],
  );
  const showNotificationDot =
    stateLoaded &&
    osNotifications &&
    osNotificationSupported &&
    !osNotificationButtonsReady;
  const showOnboarding =
    stateLoaded &&
    !composeOpen &&
    accounts.length === 0 &&
    !onboardingDismissed;
  const compactScreen = resolveCompactScreen({
    showOnboarding,
    composeOpen,
    tab,
    selectedId,
  });
  const activeAccount = useMemo(
    () =>
      selectedAccountId
        ? (accounts.find((a) => a.id === selectedAccountId) ?? null)
        : null,
    [accounts, selectedAccountId],
  );
  const hasAnyAccountSyncError = useMemo(
    () => accounts.some((a) => Boolean(a.lastError)),
    [accounts],
  );
  const expiredAuthAccounts = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.provider === "gmail_oauth" &&
          Boolean(a.lastError) &&
          /invalid_grant|expired or revoked|token has been revoked|token error:|token refresh failed/i.test(
            a.lastError ?? "",
          ),
      ),
    [accounts],
  );

  // Restore scroll position once when returning to the mobile list from Reader
  useLayoutEffect(() => {
    if (!isCompact || compactScreen !== "list") return;
    const el = listScrollRef.current;
    const saved = mobileListScrollTopRef.current;
    if (el && saved > 0) {
      el.scrollTop = saved;
      mobileListScrollTopRef.current = 0;
    }
  }, [isCompact, compactScreen]);

  const sidebarNavProps = {
    tab,
    serverSearchQuery,
    canSendAny,
    navItems,
    accounts,
    selectedAccountId,
    allMailboxesCounts: allMailboxesCountsForActiveTab,
    getAccountCounts: getAccountCountsForActiveTab,
    renderCountLabel,
    rulesCount,
    showNotificationDot,
    draggingIdsCount: draggingIds.length,
    dropTargetTab,
    activityLogEntryCount: activityLogs.length,
    activityLogErrorCount,
    syncing,
    onCompose: () => {
      setNavDrawerOpen(false);
      if (composePaneRef.current) {
        void composePaneRef.current.saveAndClose().then(() => openNewCompose());
      } else {
        openNewCompose();
      }
    },
    onSelectTab: (next: TabKey) => switchTab(next),
    onSelectAllMailboxes: () => selectAccountFilter(null),
    onSelectAccount: (accId: string | null) => selectAccountFilter(accId),
    onOpenAccounts: () => {
      setOnboardingDismissed(true);
      switchTab("accounts");
    },
  };

  const showMobileFab =
    isCompact &&
    stateLoaded &&
    canSendAny &&
    (compactScreen === "list" || (compactScreen === "secondary" && tab === "drafts")) &&
    selectedBulkIds.length === 0 &&
    !navDrawerOpen &&
    !activityLogOpen;

  const hideTopHeaderOnCompact =
    isCompact && (compactScreen === "reader" || compactScreen === "compose");

  return (
    <div
      ref={pluginRootRef}
      className={cn(
        "relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground",
        resizing && "select-none cursor-col-resize",
      )}
      data-bb-plugin="email"
      data-layout-mode={layoutMode}
    >
      {/* MAIN WORKSPACE: 3-pane (wide >=1024px) | 2-pane + drawer (medium 768-1023px) | 1-pane stack + drawer (compact <768px) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* COLUMN 1: RESIZABLE LEFT FOLDER & ACCOUNT SIDEBAR (Desktop only) */}
        {isWide && (
          <>
            <aside
              className="flex shrink-0 flex-col border-r border-border bg-card/30"
              style={{ width: sidebarWidth }}
            >
              <SidebarNav {...sidebarNavProps} />
            </aside>

            {/* Drag handle between Sidebar and Main area */}
            <div
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize sidebar (double-click to reset)"
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                dragStartRef.current = { x: e.clientX, startW: sidebarWidth };
                setResizing("sidebar");
              }}
              onDoubleClick={() => {
                setSidebarWidth(205);
                try {
                  localStorage.removeItem("bb_email_sidebar_w");
                } catch {
                  // ignore
                }
              }}
              className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-primary/40"
            />
          </>
        )}

        {/* RIGHT MAIN AREA: TOP BAR + CONTENT */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* COMPACT MOBILE HEADER (List / Secondary / Onboarding) */}
          {isCompact && !hideTopHeaderOnCompact && (
            <header
              data-mobile-header="true"
              className={cn(
                "flex min-h-12 shrink-0 items-center justify-between gap-1.5 border-b border-border px-2 py-1.5 transition-colors",
                selectedBulkIds.length > 0 ? "bg-primary/10" : "bg-background",
              )}
            >
              {selectedBulkIds.length > 0 ? (
                <>
                  <div className="flex shrink-0 items-center gap-1">
                    {(() => {
                      const allSelected =
                        messages.length > 0 &&
                        selectedBulkIds.length === messages.length;
                      return (
                        <button
                          type="button"
                          data-mobile-select-all="true"
                          aria-pressed={allSelected}
                          aria-label={
                            allSelected
                              ? "Deselect all messages"
                              : "Select all messages"
                          }
                          title={allSelected ? "Deselect all" : "Select all"}
                          onClick={() => {
                            if (allSelected) {
                              setCheckedIds({});
                            } else {
                              const all: Record<string, boolean> = {};
                              for (const m of messages) all[m.id] = true;
                              setCheckedIds(all);
                            }
                          }}
                          className="flex h-10 w-10 items-center justify-center rounded-md hover:bg-muted"
                        >
                          <span
                            className={cn(
                              "flex h-5 w-5 items-center justify-center rounded border-2 transition-colors",
                              allSelected
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-primary bg-primary/15 text-primary",
                            )}
                          >
                            {allSelected ? (
                              <svg
                                viewBox="0 0 16 16"
                                className="size-3.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <polyline points="3 8.5 6.5 12 13 4.5" />
                              </svg>
                            ) : (
                              <svg
                                viewBox="0 0 16 16"
                                className="size-3.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                aria-hidden="true"
                              >
                                <line x1="3" y1="8" x2="13" y2="8" />
                              </svg>
                            )}
                          </span>
                        </button>
                      );
                    })()}
                    <span className="min-w-[20px] text-base font-semibold tabular-nums">
                      {selectedBulkIds.length}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={actionBusy}
                      aria-label="Mark selected as read"
                      title="Mark read"
                      className="flex h-10 w-10 items-center justify-center rounded-md text-foreground hover:bg-muted disabled:opacity-45"
                      onClick={() => void handleBulkAction("read")}
                    >
                      <MailOpenGlyph className="size-5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      aria-label="Mark selected as unread"
                      title="Mark unread"
                      className="flex h-10 w-10 items-center justify-center rounded-md text-foreground hover:bg-muted disabled:opacity-45"
                      onClick={() => void handleBulkAction("unread")}
                    >
                      <Icon name="Mail" className="size-5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      aria-label="Star selected"
                      title="Star"
                      className="flex h-10 w-10 items-center justify-center rounded-md text-amber-500 hover:bg-muted disabled:opacity-45"
                      onClick={() => void handleBulkAction("star")}
                    >
                      <StarGlyph filled={false} className="size-5" />
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      aria-label="Snooze selected"
                      title="Snooze"
                      className="flex h-10 w-10 items-center justify-center rounded-md text-violet-500 hover:bg-muted disabled:opacity-45"
                      onClick={() => setSnoozeDropIds([...selectedBulkIds])}
                    >
                      <Icon name="Clock" className="size-5" />
                    </button>
                    {tab === "archive" || tab === "trash" || tab === "snoozed" ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-label="Move selected to Inbox"
                        title="Move to Inbox"
                        className="flex h-10 w-10 items-center justify-center rounded-md text-sky-600 hover:bg-muted disabled:opacity-45 dark:text-sky-400"
                        onClick={() => void handleBulkAction("inbox")}
                      >
                        <InboxMoveGlyph className="size-5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-label="Archive selected"
                        title="Archive"
                        className="flex h-10 w-10 items-center justify-center rounded-md text-emerald-600 hover:bg-muted disabled:opacity-45 dark:text-emerald-400"
                        onClick={() => void handleBulkAction("archive")}
                      >
                        <Icon name="Archive" className="size-5" />
                      </button>
                    )}
                    {tab !== "trash" && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        aria-label="Delete selected"
                        title="Delete"
                        className="flex h-10 w-10 items-center justify-center rounded-md text-rose-600 hover:bg-muted disabled:opacity-45 dark:text-rose-400"
                        onClick={() => void handleBulkAction("trash")}
                      >
                        <Icon name="Trash2" className="size-5" />
                      </button>
                    )}
                  </div>
                </>
              ) : mobileSearchOpen ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runServerSearch();
                  }}
                >
                  <button
                    type="button"
                    aria-label="Close search"
                    onClick={() => {
                      setMobileSearchOpen(false);
                      setServerSearchQuery(null);
                      setSearchQuery("");
                    }}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ArrowLeftGlyph className="size-5" />
                  </button>
                  <div className="relative flex min-w-0 flex-1 items-center">
                    <Input
                      value={searchQuery}
                      autoFocus
                      enterKeyHint="search"
                      onChange={(e) => {
                        const next = e.target.value;
                        setSearchQuery(next);
                        if (
                          serverSearchQuery !== null &&
                          next.trim() !== serverSearchQuery
                        ) {
                          setServerSearchQuery(null);
                        }
                      }}
                      placeholder="Search mail…"
                      className="h-10 min-w-0 flex-1 pr-9 text-base"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => {
                          setSearchQuery("");
                          setServerSearchQuery(null);
                        }}
                        className="absolute right-1 flex h-8 w-8 items-center justify-center rounded-md text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  {searchQuery.trim() && (
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      disabled={searchingServer}
                      className="h-10 shrink-0 px-3 text-xs"
                    >
                      {searchingServer ? "…" : "Server"}
                    </Button>
                  )}
                </form>
              ) : (
                <>
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <button
                      type="button"
                      aria-label="Open folders and mailboxes"
                      onClick={() => setNavDrawerOpen(true)}
                      className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
                    >
                      <MenuGlyph className="size-5" />
                      {(showNotificationDot ||
                        hasAnyAccountSyncError ||
                        activityLogErrorCount > 0) && (
                        <span
                          className={cn(
                            "absolute right-2 top-2 size-2 rounded-full",
                            hasAnyAccountSyncError || activityLogErrorCount > 0
                              ? "bg-destructive"
                              : "bg-amber-500",
                          )}
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setNavDrawerOpen(true)}
                      className="flex min-w-0 flex-1 flex-col items-start rounded-md px-1 py-0.5 text-left hover:bg-muted/50"
                    >
                      <span className="w-full truncate text-sm font-semibold leading-tight text-foreground">
                        {getTabDisplayLabel(tab, serverSearchQuery)}
                      </span>
                      {activeAccount && (
                        <span className="flex w-full items-center gap-1 text-[11px] leading-tight text-muted-foreground">
                          <span
                            className="size-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: activeAccount.color }}
                          />
                          <span className="truncate">{activeAccount.email}</span>
                        </span>
                      )}
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {activityLogErrorCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setActivityLogOpen(true)}
                        aria-label={`${activityLogErrorCount} sync or mail errors`}
                        className="flex h-8 items-center gap-1 rounded-full bg-destructive/15 px-2 text-[11px] font-semibold text-destructive"
                      >
                        <span className="size-1.5 rounded-full bg-destructive" />
                        {activityLogErrorCount}
                      </button>
                    )}
                    {isMailFolder(tab) && (
                      <button
                        type="button"
                        aria-label="Search mail"
                        onClick={() => setMobileSearchOpen(true)}
                        className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <SearchGlyph className="size-4.5" />
                      </button>
                    )}
                    {tab === "inbox" && !serverSearchQuery && (
                      <Button
                        size="sm"
                        variant={onlyUnread ? "secondary" : "ghost"}
                        onClick={toggleOnlyUnread}
                        className="h-9 px-2.5 text-xs"
                      >
                        Unread
                      </Button>
                    )}
                    <button
                      type="button"
                      disabled={syncing || accounts.length === 0}
                      onClick={() => void handleSync()}
                      aria-label={syncing ? "Syncing mail" : "Refresh mail"}
                      className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <RefreshGlyph
                        className={cn("size-4", syncing && "animate-spin")}
                      />
                    </button>
                  </div>
                </>
              )}
            </header>
          )}

          {/* TABLET & DESKTOP TOP SEARCH BAR */}
          {!isCompact && (
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {isMedium && (
                  <button
                    type="button"
                    aria-label="Open folders and mailboxes"
                    onClick={() => setNavDrawerOpen(true)}
                    className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
                  >
                    <MenuGlyph className="size-4.5" />
                    {(showNotificationDot ||
                      hasAnyAccountSyncError ||
                      activityLogErrorCount > 0) && (
                      <span
                        className={cn(
                          "absolute right-1.5 top-1.5 size-1.5 rounded-full",
                          hasAnyAccountSyncError || activityLogErrorCount > 0
                            ? "bg-destructive"
                            : "bg-amber-500",
                        )}
                      />
                    )}
                  </button>
                )}
                <form
                  className="flex min-w-0 flex-1 items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runServerSearch();
                  }}
                >
                  <Input
                    value={searchQuery}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSearchQuery(next);
                      if (
                        serverSearchQuery !== null &&
                        next.trim() !== serverSearchQuery
                      ) {
                        setServerSearchQuery(null);
                      }
                    }}
                    placeholder="Search mail (press Enter to search full server history)…"
                    className="h-8 max-w-xl text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    disabled={searchingServer || !searchQuery.trim()}
                    className="h-8 shrink-0 px-2.5 text-xs"
                  >
                    {searchingServer ? "Searching…" : "Search Server"}
                  </Button>
                  {serverSearchQuery && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 shrink-0 px-2 text-xs text-muted-foreground"
                      onClick={() => {
                        setServerSearchQuery(null);
                        setSearchQuery("");
                      }}
                    >
                      Clear ✕
                    </Button>
                  )}
                </form>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {isMedium && activityLogErrorCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setActivityLogOpen(true)}
                    className="flex h-7 items-center gap-1 rounded-full bg-destructive/15 px-2 text-[11px] font-semibold text-destructive hover:bg-destructive/25"
                  >
                    {activityLogErrorCount} error
                    {activityLogErrorCount === 1 ? "" : "s"}
                  </button>
                )}
                {tab === "inbox" && !serverSearchQuery && (
                  <Button
                    size="sm"
                    variant={onlyUnread ? "secondary" : "ghost"}
                    onClick={toggleOnlyUnread}
                    className="h-8 px-2.5 text-xs"
                  >
                    Unread
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={syncing || accounts.length === 0}
                  onClick={() => void handleSync()}
                  className="h-8 gap-1.5 px-2.5 text-xs"
                >
                  <RefreshGlyph
                    className={cn("size-3.5", syncing && "animate-spin")}
                  />
                  {syncing ? "Syncing…" : "Refresh"}
                </Button>
              </div>
            </header>
          )}

          {stateLoaded &&
            !hideTopHeaderOnCompact &&
            accounts.length > 0 &&
            osNotifications &&
            osNotificationSupported &&
            !osNotificationButtonsReady &&
            !notifyBannerDismissed &&
            tab !== "accounts" && (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200">
                {installingNotifyHelper || checkingNotifyStatus ? (
                  <div className="flex items-center gap-2">
                    <span className="size-3.5 animate-spin rounded-full border-2 border-amber-600/30 border-t-amber-600 dark:border-amber-300/30 dark:border-t-amber-300" />
                    <span>
                      {installingNotifyHelper
                        ? "Installing alerter and checking macOS notification settings…"
                        : "Checking system notification settings…"}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                      {!osNotificationHelperInstalled ? (
                        <span>
                          <strong>Step 1 — Popup buttons:</strong> Install{" "}
                          <code className="rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[11px]">
                            alerter
                          </code>{" "}
                          for <strong>Delete / Ignore / Spam</strong> buttons on notifications.
                        </span>
                      ) : (
                        <span>
                          <strong>Step 2 — Enable OS notifications:</strong>{" "}
                          {osNotificationPermissionIssue}{" "}
                          {osNotificationPermissionFixSteps}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!osNotificationHelperInstalled ? (
                        osNotificationCanAutoInstall ? (
                          <Button
                            size="sm"
                            onClick={() => void handleInstallNotificationHelper()}
                            className="h-7 bg-amber-600 px-2.5 text-xs text-white hover:bg-amber-700"
                          >
                            Install in 1 Click
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() =>
                              navigate.toCompose({
                                initialPrompt:
                                  buildNotificationsAssistPrompt(osNotificationLabel),
                                focusPrompt: true,
                              })
                            }
                            className="h-7 bg-amber-600 px-2.5 text-xs text-white hover:bg-amber-700"
                          >
                            Install with AI Assist
                          </Button>
                        )
                      ) : (
                        <>
                          {osNotificationCanOpenSettings && (
                            <Button
                              size="sm"
                              onClick={() => void handleOpenOsNotificationSettings()}
                              className="h-7 bg-amber-600 px-2.5 text-xs text-white hover:bg-amber-700"
                            >
                              Open Notification Settings
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleRecheckAndTestNotifications()}
                            className="h-7 border-amber-500/40 px-2 text-xs"
                          >
                            Re-check &amp; Test
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => switchTab("accounts")}
                        className="h-7 border-amber-500/40 px-2 text-xs"
                      >
                        Settings
                      </Button>
                      <button
                        type="button"
                        aria-label="Dismiss notification helper reminder"
                        onClick={() => setNotifyBannerDismissed(true)}
                        className="rounded px-1.5 py-0.5 text-amber-800/70 hover:bg-amber-500/15 hover:text-amber-950 dark:text-amber-200/70 dark:hover:text-amber-100"
                      >
                        ✕
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

          {stateLoaded &&
            expiredAuthAccounts.length > 0 &&
            !composeOpen && (
              <div
                role="alert"
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/35 bg-destructive/12 px-3 py-2 text-xs text-destructive"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-semibold">
                    Gmail authorization expired
                  </span>{" "}
                  for{" "}
                  <span className="font-medium">
                    {expiredAuthAccounts[0]!.email}
                    {expiredAuthAccounts.length > 1
                      ? ` (+${expiredAuthAccounts.length - 1} more)`
                      : ""}
                  </span>{" "}
                  — new mail sync is paused.{" "}
                  <span className="opacity-85">
                    (Publish your Google OAuth app to &ldquo;In production&rdquo; to stop 7-day expiry.)
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-7 px-2.5 text-xs"
                    disabled={connecting}
                    onClick={() => void handleConnectAccount()}
                  >
                    {connecting ? "Opening Google…" : "Reconnect Gmail"}
                  </Button>
                  {tab !== "accounts" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => {
                        setOnboardingDismissed(true);
                        switchTab("accounts");
                      }}
                    >
                      Accounts
                    </Button>
                  )}
                </div>
              </div>
            )}

          {!stateLoaded && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-xs text-muted-foreground">
              <span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
              <span>Checking mailboxes &amp; system setup…</span>
            </div>
          )}

          {/* FIRST-RUN GUIDED 3-STEP ONBOARDING (no accounts connected yet) */}
          {stateLoaded &&
            !composeOpen &&
            accounts.length === 0 &&
            !onboardingDismissed && (
              <OnboardingWizard
                oauthConfigured={oauthConfigured}
                osNotificationSupported={osNotificationSupported}
                osNotificationLabel={osNotificationLabel}
                osNotificationHelperInstalled={osNotificationHelperInstalled}
                osNotificationButtonsReady={osNotificationButtonsReady}
                osNotificationCanAutoInstall={osNotificationCanAutoInstall}
                osNotificationInstallHint={osNotificationInstallHint}
                osNotificationPermissionIssue={osNotificationPermissionIssue}
                osNotificationPermissionFixSteps={
                  osNotificationPermissionFixSteps
                }
                osNotificationCanOpenSettings={osNotificationCanOpenSettings}
                installingNotifyHelper={installingNotifyHelper}
                checkingNotifyStatus={checkingNotifyStatus}
                onInstallNotificationHelper={handleInstallNotificationHelper}
                onOpenOsNotificationSettings={handleOpenOsNotificationSettings}
                onRecheckAndTestNotifications={handleRecheckAndTestNotifications}
                onLaunchAiAssist={(initialPrompt) =>
                  navigate.toCompose({
                    initialPrompt,
                    focusPrompt: true,
                  })
                }
                onOpenManualSettings={() => {
                  setOnboardingDismissed(true);
                  setTab("accounts");
                }}
              />
            )}

          {/* MAIL FOLDERS: SPLIT LIST + READER (Wide/Medium) OR SINGLE-PANE STACK (Compact) */}
          {stateLoaded &&
            isMailFolder(tab) &&
            (accounts.length > 0 || onboardingDismissed) && (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* COLUMN 2: MESSAGE LIST */}
              {(!isCompact || compactScreen === "list") && (
              <div
                className={cn(
                  "flex flex-col",
                  isCompact
                    ? "min-w-0 flex-1"
                    : "shrink-0 border-r border-border",
                )}
                style={
                  isWide
                    ? { width: listWidth }
                    : isMedium
                      ? { width: "clamp(260px, 38%, 340px)" }
                      : undefined
                }
              >
                {(!isCompact ||
                  (tab === "trash" && messages.length > 0) ||
                  serverSearchQuery) && (
                <div
                  className={cn(
                    "flex h-9 shrink-0 flex-nowrap items-center justify-between gap-1.5 overflow-hidden border-b border-border px-3 text-xs transition-colors",
                    selectedBulkIds.length > 0 && !isCompact
                      ? "bg-primary/10"
                      : "bg-card/30",
                  )}
                >
                  {!isCompact ? (
                    <label className="flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap select-none">
                      <input
                        type="checkbox"
                        disabled={messages.length === 0}
                        checked={
                          messages.length > 0 &&
                          selectedBulkIds.length === messages.length
                        }
                        ref={(el) => {
                          if (el) {
                            el.indeterminate =
                              selectedBulkIds.length > 0 &&
                              selectedBulkIds.length < messages.length;
                          }
                        }}
                        onChange={() => {
                          if (selectedBulkIds.length === messages.length) {
                            setCheckedIds({});
                          } else {
                            const all: Record<string, boolean> = {};
                            for (const m of messages) all[m.id] = true;
                            setCheckedIds(all);
                          }
                        }}
                        className="m-0 block size-3.5 cursor-pointer accent-primary"
                      />
                      <span className="font-medium text-foreground">
                        {selectedBulkIds.length > 0
                          ? String(selectedBulkIds.length)
                          : "Select all"}
                      </span>
                    </label>
                  ) : (
                    <span className="truncate text-xs text-muted-foreground">
                      {serverSearchQuery
                        ? `Server results: "${serverSearchQuery}"`
                        : `${messages.length} items`}
                    </span>
                  )}

                  {!isCompact && selectedBulkIds.length > 0 ? (
                    <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={actionBusy}
                        className="h-6 shrink-0 px-1 text-[11px]"
                        onClick={() => void handleBulkAction("read")}
                      >
                        Read
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={actionBusy}
                        className="h-6 shrink-0 px-1 text-[11px]"
                        onClick={() => void handleBulkAction("unread")}
                      >
                        Unread
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={actionBusy}
                        className="h-6 shrink-0 px-1 text-[11px]"
                        onClick={() => void handleBulkAction("star")}
                      >
                        Star
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={actionBusy}
                        className="h-6 shrink-0 px-1 text-[11px]"
                        onClick={() => setSnoozeDropIds([...selectedBulkIds])}
                      >
                        Snooze
                      </Button>
                      {tab === "archive" || tab === "trash" || tab === "snoozed" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={actionBusy}
                          className="h-6 shrink-0 px-1 text-[11px] text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300"
                          onClick={() => void handleBulkAction("inbox")}
                        >
                          To Inbox
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={actionBusy}
                          className="h-6 shrink-0 px-1 text-[11px]"
                          onClick={() => void handleBulkAction("archive")}
                        >
                          Archive
                        </Button>
                      )}
                      {tab !== "trash" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={actionBusy}
                          className="h-6 shrink-0 px-1 text-[11px] text-destructive hover:text-destructive"
                          onClick={() => void handleBulkAction("trash")}
                        >
                          Delete
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 shrink-0 px-1 text-[11px]"
                        title="Clear selection"
                        aria-label="Clear selection"
                        onClick={() => setCheckedIds({})}
                      >
                        ✕
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      {serverSearchQuery && isCompact && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs text-muted-foreground"
                          onClick={() => {
                            setServerSearchQuery(null);
                            setSearchQuery("");
                          }}
                        >
                          Clear
                        </Button>
                      )}
                      {tab === "trash" && messages.length > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1.5 text-[11px] text-destructive hover:text-destructive"
                          onClick={handleEmptyTrash}
                        >
                          Empty Trash
                        </Button>
                      )}
                      {!isCompact && (
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {messages.length > 0 ? `${messages.length} items` : ""}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                )}

                <div
                  ref={listScrollRef}
                  role="list"
                  className={cn(
                    "min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto transition-opacity duration-150",
                    isCompact && "pb-20",
                    searchingServer && "opacity-65",
                  )}
                >
                  {loadingList ? (
                    <div
                      data-list-loading="true"
                      className="flex flex-col items-center justify-center gap-2.5 py-14 text-xs text-muted-foreground"
                    >
                      <span
                        aria-hidden="true"
                        className="size-5 animate-spin rounded-full border-2 border-muted-foreground/25 border-t-primary"
                      />
                      <span>Loading…</span>
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="p-6 text-center text-sm text-muted-foreground">
                      {accounts.length === 0 ? (
                        <div className="space-y-3">
                          <p>No mailboxes connected yet.</p>
                          <Button size="sm" onClick={() => setTab("accounts")}>
                            Connect Mailbox
                          </Button>
                        </div>
                      ) : serverSearchQuery ? (
                        <p>No server results for &ldquo;{serverSearchQuery}&rdquo;.</p>
                      ) : debouncedSearchQuery ? (
                        <p>
                          No local messages matching &ldquo;{debouncedSearchQuery}&rdquo;. Press
                          Enter to search full server history.
                        </p>
                      ) : onlyUnread && tab === "inbox" ? (
                        <p>No unread messages.</p>
                      ) : (
                        <p>
                          {tab === "important"
                            ? "No starred messages."
                            : tab === "snoozed"
                              ? "No snoozed messages."
                              : tab === "sent"
                                ? "No sent messages yet."
                                : tab === "trash"
                                  ? "Trash is empty."
                                  : tab === "archive"
                                    ? "Archive is empty."
                                    : "Inbox zero."}
                        </p>
                      )}
                    </div>
                  ) : (
                    messages.map((m, idx) => (
                      <MessageCard
                        key={m.id}
                        message={m}
                        index={idx}
                        tab={tab}
                        selected={m.id === selectedId}
                        checked={Boolean(checkedIds[m.id])}
                        isDragging={draggingIdSet.has(m.id)}
                        actionBusy={actionBusy}
                        touchMode={isCompact || isCoarsePointer}
                        onPointerDown={handleCardPointerDown}
                        onOpen={handleCardOpen}
                        onBulkCheck={handleBulkCheck}
                        onToggleStar={handleCardToggleStar}
                        onRestoreToInbox={handleCardRestoreToInbox}
                        onAction={handleCardAction}
                      />
                    ))
                  )}
                </div>
              </div>
              )}

              {/* Drag handle between Message List and Reading Pane (Desktop only) */}
              {isWide && (
              <div
                role="separator"
                aria-orientation="vertical"
                title="Drag to resize message list (double-click to reset)"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  dragStartRef.current = { x: e.clientX, startW: listWidth };
                  setResizing("list");
                }}
                onDoubleClick={() => {
                  setListWidth(395);
                  try {
                    localStorage.removeItem("bb_email_list_w");
                  } catch {
                    // ignore
                  }
                }}
                className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-primary/40"
              />
              )}

              {/* COLUMN 3: FULL-PANE COMPOSE OR FULL HTML & CONVERSATION READER */}
              {(!isCompact ||
                compactScreen === "reader" ||
                compactScreen === "compose") && (
              <div
                className={cn(
                  "flex min-w-0 flex-1 flex-col overflow-hidden",
                  (resizing || draggingIds.length > 0) && "pointer-events-none",
                )}
              >
                {composeOpen ? (
                  composePaneNode
                ) : !selectedId ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
                    <Icon name="Mail" className="size-10 opacity-30" />
                    <p>Select a message to read.</p>
                  </div>
                ) : loadingDetail || !detail ? (
                  <div className="flex flex-1 flex-col overflow-hidden">
                    {isCompact && (
                      <div className="flex h-12 shrink-0 items-center border-b border-border px-2">
                        <button
                          type="button"
                          onClick={handleMobileBackFromReader}
                          aria-label="Back to list"
                          className="flex h-10 w-10 items-center justify-center rounded-md text-foreground hover:bg-muted"
                        >
                          <ArrowLeftGlyph className="size-5" />
                        </button>
                      </div>
                    )}
                    <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                      Loading message…
                    </div>
                  </div>
                ) : (
                  <ReaderPane
                    isCompact={isCompact}
                    onBack={isCompact ? handleMobileBackFromReader : undefined}
                    tab={tab}
                    detail={detail}
                    actionBusy={actionBusy}
                    aiBusy={aiBusy}
                    aiSummary={aiSummary}
                    darkCanvas={darkCanvas}
                    plainOnly={plainOnly}
                    rawLoading={rawLoading}
                    unsubBusy={unsubBusy}
                    snoozeMenuOpen={snoozeMenuOpen}
                    snoozePresets={snoozePresets}
                    scopeMenuFor={scopeMenuFor}
                    matchTypeOptions={matchTypeOptions}
                    expandedThreadIds={expandedThreadIds}
                    replyOpen={replyOpen}
                    replyModeLabel={replyModeLabel}
                    replyTo={replyTo}
                    replyCc={replyCc}
                    replySubject={replySubject}
                    replyText={replyText}
                    replyAttachments={replyAttachments}
                    replyTextareaRef={replyTextareaRef}
                    onOpenInlineComposer={(mode) => openInlineComposer(mode)}
                    onToggleStar={(id, cur) => void handleToggleStar(id, cur)}
                    onToggleUnread={(id, next) =>
                      void handleToggleUnread(id, next)
                    }
                    onToggleSnoozeMenu={() => setSnoozeMenuOpen((v) => !v)}
                    onSnooze={(id, until) => void handleSnooze(id, until)}
                    onRestoreToInbox={(id) => void handleRestoreToInbox(id)}
                    onAction={(id, action, mt) =>
                      void handleAction(id, action, mt)
                    }
                    onSetScopeMenuFor={setScopeMenuFor}
                    onUnsubscribe={(id) => void handleUnsubscribe(id)}
                    onAiAssist={(mode, instr) =>
                      void handleAiAssist(mode, instr)
                    }
                    onDismissAiSummary={() => setAiSummary(null)}
                    onToggleDarkCanvas={toggleDarkCanvas}
                    onTogglePlainOnly={() => setPlainOnly((v) => !v)}
                    onOpenRaw={(id) => void handleOpenRaw(id)}
                    onOpenLightbox={(images, index) =>
                      setLightbox({ images, index })
                    }
                    onPreviewAttachment={setPreviewAttachment}
                    onSetExpandedThreadIds={setExpandedThreadIds}
                    onChangeReplyTo={setReplyTo}
                    onChangeReplyCc={setReplyCc}
                    onChangeReplySubject={setReplySubject}
                    onChangeReplyText={setReplyText}
                    onReplyFileChange={(e) => void handleReplyFileChange(e)}
                    onReplyPaste={(e) => void handleReplyPaste(e)}
                    onRemoveReplyAttachment={(idx) =>
                      setReplyAttachments((p) => p.filter((_, i) => i !== idx))
                    }
                    onCloseReplySaveDraft={() => void closeReplySaveDraft()}
                    onQueueReplySend={handleQueueReplySend}
                  />
                )}
              </div>
              )}
            </div>
          )}

          {stateLoaded && !isMailFolder(tab) && composeOpen && composePaneNode}

          {stateLoaded &&
            !composeOpen &&
            tab === "drafts" &&
            (accounts.length > 0 || onboardingDismissed) && (
            <DraftsView
              drafts={drafts}
              onOpenDraft={openDraftInCompose}
              onDeleteDraft={(id) => void handleDeleteDraft(id)}
            />
          )}

          {stateLoaded &&
            !composeOpen &&
            tab === "rules" &&
            (accounts.length > 0 || onboardingDismissed) && (
            <RulesView
              rules={rules}
              hasGmailAccounts={accounts.some(
                (a) => a.provider === "gmail_oauth",
              )}
              syncingGmailRules={syncingGmailRules}
              onSyncGmailRules={() => void handleSyncGmailRules(false)}
              onDeleteRule={(id) => void handleDeleteRule(id)}
            />
          )}

          {stateLoaded &&
            !composeOpen &&
            tab === "accounts" &&
            (accounts.length > 0 || onboardingDismissed) && (
            <AccountsView
              accounts={accounts}
              oauthConfigured={oauthConfigured}
              keyStorageBackend={keyStorageBackend}
              osNotifications={osNotifications}
              osNotificationSupported={osNotificationSupported}
              osNotificationLabel={osNotificationLabel}
              osNotificationHelperInstalled={osNotificationHelperInstalled}
              osNotificationButtonsReady={osNotificationButtonsReady}
              osNotificationCanAutoInstall={osNotificationCanAutoInstall}
              osNotificationInstallHint={osNotificationInstallHint}
              osNotificationPermissionIssue={osNotificationPermissionIssue}
              osNotificationPermissionFixSteps={osNotificationPermissionFixSteps}
              osNotificationCanOpenSettings={osNotificationCanOpenSettings}
              installingNotifyHelper={installingNotifyHelper}
              checkingNotifyStatus={checkingNotifyStatus}
              aiLanguage={aiLanguage}
              autoUpdate={autoUpdate}
              pluginVersion={pluginVersion}
              checkingUpdate={checkingUpdate}
              connecting={connecting}
              pendingAuthUrl={pendingAuthUrl}
              onDetectMailboxes={handleDetectMailboxes}
              onConnectGmail={handleConnectAccount}
              onCancelOAuth={handleCancelOAuth}
              onOpenExternalUrl={(url) => navigate.openUrl(url)}
              onDisconnect={handleRequestDisconnect}
              onToggleAccountNotify={handleToggleAccountNotify}
              onChangeSyncInterval={handleChangeSyncInterval}
              onSaveSignature={handleSaveSignature}
              onSaveOAuth={handleSaveOAuth}
              onConnectImap={handleConnectImap}
              onToggleOsNotifications={handleToggleOsNotifications}
              onInstallNotificationHelper={handleInstallNotificationHelper}
              onOpenOsNotificationSettings={handleOpenOsNotificationSettings}
              onChangeAiLanguage={handleChangeAiLanguage}
              onToggleAutoUpdate={handleToggleAutoUpdate}
              onCheckUpdateNow={handleCheckUpdateNow}
              onTestToast={handleRecheckAndTestNotifications}
              onRequestAiGmailSetup={(emails, startFresh) =>
                setGmailConfirmModal({ emails, startFresh })
              }
              onLaunchAiAssist={(initialPrompt) =>
                navigate.toCompose({
                  initialPrompt,
                  focusPrompt: true,
                })
              }
              onToast={(text, error) => showToast({ text, error })}
            />
          )}
        </div>
      </div>

      {/* MOBILE / TABLET FOLDERS & MAILBOXES NAVIGATION DRAWER */}
      {!isWide && (
        <ResponsiveDrawerShell
          open={navDrawerOpen}
          onOpenChange={setNavDrawerOpen}
          srLabel="Folders and Mailboxes"
          contentClassName="max-h-[88dvh]"
        >
          <SwipeToDismissSheetContent
            onDismiss={() => setNavDrawerOpen(false)}
            className="flex flex-col"
          >
            <SidebarNav
              {...sidebarNavProps}
              compact
              onOpenActivityLog={() => {
                setNavDrawerOpen(false);
                setActivityLogOpen(true);
              }}
            />
          </SwipeToDismissSheetContent>
        </ResponsiveDrawerShell>
      )}

      {/* MOBILE FLOATING COMPOSE FAB (contained inside plugin root, thumb zone above safe-area) */}
      {showMobileFab && (
        <Button
          type="button"
          onClick={openNewCompose}
          aria-label="Compose new email"
          data-mobile-compose-fab="true"
          className="absolute right-4 bottom-4 z-30 h-12 gap-2 rounded-full px-5 text-sm font-medium shadow-lg"
        >
          <ComposeGlyph className="size-4.5" />
          Compose
        </Button>
      )}

      {/* FULL-WIDTH SLIM BOTTOM ACTIVITY LOG BAR (Desktop bar; Mobile/Tablet full overlay via Drawer) */}
      <ActivityLogBar
        entries={activityLogs}
        syncing={syncing}
        open={activityLogOpen}
        hideBar={!isWide}
        onOpenChange={setActivityLogOpen}
        onClear={handleClearActivityLogs}
      />

      {/* STACKED FLOATING TOASTS (Undo Send + Action / Error Toast — safe-area & container-contained) */}
      {(pendingSend || toast) && (
        <div
          className={cn(
            "pointer-events-none z-50 flex flex-col gap-2",
            isCompact
              ? "absolute inset-x-3 bottom-20 items-stretch"
              : "fixed bottom-10 right-4 max-w-md items-end",
          )}
        >
          {pendingSend && (
            <div
              role="status"
              className="pointer-events-auto flex w-full items-center gap-3 rounded-lg border border-primary/40 bg-card px-3.5 py-2.5 text-xs shadow-lg"
            >
              <span className="min-w-0 flex-1 break-words">
                Sending to <strong>{pendingSend.to}</strong> (
                {pendingSend.secondsLeft}s)…
              </span>
              <Button
                size="sm"
                variant="destructive"
                className={cn(
                  "shrink-0 px-2.5 text-xs",
                  isCompact ? "h-8" : "h-6",
                )}
                onClick={cancelPendingSend}
              >
                Undo Send
              </Button>
            </div>
          )}

          {toast && (
            <div
              role={toast.error ? "alert" : "status"}
              className={cn(
                "pointer-events-auto flex w-full items-center gap-3 rounded-lg border px-3.5 py-2.5 text-xs shadow-lg",
                toast.error
                  ? "border-destructive/40 bg-destructive text-destructive-foreground"
                  : "border-border bg-card text-foreground",
              )}
            >
              <span className="min-w-0 flex-1 break-words">{toast.text}</span>
              {toast.unsubscribeUrl && (
                <button
                  type="button"
                  onClick={() => navigate.openUrl(toast.unsubscribeUrl!)}
                  className="shrink-0 font-medium underline"
                >
                  Unsubscribe ↗
                </button>
              )}
              {toast.undoId && (
                <Button
                  size="sm"
                  variant="secondary"
                  className={cn(
                    "shrink-0 px-2.5 text-xs",
                    isCompact ? "h-8" : "h-6",
                  )}
                  onClick={() => void handleUndo(toast.undoId!)}
                >
                  Undo
                </Button>
              )}
              <button
                type="button"
                onClick={() => setToast(null)}
                className={cn(
                  "shrink-0 opacity-60 hover:opacity-100",
                  isCompact && "flex h-8 w-8 items-center justify-center",
                )}
                aria-label="Close"
              >
                ✕
              </button>
            </div>
          )}
        </div>
      )}

      {/* FLOATING POINTER DRAG GHOST (positioned purely via ref — zero stale jump) */}
      {dragGhost && (
        <div
          ref={dragGhostElRef}
          data-drag-ghost="true"
          className={cn(
            "pointer-events-none fixed left-0 top-0 z-[120] flex max-w-[280px] select-none items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-xl backdrop-blur-md",
            dropTargetTab === "trash"
              ? "border-destructive/70 bg-card/95 text-destructive"
              : dropTargetTab === "important"
                ? "border-amber-400/70 bg-card/95 text-amber-700 dark:text-amber-300"
                : dropTargetTab
                  ? "border-primary/80 bg-card/95 text-foreground"
                  : "border-border bg-card/95 text-foreground",
          )}
        >
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary/20 px-1 text-[10px] font-semibold text-primary tabular-nums">
            {dragGhost.count}
          </span>
          <span className="truncate">
            {dropTargetTab
              ? `Drop to ${
                  dropTargetTab === "important"
                    ? "Starred"
                    : dropTargetTab.charAt(0).toUpperCase() +
                      dropTargetTab.slice(1)
                }`
              : dragGhost.label}
          </span>
        </div>
      )}

      {/* ACCESSIBLE RADIX DIALOGS */}
      <GmailConfirmDialog
        config={gmailConfirmModal}
        onClose={() => setGmailConfirmModal(null)}
        onConfirm={(cfg) => {
          setGmailConfirmModal(null);
          navigate.toCompose({
            initialPrompt: buildGmailAgentSetupPrompt(
              cfg.emails,
              cfg.startFresh,
            ),
            focusPrompt: true,
          });
        }}
      />

      <SnoozeDropDialog
        ids={snoozeDropIds}
        presets={snoozePresets}
        onClose={() => setSnoozeDropIds(null)}
        onConfirm={(untilMs) => void handleConfirmSnoozeDrop(untilMs)}
      />

      <RawSourceDialog
        modal={rawModal}
        wrap={rawWrap}
        copied={rawCopied}
        onToggleWrap={() => setRawWrap((v) => !v)}
        onCopy={() => void handleCopyRaw()}
        onDownload={handleDownloadRaw}
        onClose={() => setRawModal(null)}
      />

      <AttachmentPreviewDialog
        target={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />

      <ConfirmActionDialog
        state={confirmDialog}
        onClose={() => setConfirmDialog(null)}
      />

      {lightbox && (
        <ImageLightbox
          images={lightbox.images}
          initialIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
};

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "email",
    title: "Email",
    icon: "Mail",
    path: "email",
    component: EmailPage,
    experimental_useBadge: useEmailBadge,
  });
});
