import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { ActivityLogBuffer, EMAIL_LOG } from "./src/activity-log.js";
import { EmailAiHelper } from "./src/ai-helper.js";
import { PluginAutoUpdater } from "./src/auto-update.js";
import {
  DEFAULT_AI_LANGUAGE,
  getAiLanguageOption,
  normalizeAiLanguage,
} from "./src/ai-languages.js";
import { registerEmailCli } from "./src/cli.js";
import { createTokenCrypto, type TokenCrypto } from "./src/crypto.js";
import {
  countFoldersAll,
  countRules,
  countThreadMessagesForKeys,
  countUnreadInbox,
  deleteAccount,
  deleteDraft,
  emptyFolderCounts,
  expandThreadMessagesForAction,
  getAccount,
  getMessage,
  getMessagesByIds,
  initPragmas,
  listAccounts,
  listDrafts,
  listDueSnoozed,
  listInboxMessages,
  listRules,
  listThreadMessagesLocal,
  MIGRATIONS,
  searchLocalMessagesAllFolders,
  upsertDraft,
  upsertMessage,
  type AttachmentMeta,
  type MessageRow,
} from "./src/db.js";
import {
  SAFE_INLINE_IMAGE_MIMES,
  batchDeleteMessages,
  batchModifyMessages,
  cancelActiveOAuth,
  downloadAttachment,
  fetchGmailRawMessage,
  fetchGmailThread,
  isTokenRevokedError,
  resolveOAuthForAccount,
  searchGmailServer,
  sendGmailMessage,
  startOAuthFlow,
  syncAccount,
  type OAuthClientConfig,
} from "./src/gmail.js";
import {
  deleteImapMessages,
  downloadImapAttachment,
  fetchImapRawMessage,
  markImapRead,
  markImapUnread,
  moveImapMessages,
  sendSmtpEmail,
  setImapStarred,
  syncImapAccount,
  testAndSaveImapAccount,
} from "./src/imap-smtp.js";
import {
  AUTH_ACCOUNTS_SENTINEL,
  diagnosePlatformNotifications,
  disposeNotifications,
  ensureNotificationSetup,
  focusBbWindow,
  getPlatformNotificationInfo,
  installNotificationHelper,
  openOsNotificationSettings,
  sendAuthExpiredNotification,
  sendEmailNotification,
  sendSummaryNotification,
  ToastTokenStore,
  type ToastActionKind,
} from "./src/notifications.js";
import { detectMailboxProviders } from "./src/provider-detect.js";
import {
  EMAIL_CHANGED,
  EMAIL_OPEN,
  rpcContract,
  type AccountDto,
  type ActionResult,
  type ActivityLogDto,
  type DraftDto,
  type MessageDetail,
  type MessageSummary,
  type RuleDto,
  type ThreadItem,
} from "./src/rpc-contract.js";
import {
  buildRuleProposal,
  executeMessageAction,
  removeRuleEverywhere,
  syncGmailFiltersForAccount,
  tryOneClickUnsubscribe,
  undoLastAction,
} from "./src/rules.js";

export {
  EMAIL_CHANGED,
  EMAIL_LOG,
  EMAIL_OPEN,
  rpcContract,
  type AccountDto,
  type ActionResult,
  type ActivityLogDto,
  type DraftDto,
  type MessageDetail,
  type MessageSummary,
  type RuleDto,
  type ThreadItem,
};

const safeJsonParse = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const plugin = async (bb: BbPluginApi) => {
  bb.log.info("Email plugin loaded");

  const activityLog = new ActivityLogBuffer(500, (entry) => {
    bb.realtime.publish(EMAIL_LOG, entry);
  });
  const autoUpdater = new PluginAutoUpdater();
  const autoUpdateLogger = {
    logInfo: (msg: string) => bb.log.info(msg),
    logWarn: (msg: string) => bb.log.warn(msg),
    activity: (level: "info" | "warn" | "error", msg: string) =>
      activityLog.push(level, "system", msg),
  };
  activityLog.push(
    "info",
    "system",
    `Email plugin initialized (v${autoUpdater.currentVersion})`,
  );
  void autoUpdater
    .recordBootAndLogIfUpdated(bb.storage.kv, autoUpdateLogger)
    .catch(() => {});
  void diagnosePlatformNotifications(true)
    .then((diag) => {
      if (!diag.supported) return;
      if (!diag.helperInstalled) {
        const warnMsg = `Interactive notification buttons require a one-time helper install (${diag.installHint ?? "see Accounts → OS System Notifications"}).`;
        bb.log.warn(warnMsg);
        activityLog.push("warn", "notify", warnMsg);
      } else if (diag.permissionIssue) {
        bb.log.warn(`${diag.permissionIssue} ${diag.permissionFixSteps ?? ""}`);
        activityLog.push("warn", "notify", diag.permissionIssue);
      }
    })
    .catch(() => {});

  const settings = bb.settings.define({
    googleClientId: {
      type: "string",
      label: "Google OAuth Client ID",
      default: "",
    },
    googleClientSecret: {
      type: "string",
      label: "Google OAuth Client Secret",
      secret: true,
    },
    windowsNotifications: {
      type: "boolean",
      label: "OS notifications with action buttons (Windows / macOS / Ubuntu)",
      default: true,
    },
    aiLanguage: {
      type: "string",
      label: "Preferred language for AI summaries",
      default: DEFAULT_AI_LANGUAGE,
    },
    autoUpdate: {
      type: "boolean",
      label: "Automatically update BB Mail silently in the background",
      default: true,
    },
  });

  const db = bb.storage.database();
  initPragmas(db);
  bb.storage.migrate(db, MIGRATIONS);

  const crypto: TokenCrypto = await createTokenCrypto(bb.storage.kv, (warn) => {
    bb.log.warn(warn);
    activityLog.push("warn", "system", warn);
  });
  const pluginStateDir = join(
    bb.server.experimental_dataDir,
    "plugins",
    bb.pluginId,
  );
  const toastTokens = await ToastTokenStore.create(bb.storage.kv, crypto, db);
  const aiHelper = new EmailAiHelper(bb);
  let syncing = false;
  let queuedSync: { targetAccountId?: string; notifyNew: boolean } | null = null;
  let wakingSnoozed = false;
  let notifyReady = false;
  let notifySetupInFlight: Promise<boolean> | null = null;
  let pendingOpen: { messageId: string; at: number } | null = null;
  const folderSyncCooldown = new Map<string, number>();
  const threadFetchCooldown = new Map<string, number>();

  const sniffInlinePreviewMime = (
    buf: Buffer,
    filename: string,
    storedMime?: string,
  ): { contentType: string; isPdf: boolean } | null => {
    const raster = sniffRasterImageMime(buf);
    if (raster && SAFE_INLINE_IMAGE_MIMES.has(raster)) {
      return { contentType: raster, isPdf: false };
    }
    // PDF magic header (%PDF- within first 1024 bytes per PDF spec)
    const headAscii = buf.subarray(0, Math.min(buf.length, 1024)).toString("latin1");
    if (headAscii.includes("%PDF-")) {
      return { contentType: "application/pdf", isPdf: true };
    }
    // Safe media by magic bytes
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WAVE"
    ) {
      return { contentType: "audio/wav", isPdf: false };
    }
    if (buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS") {
      return { contentType: "audio/ogg", isPdf: false };
    }
    if (
      buf.length >= 3 &&
      (buf.subarray(0, 3).toString("ascii") === "ID3" ||
        (buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0)) &&
      /\.mp3$/i.test(filename)
    ) {
      return { contentType: "audio/mpeg", isPdf: false };
    }
    if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
      if (/\.(m4a|mp4a|aac)$/i.test(filename) || storedMime?.startsWith("audio/")) {
        return { contentType: "audio/mp4", isPdf: false };
      }
      return { contentType: "video/mp4", isPdf: false };
    }
    if (
      buf.length >= 4 &&
      buf[0] === 0x1a &&
      buf[1] === 0x45 &&
      buf[2] === 0xdf &&
      buf[3] === 0xa3
    ) {
      return {
        contentType: storedMime?.startsWith("audio/") ? "audio/webm" : "video/webm",
        isPdf: false,
      };
    }
    // Plain text / code / JSON / CSV / Markdown / XML / ICS / EML (always served as text/plain, never text/html)
    const lowerMime = (storedMime ?? "").toLowerCase();
    const isTextLike =
      /\.(txt|md|markdown|json|csv|tsv|log|xml|ya?ml|toml|ini|conf|cfg|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|h|hpp|cs|rb|php|sh|bash|zsh|ps1|sql|css|html?|svg|ics|vcf|eml|diff|patch)$/i.test(
        filename,
      ) ||
      lowerMime.startsWith("text/") ||
      lowerMime === "application/json" ||
      lowerMime === "application/xml";
    if (isTextLike) {
      const sample = buf.subarray(0, Math.min(buf.length, 4096));
      let hasNul = false;
      for (let i = 0; i < sample.length; i += 1) {
        if (sample[i] === 0) {
          hasNul = true;
          break;
        }
      }
      if (!hasNul) {
        return { contentType: "text/plain; charset=utf-8", isPdf: false };
      }
    }
    return null;
  };

  const sniffRasterImageMime = (buf: Buffer): string | null => {
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return "image/png";
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return "image/jpeg";
    }
    if (buf.length >= 6 && buf.subarray(0, 6).toString("ascii").startsWith("GIF8")) {
      return "image/gif";
    }
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
      return "image/webp";
    }
    if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
      return "image/bmp";
    }
    if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
      return "image/x-icon";
    }
    if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
      const brand = buf.subarray(8, 12).toString("ascii");
      if (brand === "avif" || brand === "avis") return "image/avif";
    }
    return null;
  };

  const ensureNotifyOnce = async (): Promise<boolean> => {
    if (notifyReady) return true;
    if (notifySetupInFlight) return notifySetupInFlight;
    notifySetupInFlight = ensureNotificationSetup(
      pluginStateDir,
      bb.server.loopbackBaseUrl,
    )
      .then((ok) => {
        notifyReady = ok;
        return ok;
      })
      .catch((e) => {
        bb.log.warn(`OS notification setup deferred: ${String(e)}`);
        return false;
      })
      .finally(() => {
        notifySetupInFlight = null;
      });
    return notifySetupInFlight;
  };

  void ensureNotifyOnce();

  const getOAuthConfigOrNull = async (): Promise<OAuthClientConfig | null> => {
    const s = await settings.get();
    const clientId = (s.googleClientId ?? "").trim();
    const clientSecret = (s.googleClientSecret ?? "").trim();
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret };
  };

  const getOAuthConfig = async (): Promise<OAuthClientConfig> => {
    const cfg = await getOAuthConfigOrNull();
    if (!cfg) {
      throw new Error(
        "Configure Google OAuth Client ID and Client Secret in the Accounts tab first.",
      );
    }
    return cfg;
  };

  const buildAccountMap = () => {
    const map = new Map<
      string,
      { email: string; color: string; provider: "gmail_oauth" | "imap_smtp" }
    >();
    for (const a of listAccounts(db)) {
      map.set(a.id, {
        email: a.email,
        color: a.color,
        provider: a.provider === "imap_smtp" ? "imap_smtp" : "gmail_oauth",
      });
    }
    return map;
  };

  const toSummary = (
    m: MessageRow,
    accMap: Map<
      string,
      { email: string; color: string; provider: "gmail_oauth" | "imap_smtp" }
    >,
    threadCounts?: Record<string, number>,
  ): MessageSummary => {
    const acc = accMap.get(m.account_id) ?? {
      email: "",
      color: "#6b7280",
      provider: "gmail_oauth" as const,
    };
    return {
      id: m.id,
      accountId: m.account_id,
      accountEmail: acc.email,
      accountColor: acc.color,
      accountProvider: acc.provider,
      gmailId: m.gmail_id,
      threadId: m.thread_id,
      fromName: m.from_name,
      fromEmail: m.from_email,
      replyTo: m.reply_to ?? "",
      toAddr: m.to_addr,
      ccAddr: m.cc_addr ?? "",
      subject: m.subject,
      snippet: m.snippet,
      dateMs: m.date_ms,
      isUnread: m.is_unread === 1,
      isStarred: m.is_starred === 1,
      inSent: m.in_sent === 1,
      inTrash: m.in_trash === 1,
      snoozedUntil: m.snoozed_until ?? null,
      threadCount: threadCounts?.[`${m.account_id}:${m.thread_id}`] ?? 1,
      hasAttachments: m.has_attachments === 1,
      hasListId: Boolean(m.list_id),
      hasUnsubscribe: Boolean(m.list_unsubscribe),
    };
  };

  const publishChanged = (
    kind: "sync" | "sync_status" | "action" | "read" = "sync",
  ) => {
    bb.realtime.publish(EMAIL_CHANGED, {
      kind,
      unreadTotal: countUnreadInbox(db),
      updatedAt: Date.now(),
    });
  };

  const notifiedAuthErrorAccounts = new Set<string>();

  const handleDirectNotificationAction = async (
    action: ToastActionKind,
    messageId: string,
  ): Promise<void> => {
    if (messageId === AUTH_ACCOUNTS_SENTINEL) {
      pendingOpen = { messageId: AUTH_ACCOUNTS_SENTINEL, at: Date.now() };
      activityLog.push("info", "notify", "Reconnect notification clicked: open Accounts");
      bb.realtime.publish(EMAIL_OPEN, { messageId: AUTH_ACCOUNTS_SENTINEL });
      void focusBbWindow();
      return;
    }
    if (messageId === "test:demo") {
      const label =
        action === "view"
          ? "Open"
          : action === "trash"
            ? "Delete"
            : action === "unimportant"
              ? "Ignore"
              : "Spam";
      activityLog.push(
        "info",
        "notify",
        `Test notification button works: ${label} (demo only — real emails untouched)`,
      );
      if (action === "view") {
        void focusBbWindow();
      }
      return;
    }
    if (action === "view") {
      pendingOpen = { messageId, at: Date.now() };
      activityLog.push("info", "notify", `Notification clicked: open message`);
      bb.realtime.publish(EMAIL_OPEN, { messageId });
      void focusBbWindow();
      return;
    }
    const oauth = await getOAuthConfigOrNull();
    const res = await executeMessageAction(db, crypto, oauth, messageId, action);
    activityLog.push("info", "notify", `Notification action (${action}): ${res.summary}`);
    publishChanged("action");
  };

  const sendDemoToast = async (): Promise<{ sent: boolean; detail: string }> => {
    const info = getPlatformNotificationInfo();
    if (!info.supported) {
      return { sent: false, detail: info.label };
    }
    const ok = await ensureNotifyOnce();
    if (!ok) {
      return { sent: false, detail: "Failed to configure OS notifications." };
    }
    const sample: MessageRow = {
      id: "test:demo",
      account_id: "demo",
      gmail_id: "demo",
      thread_id: "demo",
      from_name: "Email Panel (Test)",
      from_email: "test@example.com",
      to_addr: "me@example.com",
      cc_addr: "",
      reply_to: "",
      subject: "Test interactive OS notification",
      snippet:
        "Click the notification to open in BB. Action buttons work directly in the background.",
      date_ms: Date.now(),
      is_unread: 1,
      in_inbox: 1,
      in_sent: 0,
      in_trash: 0,
      in_spam: 0,
      is_starred: 0,
      snoozed_until: null,
      labels_json: '["INBOX","UNREAD"]',
      list_id: null,
      list_unsubscribe: null,
      list_unsubscribe_post: null,
      has_attachments: 0,
      body_html: null,
      body_text: null,
      attachments_json: "[]",
      rfc_message_id: null,
      references_header: null,
      imap_uid: null,
      imap_mailbox: null,
      synced_at: Date.now(),
    };
    await sendEmailNotification(
      sample,
      "demo@example.com",
      toastTokens,
      bb.server.loopbackBaseUrl,
      handleDirectNotificationAction,
    );
    activityLog.push("info", "notify", `Sent demo OS notification (${info.label})`);
    return {
      sent: true,
      detail: `Test notification sent (${info.label}).`,
    };
  };

  const runSyncAll = async (
    targetAccountId?: string,
    notifyNew = false,
    scheduled = false,
  ): Promise<{
    synced: number;
    newlyArrived: number;
    errors: Array<{ accountId: string; email: string; error: string }>;
  }> => {
    if (syncing) {
      if (!scheduled) {
        queuedSync = { targetAccountId, notifyNew };
        activityLog.push(
          "info",
          "sync",
          "Sync already running — queued follow-up sync pass",
        );
      }
      return { synced: 0, newlyArrived: 0, errors: [] };
    }

    syncing = true;
    publishChanged("sync_status");
    let totalSynced = 0;
    const arrivedBatch: Array<{ msg: MessageRow; accountEmail: string }> = [];
    const errors: Array<{ accountId: string; email: string; error: string }> = [];

    try {
      const globalOauth = await getOAuthConfigOrNull();
      const accounts = targetAccountId
        ? listAccounts(db).filter((a) => a.id === targetAccountId)
        : listAccounts(db);

      const nowMs = Date.now();
      const dueAccounts = accounts.filter((acc) => {
        if (!scheduled) return true;
        const intervalMin = acc.sync_interval_min ?? 1;
        if (intervalMin <= 0) return false;
        if (
          acc.last_sync_at &&
          nowMs - acc.last_sync_at < intervalMin * 60_000 - 15_000
        ) {
          return false;
        }
        return true;
      });

      if (dueAccounts.length > 0) {
        activityLog.push(
          "info",
          "sync",
          `${scheduled ? "Scheduled" : "Manual"} sync started (${dueAccounts.length} mailbox${dueAccounts.length === 1 ? "" : "es"}${!scheduled ? ", reconcile=top25" : ""})`,
        );
      }

      const results = await Promise.allSettled(
        dueAccounts.map(async (acc) => {
          const startedAt = Date.now();
          try {
            if (acc.provider === "imap_smtp") {
              activityLog.push(
                "info",
                "sync",
                `IMAP connecting -> ${acc.imap_host}:${acc.imap_port} (${acc.imap_secure !== 0 ? "TLS" : "STARTTLS"}, lastUID=${acc.imap_last_uid ?? 0})`,
                acc.email,
              );
              const res = await syncImapAccount(db, crypto, acc);
              const dur = Date.now() - startedAt;
              const counts = countFoldersAll(db).byAccount[acc.id] ?? emptyFolderCounts();
              activityLog.push(
                "info",
                "sync",
                `IMAP sync OK (${dur}ms) — ${res.totalSynced} updated, ${res.newlyArrived.length} new | Inbox: ${counts.inbox} (${counts.unread} unread)`,
                acc.email,
              );
              return { acc, res };
            }
            const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
            if (!effOauth) {
              const msg = "Google OAuth credentials not configured";
              activityLog.push("error", "sync", msg, acc.email);
              errors.push({ accountId: acc.id, email: acc.email, error: msg });
              return null;
            }
            const res = await syncAccount(
              db,
              crypto,
              effOauth,
              acc,
              !scheduled,
            );
            const dur = Date.now() - startedAt;
            const counts = countFoldersAll(db).byAccount[acc.id] ?? emptyFolderCounts();
            const refreshed = getAccount(db, acc.id);
            activityLog.push(
              "info",
              "sync",
              `Gmail sync OK (${dur}ms) — ${res.totalSynced} updated, ${res.newlyArrived.length} new | Inbox: ${counts.inbox} (${counts.unread} unread), historyId=${refreshed?.history_id ?? "init"}`,
              acc.email,
            );
            return { acc, res };
          } catch (e) {
            const dur = Date.now() - startedAt;
            const errStr = e instanceof Error ? e.message : String(e);
            bb.log.error(`Sync error (${acc.id}): ${errStr}`);
            activityLog.push(
              "error",
              "sync",
              `Sync FAILED (${dur}ms) — ${errStr}`,
              acc.email,
            );
            errors.push({
              accountId: acc.id,
              email: acc.email,
              error: errStr.slice(0, 220),
            });
            return null;
          }
        }),
      );

      for (const r of results) {
        if (r.status !== "fulfilled" || !r.value) continue;
        const { acc, res } = r.value;
        notifiedAuthErrorAccounts.delete(acc.id);
        totalSynced += res.totalSynced;
        if (acc.notify_enabled !== 0) {
          for (const m of res.newlyArrived) {
            arrivedBatch.push({ msg: m, accountEmail: acc.email });
          }
        }
      }

      const newlyExpiredAuthEmails: string[] = [];
      for (const err of errors) {
        if (
          isTokenRevokedError(err.error) &&
          !notifiedAuthErrorAccounts.has(err.accountId)
        ) {
          notifiedAuthErrorAccounts.add(err.accountId);
          newlyExpiredAuthEmails.push(err.email);
        }
      }
      if (newlyExpiredAuthEmails.length > 0) {
        const s = await settings.get();
        if (s.windowsNotifications && (await ensureNotifyOnce())) {
          activityLog.push(
            "warn",
            "auth",
            `Sending reconnect OS alert for ${newlyExpiredAuthEmails.join(", ")}`,
          );
          await sendAuthExpiredNotification(
            newlyExpiredAuthEmails,
            toastTokens,
            bb.server.loopbackBaseUrl,
            handleDirectNotificationAction,
          ).catch((e) =>
            bb.log.warn(`OS auth-expired notification error: ${String(e)}`),
          );
        }
      }

      if (notifyNew && arrivedBatch.length > 0) {
        const s = await settings.get();
        if (s.windowsNotifications && (await ensureNotifyOnce())) {
          activityLog.push(
            "info",
            "notify",
            `Sending OS notifications for ${arrivedBatch.length} new message(s)`,
          );
          const baseUrl = bb.server.loopbackBaseUrl;
          if (arrivedBatch.length <= 3) {
            for (const item of arrivedBatch) {
              await sendEmailNotification(
                item.msg,
                item.accountEmail,
                toastTokens,
                baseUrl,
                handleDirectNotificationAction,
              ).catch((e) =>
                bb.log.warn(`OS notification error: ${String(e)}`),
              );
            }
          } else {
            const first = arrivedBatch[0]!;
            await sendSummaryNotification(
              arrivedBatch.length,
              first.msg.subject,
              first.msg.id,
              toastTokens,
              baseUrl,
              handleDirectNotificationAction,
            ).catch((e) =>
              bb.log.warn(`OS summary notification error: ${String(e)}`),
            );
          }
        }
      }

      return { synced: totalSynced, newlyArrived: arrivedBatch.length, errors };
    } finally {
      syncing = false;
      publishChanged(
        totalSynced > 0 || errors.length > 0 ? "sync" : "sync_status",
      );
      if (queuedSync) {
        const next = queuedSync;
        queuedSync = null;
        void runSyncAll(next.targetAccountId, next.notifyNew, false).catch(() => {});
      }
    }
  };

  const wakeDueSnoozed = async (): Promise<void> => {
    if (wakingSnoozed) return;
    wakingSnoozed = true;
    try {
      const due = listDueSnoozed(db, Date.now());
      if (due.length === 0) return;
      const globalOauth = await getOAuthConfigOrNull();
      const s = await settings.get();
      const canNotify = Boolean(
        s.windowsNotifications && (await ensureNotifyOnce()),
      );

      const wakeStmt = db.prepare(
        "UPDATE messages SET in_inbox = 1, is_unread = 1, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
      );

      let wokeCount = 0;
      for (const msg of due) {
        const acc = getAccount(db, msg.account_id);
        if (!acc) continue;
        let nextBox: string | null = null;
        let hasMappedUid = 0;
        let nextUid: number | null = null;
        try {
          if (acc.provider === "gmail_oauth") {
            const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
            if (!effOauth) continue;
            await batchModifyMessages(
              db,
              crypto,
              effOauth,
              acc,
              [msg.gmail_id],
              ["INBOX", "UNREAD"],
              [],
            );
          } else {
            const uid = msg.imap_uid ?? Number(msg.gmail_id);
            if (Number.isFinite(uid) && uid > 0 && msg.imap_mailbox && msg.imap_mailbox !== "INBOX") {
              const moved = await moveImapMessages(crypto, acc, [uid], "inbox", msg.imap_mailbox);
              if (moved) {
                nextBox = moved.mailbox;
                hasMappedUid = 1;
                nextUid = moved.uidMap?.get(uid) ?? null;
                if (nextUid) {
                  await markImapUnread(crypto, acc, [nextUid], "INBOX").catch(() => {});
                }
              }
            }
          }
        } catch (e) {
          // Keep snoozed_until intact so the reminder retries on the next tick once back online
          bb.log.warn(`Snooze wake deferred (${acc.id}): ${String(e)}`);
          activityLog.push("warn", "action", `Snooze wake deferred (will retry): ${String(e)}`, acc.email);
          continue;
        }
        wakeStmt.run(nextBox, hasMappedUid, nextUid, msg.id);
        wokeCount += 1;
        activityLog.push("info", "action", `Snooze reminder woke -> Inbox: "${msg.subject}"`, acc.email);

        if (canNotify && acc.notify_enabled !== 0) {
          await sendEmailNotification(
            { ...msg, subject: `Reminder: ${msg.subject}` },
            acc.email,
            toastTokens,
            bb.server.loopbackBaseUrl,
            handleDirectNotificationAction,
          ).catch(() => {});
        }
      }
      if (wokeCount > 0) publishChanged("sync");
    } finally {
      wakingSnoozed = false;
    }
  };

  // HTTP route for Windows / macOS notification clicks
  bb.http.route(
    "GET",
    "/toast-action",
    async (c) => {
      const token = c.req.query("token") ?? "";
      const payload = toastTokens.verify(token);
      if (!payload) {
        bb.log.warn("Toast action rejected: invalid or expired token");
        return c.text("Invalid or expired action token", 403);
      }

      try {
        bb.log.info(`Toast action received: ${payload.action}`);
        await handleDirectNotificationAction(payload.action, payload.messageId);
        return c.text("OK");
      } catch (e) {
        bb.log.error(`Toast action failed: ${String(e)}`);
        activityLog.push("error", "notify", `Notification action failed: ${String(e)}`);
        return c.text("Action failed", 500);
      }
    },
    { auth: "none" },
  );

  // HTTP route for downloading attachments and serving inline raster cid: images safely
  bb.http.route(
    "GET",
    "/attachment",
    async (c) => {
      const messageId = c.req.query("messageId") ?? "";
      const attachmentId = c.req.query("attachmentId") ?? "";
      const inline = c.req.query("inline") === "1";
      const reqFilename = (c.req.query("filename") ?? "attachment.bin").replace(
        /["\r\n]/g,
        "_",
      );

      const msg = getMessage(db, messageId);
      if (!msg) return c.text("Message not found", 404);
      const acc = getAccount(db, msg.account_id);
      if (!acc) return c.text("Account not found", 404);

      const storedAtts = safeJsonParse<AttachmentMeta[]>(msg.attachments_json, []);
      const matchedAtt = storedAtts.find(
        (a) =>
          (attachmentId && a.attachmentId === attachmentId) ||
          a.filename === reqFilename,
      );
      const filename = (matchedAtt?.filename || reqFilename).replace(
        /["\r\n]/g,
        "_",
      );

      try {
        let bytes: Buffer;
        if (acc.provider === "imap_smtp") {
          const uid = msg.imap_uid ?? Number(msg.gmail_id);
          bytes = await downloadImapAttachment(
            crypto,
            acc,
            uid,
            filename,
            msg.imap_mailbox,
          );
        } else {
          const effOauth = resolveOAuthForAccount(
            acc,
            await getOAuthConfigOrNull(),
            crypto,
          );
          if (!effOauth) return c.text("OAuth credentials not configured", 500);
          bytes = await downloadAttachment(
            db,
            crypto,
            effOauth,
            acc,
            msg.gmail_id,
            matchedAtt?.attachmentId || attachmentId,
          );
        }
        // Determine inline Content-Type from actual magic bytes (never trust query-string MIME).
        // Supports raster images, PDFs (%PDF-), safe audio/video, and plain text (always text/plain).
        const inlineMatch = inline
          ? sniffInlinePreviewMime(bytes, filename, matchedAtt?.mimeType)
          : null;
        const allowInline = Boolean(inlineMatch);
        const safeContentType = inlineMatch
          ? inlineMatch.contentType
          : "application/octet-stream";
        const csp = inlineMatch?.isPdf
          ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
          : "default-src 'none'; script-src 'none'; style-src 'none'; sandbox";

        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            "Content-Type": safeContentType,
            "Content-Disposition": allowInline
              ? `inline; filename*=UTF-8''${encodeURIComponent(filename)}`
              : `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": csp,
            "Cache-Control": allowInline ? "private, max-age=3600" : "no-store",
          },
        });
      } catch (e) {
        bb.log.warn(`Attachment download failed (${acc.id}): ${String(e)}`);
        return c.text("Attachment download failed", 500);
      }
    },
    { auth: "local" },
  );

  // Serve pdfjs-dist runtime & worker directly from node_modules so the frontend app.js
  // bundle stays tiny (~415KB) while PDFs render on native DOM canvas (never trapping Esc/zoom).
  const PDFJS_ALLOWED_FILES = new Set(["pdf.min.mjs", "pdf.worker.min.mjs"]);
  const resolvePdfJsAsset = (filename: string): string | null => {
    if (!PDFJS_ALLOWED_FILES.has(filename)) return null;
    try {
      const req = createRequire(import.meta.url);
      const resolved = req.resolve(`pdfjs-dist/build/${filename}`);
      if (existsSync(resolved)) return resolved;
    } catch {
      // fall through to relative lookup
    }
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 4; depth += 1) {
      const candidate = join(dir, "node_modules", "pdfjs-dist", "build", filename);
      if (existsSync(candidate)) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  };

  const servePdfJsAsset = (filename: "pdf.min.mjs" | "pdf.worker.min.mjs") => {
    const filePath = resolvePdfJsAsset(filename);
    if (!filePath) {
      bb.log.warn(`pdfjs asset not found: ${filename}`);
      return new Response("Not found", { status: 404 });
    }
    try {
      const bytes = readFileSync(filePath);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=86400",
        },
      });
    } catch {
      return new Response("Failed to read pdfjs asset", { status: 500 });
    }
  };

  bb.http.route(
    "GET",
    "/pdfjs-lib",
    async () => servePdfJsAsset("pdf.min.mjs"),
    { auth: "local" },
  );

  bb.http.route(
    "GET",
    "/pdfjs-worker",
    async () => servePdfJsAsset("pdf.worker.min.mjs"),
    { auth: "local" },
  );

  bb.rpc.register(rpcContract, {
    async state_get() {
      const s = await settings.get();
      const { totals, byAccount } = countFoldersAll(db);
      const notifyInfo = await diagnosePlatformNotifications();
      const accounts = listAccounts(db).map((a) => {
        const c = byAccount[a.id] ?? emptyFolderCounts();
        return {
          id: a.id,
          email: a.email,
          color: a.color,
          displayName: a.display_name,
          provider: (a.provider === "imap_smtp" ? "imap_smtp" : "gmail_oauth") as
            | "gmail_oauth"
            | "imap_smtp",
          canSend:
            a.provider === "gmail_oauth" || Boolean(a.smtp_host && a.smtp_port),
          notifyEnabled: a.notify_enabled !== 0,
          syncIntervalMin: a.sync_interval_min ?? 1,
          signature: a.signature ?? "",
          lastSyncAt: a.last_sync_at,
          lastError: a.last_error,
          inboxCount: c.inbox,
          unreadCount: c.unread,
          starredCount: c.starred,
          starredUnreadCount: c.starredUnread,
          snoozedCount: c.snoozed,
          snoozedUnreadCount: c.snoozedUnread,
          sentCount: c.sent,
          draftsCount: c.drafts,
          archiveCount: c.archive,
          archiveUnreadCount: c.archiveUnread,
          trashCount: c.trash,
          trashUnreadCount: c.trashUnread,
        };
      });
      return {
        oauthConfigured: Boolean(await getOAuthConfigOrNull()),
        keyStorageBackend: crypto.storageBackend,
        osNotifications: Boolean(s.windowsNotifications),
        osNotificationSupported: notifyInfo.supported,
        osNotificationLabel: notifyInfo.label,
        osNotificationHelperInstalled: notifyInfo.helperInstalled,
        osNotificationButtonsReady: notifyInfo.buttonsReady,
        osNotificationCanAutoInstall: notifyInfo.canAutoInstall,
        osNotificationInstallHint: notifyInfo.installHint,
        osNotificationPermissionIssue: notifyInfo.permissionIssue,
        osNotificationPermissionFixSteps: notifyInfo.permissionFixSteps,
        osNotificationCanOpenSettings: notifyInfo.canOpenOsSettings,
        aiLanguage: normalizeAiLanguage(s.aiLanguage),
        autoUpdate: s.autoUpdate !== false,
        pluginVersion: autoUpdater.currentVersion,
        syncing,
        inboxTotal: totals.inbox,
        unreadTotal: totals.unread,
        starredTotal: totals.starred,
        starredUnreadTotal: totals.starredUnread,
        snoozedTotal: totals.snoozed,
        snoozedUnreadTotal: totals.snoozedUnread,
        sentTotal: totals.sent,
        draftsTotal: totals.drafts,
        archiveTotal: totals.archive,
        archiveUnreadTotal: totals.archiveUnread,
        trashTotal: totals.trash,
        trashUnreadTotal: totals.trashUnread,
        rulesCount: countRules(db),
        accounts,
      };
    },

    async activity_logs_list({ limit }) {
      return { entries: activityLog.list(limit ?? 300) };
    },

    async activity_logs_clear() {
      activityLog.clear();
      return { ok: true as const };
    },

    async config_save_oauth({ clientId, clientSecret }) {
      const prev = await getOAuthConfigOrNull();
      if (prev && prev.clientId !== clientId) {
        const prevSecretEnc = crypto.encrypt(prev.clientSecret);
        db.prepare(
          `UPDATE accounts
           SET oauth_client_id = ?, oauth_client_secret_enc = ?
           WHERE provider = 'gmail_oauth' AND (oauth_client_id IS NULL OR oauth_client_id = '')`,
        ).run(prev.clientId, prevSecretEnc);
      }
      // If rotating client secret for an existing Client ID, propagate to matching Gmail accounts
      db.prepare(
        `UPDATE accounts
         SET oauth_client_secret_enc = ?
         WHERE provider = 'gmail_oauth' AND oauth_client_id = ?`,
      ).run(crypto.encrypt(clientSecret), clientId);
      await settings.experimental_set({
        googleClientId: clientId,
        googleClientSecret: clientSecret,
      });
      activityLog.push("info", "auth", "Google OAuth client credentials saved");
      publishChanged("sync");
      return { ok: true as const };
    },

    async config_set_notifications({ enabled }) {
      await settings.experimental_set({ windowsNotifications: enabled });
      if (enabled) await ensureNotifyOnce();
      activityLog.push(
        "info",
        "notify",
        `OS notifications ${enabled ? "enabled" : "disabled"}`,
      );
      publishChanged("sync");
      return { enabled };
    },

    async config_set_auto_update({ enabled }) {
      await settings.experimental_set({ autoUpdate: enabled });
      activityLog.push(
        "info",
        "system",
        `Auto-update ${enabled ? "enabled" : "disabled"}`,
      );
      publishChanged("sync");
      if (enabled) {
        void autoUpdater
          .maybeCheckAndUpdate({
            enabled: true,
            busy: syncing,
            logger: autoUpdateLogger,
          })
          .catch(() => {});
      }
      return { enabled };
    },

    async config_check_update() {
      return autoUpdater.maybeCheckAndUpdate({
        enabled: true,
        force: true,
        logger: autoUpdateLogger,
      });
    },

    async config_install_notifications_helper() {
      activityLog.push(
        "info",
        "notify",
        "Installing interactive OS notifications helper (alerter)…",
      );
      const res = await installNotificationHelper();
      const updatedInfo = await diagnosePlatformNotifications(true);
      const detail =
        res.ok && updatedInfo.permissionIssue
          ? `Installed alerter! Next step: ${updatedInfo.permissionFixSteps ?? updatedInfo.permissionIssue}`
          : res.detail;
      activityLog.push(res.ok ? "info" : "error", "notify", detail);
      if (res.ok && updatedInfo.buttonsReady) {
        void sendDemoToast().catch(() => {});
      }
      publishChanged("sync");
      return {
        ok: res.ok,
        alreadyInstalled: res.alreadyInstalled,
        detail,
        osNotificationHelperInstalled: updatedInfo.helperInstalled,
        osNotificationButtonsReady: updatedInfo.buttonsReady,
        osNotificationCanAutoInstall: updatedInfo.canAutoInstall,
        osNotificationLabel: updatedInfo.label,
        osNotificationInstallHint: updatedInfo.installHint,
        osNotificationPermissionIssue: updatedInfo.permissionIssue,
        osNotificationPermissionFixSteps: updatedInfo.permissionFixSteps,
        osNotificationCanOpenSettings: updatedInfo.canOpenOsSettings,
      };
    },

    async config_open_os_notification_settings() {
      const res = await openOsNotificationSettings();
      activityLog.push(res.ok ? "info" : "warn", "notify", res.detail);
      return res;
    },

    async config_set_ai_language({ language }) {
      const normalized = normalizeAiLanguage(language);
      const opt = getAiLanguageOption(normalized);
      await settings.experimental_set({ aiLanguage: normalized });
      activityLog.push(
        "info",
        "system",
        `AI summary language set to ${opt.label}`,
      );
      publishChanged("sync");
      return { language: normalized };
    },

    async account_connect() {
      const oauth = await getOAuthConfig();
      activityLog.push("info", "auth", "Started Gmail OAuth2 loopback authorization");
      return startOAuthFlow(
        db,
        crypto,
        oauth,
        ({ email, accountId }) => {
          notifiedAuthErrorAccounts.delete(accountId);
          bb.log.info(`Connected Gmail account ${accountId}`);
          activityLog.push("info", "auth", "Gmail account connected", email);
          bb.realtime.publish("email:connected", { email, accountId });
          publishChanged("sync");
          void runSyncAll(accountId, false).catch((e) =>
            bb.log.warn(`Initial Gmail sync error: ${String(e)}`),
          );
          void syncGmailFiltersForAccount(db, crypto, oauth, accountId)
            .then((fRes) => {
              if (fRes.imported > 0 || fRes.pruned > 0) {
                activityLog.push(
                  "info",
                  "rule",
                  `Synced Gmail server filters (+${fRes.imported} imported, -${fRes.pruned} pruned)`,
                  email,
                );
                publishChanged("sync");
              }
            })
            .catch(() => {});
        },
        (err) => {
          bb.log.error(`OAuth connect error: ${err.message}`);
          activityLog.push("error", "auth", `OAuth connect failed: ${err.message}`);
          bb.realtime.publish("email:connect_error", { message: err.message });
        },
      );
    },

    async oauth_cancel() {
      cancelActiveOAuth();
      activityLog.push("info", "auth", "Cancelled pending OAuth authorization");
      return { ok: true as const };
    },

    async account_connect_imap(input) {
      const res = await testAndSaveImapAccount(db, crypto, input);
      bb.log.info(`Connected IMAP/SMTP account ${res.accountId}`);
      activityLog.push("info", "auth", "IMAP/SMTP account connected", res.email);
      publishChanged("sync");
      void runSyncAll(res.accountId, false).catch((e) =>
        bb.log.warn(`Initial IMAP sync error: ${String(e)}`),
      );
      return res;
    },

    async mailboxes_detect({ emails }) {
      const connected = new Set(
        listAccounts(db).map((a) => a.email.trim().toLowerCase()),
      );
      const mailboxes = await detectMailboxProviders(emails, connected);
      return { mailboxes };
    },

    async account_disconnect({ id }) {
      const acc = getAccount(db, id);
      const removed = deleteAccount(db, id);
      if (removed) {
        db.prepare("DELETE FROM undo_log WHERE account_id = ?").run(id);
        activityLog.push("info", "auth", "Account disconnected (local cache & undo log purged)", acc?.email);
      }
      publishChanged("sync");
      return { removed };
    },

    async account_set_notify({ id, enabled }) {
      db.prepare("UPDATE accounts SET notify_enabled = ? WHERE id = ?").run(
        enabled ? 1 : 0,
        id,
      );
      publishChanged("sync");
      return { id, enabled };
    },

    async account_set_sync_interval({ id, minutes }) {
      db.prepare("UPDATE accounts SET sync_interval_min = ? WHERE id = ?").run(
        minutes,
        id,
      );
      publishChanged("sync");
      return { id, minutes };
    },

    async account_set_signature({ id, signature }) {
      db.prepare("UPDATE accounts SET signature = ? WHERE id = ?").run(
        signature,
        id,
      );
      publishChanged("sync");
      return { id, signature };
    },

    async sync_now({ accountId }) {
      return runSyncAll(accountId, true, false);
    },

    async messages_list({ accountId, query, onlyUnread, folder, limit }) {
      const accMap = buildAccountMap();
      const rows = listInboxMessages(db, {
        accountId,
        query,
        onlyUnread,
        folder,
        limit,
      });
      const threadCounts = countThreadMessagesForKeys(
        db,
        rows,
        folder === "trash",
      );
      return {
        messages: rows.map((r) => toSummary(r, accMap, threadCounts)),
        unreadTotal: countUnreadInbox(db),
      };
    },

    async messages_search_server({ accountId, query }) {
      const globalOauth = await getOAuthConfigOrNull();
      const accounts = accountId
        ? listAccounts(db).filter((a) => a.id === accountId)
        : listAccounts(db);
      const foundByThread = new Map<string, MessageRow>();
      const addSearchRow = (r: MessageRow) => {
        const key = `${r.account_id}:${r.thread_id || r.id}`;
        const prev = foundByThread.get(key);
        if (!prev || r.date_ms > prev.date_ms || (r.date_ms === prev.date_ms && r.id > prev.id)) {
          foundByThread.set(key, r);
        }
      };

      await Promise.allSettled(
        accounts.map(async (acc) => {
          if (acc.provider !== "gmail_oauth") return;
          const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
          if (!effOauth) return;
          try {
            const rows = await searchGmailServer(
              db,
              crypto,
              effOauth,
              acc,
              query,
              30,
              false,
              false,
            );
            for (const r of rows) addSearchRow(r);
          } catch (e) {
            bb.log.warn(`Gmail server search failed (${acc.id}): ${String(e)}`);
            activityLog.push(
              "warn",
              "sync",
              `Server search failed: ${String(e)}`,
              acc.email,
            );
          }
        }),
      );

      const localRows = searchLocalMessagesAllFolders(db, query, accountId, 60);
      for (const r of localRows) {
        addSearchRow(r);
      }

      const accMap = buildAccountMap();
      const sorted = Array.from(foundByThread.values()).sort(
        (a, b) => b.date_ms - a.date_ms,
      );
      const threadCounts = countThreadMessagesForKeys(db, sorted);
      activityLog.push(
        "info",
        "sync",
        `Server search "${query.slice(0, 60)}" returned ${sorted.length} message(s)`,
      );
      return {
        messages: sorted.map((r) => toSummary(r, accMap, threadCounts)),
      };
    },

    async folder_sync({ folder, accountId }) {
      const cooldownKey = `${folder}:${accountId ?? "all"}`;
      const lastRun = folderSyncCooldown.get(cooldownKey) ?? 0;
      if (Date.now() - lastRun < 60_000) {
        return { fetched: 0 };
      }
      folderSyncCooldown.set(cooldownKey, Date.now());

      const globalOauth = await getOAuthConfigOrNull();
      const accounts = accountId
        ? listAccounts(db).filter((a) => a.id === accountId)
        : listAccounts(db);
      let fetched = 0;
      const gmailQuery =
        folder === "trash"
          ? "in:trash"
          : "-in:inbox -in:sent -in:trash -in:spam -is:draft -is:chat";
      for (const acc of accounts) {
        if (acc.provider !== "gmail_oauth") continue;
        const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
        if (!effOauth) continue;
        try {
          const rows = await searchGmailServer(
            db,
            crypto,
            effOauth,
            acc,
            gmailQuery,
            30,
            folder === "trash",
            true,
          );
          fetched += rows.length;
        } catch (e) {
          bb.log.warn(`Folder sync failed (${folder}, ${acc.id}): ${String(e)}`);
          activityLog.push(
            "warn",
            "sync",
            `Folder sync (${folder}) failed: ${String(e)}`,
            acc.email,
          );
        }
      }
      if (fetched > 0) {
        activityLog.push(
          "info",
          "sync",
          `Folder sync (${folder}): fetched ${fetched} new cached item(s)`,
        );
        publishChanged("sync");
      }
      return { fetched };
    },

    async trash_empty({ accountId }) {
      const globalOauth = await getOAuthConfigOrNull();
      const trashRows = listInboxMessages(db, {
        folder: "trash",
        accountId,
        limit: 2000,
      });
      if (trashRows.length === 0) return { deleted: 0 };

      const byAcc = new Map<string, MessageRow[]>();
      for (const r of trashRows) {
        const list = byAcc.get(r.account_id) ?? [];
        list.push(r);
        byAcc.set(r.account_id, list);
      }

      let deleted = 0;
      for (const [accId, rows] of byAcc) {
        const acc = getAccount(db, accId);
        if (!acc) continue;
        const startedAt = Date.now();
        if (acc.provider === "gmail_oauth") {
          const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
          if (!effOauth) {
            throw new Error(`Google OAuth credentials missing for ${acc.email}.`);
          }
          const mode = await batchDeleteMessages(
            db,
            crypto,
            effOauth,
            acc,
            rows.map((r) => r.gmail_id),
          );
          if (mode !== "deleted") {
            activityLog.push(
              "warn",
              "action",
              `Empty Trash skipped: OAuth token lacks permanent-delete scope (reconnect Gmail to grant https://mail.google.com/)`,
              acc.email,
            );
            continue;
          }
        } else {
          const byBox = new Map<string, number[]>();
          for (const r of rows) {
            // Only delete IMAP messages with a verified destination UID in Trash
            if (!r.imap_uid || r.imap_uid <= 0 || !r.imap_mailbox) continue;
            const arr = byBox.get(r.imap_mailbox) ?? [];
            arr.push(r.imap_uid);
            byBox.set(r.imap_mailbox, arr);
          }
          for (const [box, uids] of byBox) {
            await deleteImapMessages(crypto, acc, uids, box);
          }
        }
        const delStmt = db.prepare("DELETE FROM messages WHERE id = ?");
        db.transaction(() => {
          for (const r of rows) delStmt.run(r.id);
        })();
        deleted += rows.length;
        activityLog.push(
          "info",
          "action",
          `Empty Trash OK (${Date.now() - startedAt}ms) — permanently deleted ${rows.length} message(s)`,
          acc.email,
        );
      }
      publishChanged("action");
      return { deleted };
    },

    async message_set_starred({ id, starred }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      if (!acc) throw new Error("Account not found.");
      const targets = starred
        ? [msg]
        : expandThreadMessagesForAction(db, [msg], "unstar");
      const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));

      if (acc.provider === "imap_smtp") {
        const byBox = new Map<string, number[]>();
        for (const r of targets) {
          const uid = r.imap_uid ?? Number(r.gmail_id);
          if (!Number.isFinite(uid) || uid <= 0) continue;
          const box = r.imap_mailbox || "INBOX";
          const list = byBox.get(box) ?? [];
          list.push(uid);
          byBox.set(box, list);
        }
        for (const [box, uids] of byBox) {
          await setImapStarred(crypto, acc, Array.from(new Set(uids)), starred, box);
        }
      } else {
        const effOauth = resolveOAuthForAccount(
          acc,
          await getOAuthConfigOrNull(),
          crypto,
        );
        if (!effOauth) throw new Error("Google OAuth is not configured.");
        await batchModifyMessages(
          db,
          crypto,
          effOauth,
          acc,
          targetGmailIds,
          starred ? ["STARRED"] : [],
          starred ? [] : ["STARRED"],
        );
      }

      const stmt = db.prepare("UPDATE messages SET is_starred = ? WHERE id = ?");
      db.transaction(() => {
        for (const r of targets) stmt.run(starred ? 1 : 0, r.id);
      })();
      publishChanged("action");
      return { id, starred };
    },

    async message_set_unread({ id, unread }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      if (!acc) throw new Error("Account not found.");
      const targets = unread
        ? [msg]
        : expandThreadMessagesForAction(db, [msg], "read");
      const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));

      if (acc.provider === "imap_smtp") {
        const byBox = new Map<string, number[]>();
        for (const r of targets) {
          const uid = r.imap_uid ?? Number(r.gmail_id);
          if (!Number.isFinite(uid) || uid <= 0) continue;
          const box = r.imap_mailbox || "INBOX";
          const list = byBox.get(box) ?? [];
          list.push(uid);
          byBox.set(box, list);
        }
        for (const [box, uids] of byBox) {
          const uniq = Array.from(new Set(uids));
          if (unread) {
            await markImapUnread(crypto, acc, uniq, box);
          } else {
            await markImapRead(crypto, acc, uniq, box);
          }
        }
      } else {
        const effOauth = resolveOAuthForAccount(
          acc,
          await getOAuthConfigOrNull(),
          crypto,
        );
        if (!effOauth) throw new Error("Google OAuth is not configured.");
        await batchModifyMessages(
          db,
          crypto,
          effOauth,
          acc,
          targetGmailIds,
          unread ? ["UNREAD"] : [],
          unread ? [] : ["UNREAD"],
        );
      }

      const stmt = db.prepare("UPDATE messages SET is_unread = ? WHERE id = ?");
      db.transaction(() => {
        for (const r of targets) stmt.run(unread ? 1 : 0, r.id);
      })();
      publishChanged("action");
      return { id, unread };
    },

    async message_snooze({ id, untilMs }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      if (!acc) throw new Error("Account not found.");

      const globalOauth = await getOAuthConfigOrNull();
      const targets = expandThreadMessagesForAction(
        db,
        [msg],
        untilMs !== null ? "snooze" : "inbox",
      );
      const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));
      const imapMoved = new Map<
        string,
        { mailbox: string; nextUid: number | null }
      >();

      if (untilMs !== null) {
        if (acc.provider === "gmail_oauth") {
          const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
          if (effOauth) {
            await batchModifyMessages(
              db,
              crypto,
              effOauth,
              acc,
              targetGmailIds,
              [],
              ["INBOX", "UNREAD"],
            );
          }
        } else {
          const byBox = new Map<string, Array<{ id: string; uid: number }>>();
          for (const r of targets) {
            const uid = r.imap_uid ?? Number(r.gmail_id);
            if (!Number.isFinite(uid) || uid <= 0) continue;
            const box = r.imap_mailbox || "INBOX";
            const list = byBox.get(box) ?? [];
            list.push({ id: r.id, uid });
            byBox.set(box, list);
          }
          for (const [box, items] of byBox) {
            const moved = await moveImapMessages(
              crypto,
              acc,
              Array.from(new Set(items.map((x) => x.uid))),
              "archive",
              box,
            ).catch(() => null);
            if (moved) {
              for (const item of items) {
                imapMoved.set(item.id, {
                  mailbox: moved.mailbox,
                  nextUid: moved.uidMap?.get(item.uid) ?? null,
                });
              }
            }
          }
        }
        const stmt = db.prepare(
          "UPDATE messages SET in_inbox = 0, is_unread = 0, in_spam = 0, snoozed_until = ?, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );
        db.transaction(() => {
          for (const r of targets) {
            const m = imapMoved.get(r.id);
            stmt.run(untilMs, m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
          }
        })();
        activityLog.push(
          "info",
          "action",
          `Snoozed "${msg.subject}" until ${new Date(untilMs).toLocaleString()}`,
          acc.email,
        );
      } else {
        if (acc.provider === "gmail_oauth") {
          const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
          if (effOauth) {
            await batchModifyMessages(
              db,
              crypto,
              effOauth,
              acc,
              targetGmailIds,
              ["INBOX"],
              [],
            );
          }
        } else {
          const byBox = new Map<string, Array<{ id: string; uid: number }>>();
          for (const r of targets) {
            const uid = r.imap_uid ?? Number(r.gmail_id);
            if (!Number.isFinite(uid) || uid <= 0) continue;
            const box = r.imap_mailbox || "INBOX";
            if (box === "INBOX") continue;
            const list = byBox.get(box) ?? [];
            list.push({ id: r.id, uid });
            byBox.set(box, list);
          }
          for (const [box, items] of byBox) {
            const moved = await moveImapMessages(
              crypto,
              acc,
              Array.from(new Set(items.map((x) => x.uid))),
              "inbox",
              box,
            ).catch(() => null);
            if (moved) {
              for (const item of items) {
                imapMoved.set(item.id, {
                  mailbox: moved.mailbox,
                  nextUid: moved.uidMap?.get(item.uid) ?? null,
                });
              }
            }
          }
        }
        const stmt = db.prepare(
          "UPDATE messages SET in_inbox = 1, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );
        db.transaction(() => {
          for (const r of targets) {
            const m = imapMoved.get(r.id);
            stmt.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
          }
        })();
        activityLog.push("info", "action", `Unsnoozed -> Inbox: "${msg.subject}"`, acc.email);
      }
      publishChanged("action");
      return { id, untilMs };
    },

    async message_restore({ id }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      if (!acc) throw new Error("Account not found.");

      const targets = expandThreadMessagesForAction(db, [msg], "inbox");
      const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));
      const imapMoved = new Map<
        string,
        { mailbox: string; nextUid: number | null }
      >();

      if (acc.provider === "gmail_oauth") {
        const effOauth = resolveOAuthForAccount(
          acc,
          await getOAuthConfigOrNull(),
          crypto,
        );
        if (effOauth) {
          await batchModifyMessages(
            db,
            crypto,
            effOauth,
            acc,
            targetGmailIds,
            ["INBOX"],
            ["TRASH", "SPAM"],
          );
        }
      } else {
        const byBox = new Map<string, Array<{ id: string; uid: number }>>();
        for (const r of targets) {
          const uid = r.imap_uid ?? Number(r.gmail_id);
          if (!Number.isFinite(uid) || uid <= 0 || !r.imap_mailbox || r.imap_mailbox === "INBOX") {
            continue;
          }
          const list = byBox.get(r.imap_mailbox) ?? [];
          list.push({ id: r.id, uid });
          byBox.set(r.imap_mailbox, list);
        }
        for (const [box, items] of byBox) {
          const moved = await moveImapMessages(
            crypto,
            acc,
            Array.from(new Set(items.map((x) => x.uid))),
            "inbox",
            box,
          ).catch(() => null);
          if (moved) {
            for (const item of items) {
              imapMoved.set(item.id, {
                mailbox: moved.mailbox,
                nextUid: moved.uidMap?.get(item.uid) ?? null,
              });
            }
          }
        }
      }
      const stmt = db.prepare(
        "UPDATE messages SET in_inbox = 1, in_trash = 0, in_spam = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
      );
      db.transaction(() => {
        for (const r of targets) {
          const m = imapMoved.get(r.id);
          stmt.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
        }
      })();
      activityLog.push("info", "action", `Restored -> Inbox: "${msg.subject}"`, acc.email);
      publishChanged("action");
      return { id, restored: true };
    },

    async message_unsubscribe({ id }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      activityLog.push(
        "info",
        "action",
        `Unsubscribe started for "${msg.from_name || msg.from_email}" <${msg.from_email}> (header: ${msg.list_unsubscribe ? msg.list_unsubscribe.slice(0, 120) : "none"})`,
        acc?.email,
      );
      const res = await tryOneClickUnsubscribe(msg);
      const level =
        res.status === "failed"
          ? "error"
          : res.status === "web-link-only" && res.httpStatus
            ? "warn"
            : "info";
      activityLog.push(
        level,
        "action",
        `Unsubscribe [${res.status}]: ${res.detail ?? res.url ?? res.mailto ?? "No List-Unsubscribe header"}`,
        acc?.email,
      );
      return {
        status: res.status,
        url: res.url ?? null,
        mailto: res.mailto ?? null,
        detail: res.detail ?? null,
        httpStatus: res.httpStatus ?? null,
      };
    },

    async messages_bulk_action({ ids, action, untilMs }) {
      const globalOauth = await getOAuthConfigOrNull();
      const fetchedRows = expandThreadMessagesForAction(
        db,
        getMessagesByIds(db, ids),
        action,
      );
      const byAcc = new Map<string, MessageRow[]>();
      for (const m of fetchedRows) {
        const arr = byAcc.get(m.account_id) ?? [];
        arr.push(m);
        byAcc.set(m.account_id, arr);
      }

      const effectiveSnoozeUntil =
        action === "snooze"
          ? (untilMs ?? Date.now() + 24 * 3600_000)
          : null;

      let processed = 0;
      for (const [accId, rows] of byAcc) {
        const acc = getAccount(db, accId);
        if (!acc) continue;
        const gmailIds = rows.map((r) => r.gmail_id);

        if (acc.provider === "gmail_oauth") {
          const effOauth = resolveOAuthForAccount(acc, globalOauth, crypto);
          if (effOauth) {
            if (action === "read") {
              await batchModifyMessages(db, crypto, effOauth, acc, gmailIds, [], ["UNREAD"]);
            } else if (action === "unread") {
              await batchModifyMessages(db, crypto, effOauth, acc, gmailIds, ["UNREAD"], []);
            } else if (action === "archive") {
              await batchModifyMessages(
                db,
                crypto,
                effOauth,
                acc,
                gmailIds,
                [],
                ["INBOX", "UNREAD", "TRASH", "SPAM"],
              );
            } else if (action === "trash") {
              await batchModifyMessages(
                db,
                crypto,
                effOauth,
                acc,
                gmailIds,
                ["TRASH"],
                ["INBOX", "UNREAD", "STARRED"],
              );
            } else if (action === "inbox") {
              await batchModifyMessages(
                db,
                crypto,
                effOauth,
                acc,
                gmailIds,
                ["INBOX"],
                ["TRASH", "SPAM"],
              );
            } else if (action === "star") {
              await batchModifyMessages(
                db,
                crypto,
                effOauth,
                acc,
                gmailIds,
                ["STARRED"],
                ["TRASH", "SPAM"],
              );
            } else if (action === "snooze") {
              await batchModifyMessages(
                db,
                crypto,
                effOauth,
                acc,
                gmailIds,
                [],
                ["INBOX", "UNREAD", "TRASH", "SPAM"],
              );
            }
          }
        }
        const imapMoved = new Map<
          string,
          { mailbox: string; nextUid: number | null }
        >();
        if (acc.provider === "imap_smtp") {
          // Batch IMAP calls by source mailbox (1 connection per mailbox, NOT N!)
          const byBox = new Map<string, Array<{ id: string; uid: number }>>();
          for (const r of rows) {
            const uid = r.imap_uid ?? Number(r.gmail_id);
            if (!Number.isFinite(uid) || uid <= 0) continue;
            const box = r.imap_mailbox || "INBOX";
            const list = byBox.get(box) ?? [];
            list.push({ id: r.id, uid });
            byBox.set(box, list);
          }
          for (const [box, items] of byBox) {
            const uids = items.map((x) => x.uid);
            if (action === "read") await markImapRead(crypto, acc, uids, box);
            else if (action === "unread") await markImapUnread(crypto, acc, uids, box);
            else if (action === "star") await setImapStarred(crypto, acc, uids, true, box);
            else if (action === "archive" || action === "snooze") {
              const moved = await moveImapMessages(crypto, acc, uids, "archive", box).catch(() => null);
              if (moved) {
                for (const item of items) {
                  imapMoved.set(item.id, {
                    mailbox: moved.mailbox,
                    nextUid: moved.uidMap?.get(item.uid) ?? null,
                  });
                }
              }
            } else if (action === "trash") {
              const moved = await moveImapMessages(crypto, acc, uids, "trash", box);
              if (moved) {
                for (const item of items) {
                  imapMoved.set(item.id, {
                    mailbox: moved.mailbox,
                    nextUid: moved.uidMap?.get(item.uid) ?? null,
                  });
                }
              }
            } else if (action === "inbox") {
              const moved = await moveImapMessages(crypto, acc, uids, "inbox", box).catch(() => null);
              if (moved) {
                for (const item of items) {
                  imapMoved.set(item.id, {
                    mailbox: moved.mailbox,
                    nextUid: moved.uidMap?.get(item.uid) ?? null,
                  });
                }
              }
            }
          }
        }

        const stmtRead = db.prepare("UPDATE messages SET is_unread = 0 WHERE id = ?");
        const stmtUnread = db.prepare("UPDATE messages SET is_unread = 1 WHERE id = ?");
        const stmtArchive = db.prepare(
          "UPDATE messages SET in_inbox = 0, in_trash = 0, in_spam = 0, is_unread = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );
        const stmtTrash = db.prepare(
          "UPDATE messages SET in_inbox = 0, in_trash = 1, is_unread = 0, is_starred = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );
        const stmtInbox = db.prepare(
          "UPDATE messages SET in_inbox = 1, in_trash = 0, in_spam = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );
        const stmtStar = db.prepare(
          "UPDATE messages SET is_starred = 1, in_trash = 0, in_spam = 0 WHERE id = ?",
        );
        const stmtSnooze = db.prepare(
          "UPDATE messages SET in_inbox = 0, in_trash = 0, in_spam = 0, is_unread = 0, snoozed_until = ?, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
        );

        db.transaction(() => {
          for (const r of rows) {
            const m = imapMoved.get(r.id);
            if (action === "read") stmtRead.run(r.id);
            else if (action === "unread") stmtUnread.run(r.id);
            else if (action === "archive") stmtArchive.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
            else if (action === "trash") stmtTrash.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
            else if (action === "inbox") stmtInbox.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
            else if (action === "star") stmtStar.run(r.id);
            else if (action === "snooze") stmtSnooze.run(effectiveSnoozeUntil, m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
          }
        })();
        processed += rows.length;
        activityLog.push(
          "info",
          "action",
          `Bulk ${action}: ${rows.length} message(s)`,
          acc.email,
        );
      }

      publishChanged("action");
      return { processed };
    },

    async ai_assist({ messageId, mode, instruction }) {
      const msg = getMessage(db, messageId);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      let threadRows = msg.thread_id
        ? listThreadMessagesLocal(db, msg.account_id, msg.thread_id)
        : [msg];
      if (threadRows.length === 0) threadRows = [msg];
      const startedAt = Date.now();
      activityLog.push(
        "info",
        "system",
        `AI ${mode === "summarize" ? "Summarize" : "Draft Reply"} started for "${msg.subject}" (${threadRows.length} msg${threadRows.length === 1 ? "" : "s"} in thread)`,
        acc?.email,
      );
      try {
        const s = await settings.get();
        const aiLanguage = normalizeAiLanguage(s.aiLanguage);
        const text = await aiHelper.run(
          threadRows,
          mode,
          acc?.email ?? "",
          instruction,
          aiLanguage,
        );
        activityLog.push(
          "info",
          "system",
          `AI ${mode === "summarize" ? "Summarize" : "Draft Reply"} completed (${Date.now() - startedAt}ms, ${text.length} chars)`,
          acc?.email,
        );
        return { text };
      } catch (e) {
        activityLog.push(
          "error",
          "system",
          `AI ${mode === "summarize" ? "Summarize" : "Draft Reply"} failed (${Date.now() - startedAt}ms): ${String(e)}`,
          acc?.email,
        );
        throw e;
      }
    },

    async drafts_list({ accountId }) {
      const accMap = buildAccountMap();
      const rows = listDrafts(db, accountId);
      return {
        drafts: rows.map((d) => {
          const acc = accMap.get(d.account_id) ?? {
            email: "",
            color: "#6b7280",
            provider: "gmail_oauth" as const,
          };
          let attachments: DraftDto["attachments"] = [];
          if (d.attachments_json) {
            try {
              const parsed = JSON.parse(d.attachments_json) as unknown;
              if (Array.isArray(parsed)) {
                attachments = parsed.filter(
                  (x): x is DraftDto["attachments"][number] =>
                    Boolean(
                      x &&
                        typeof x === "object" &&
                        typeof (x as { filename?: unknown }).filename === "string" &&
                        typeof (x as { contentBase64?: unknown }).contentBase64 === "string",
                    ),
                );
              }
            } catch {
              attachments = [];
            }
          }
          return {
            id: d.id,
            accountId: d.account_id,
            accountEmail: acc.email,
            accountColor: acc.color,
            toAddr: d.to_addr,
            ccAddr: d.cc_addr,
            bccAddr: d.bcc_addr ?? "",
            subject: d.subject,
            bodyText: d.body_text,
            attachments,
            replyToMessageId: d.reply_to_message_id,
            updatedAt: d.updated_at,
          };
        }),
      };
    },

    async draft_save({
      id,
      accountId,
      to,
      cc,
      bcc,
      subject,
      text,
      attachments,
      replyToMessageId,
    }) {
      if (!getAccount(db, accountId)) {
        throw new Error("Account not found.");
      }
      const draftId = id || `draft_${randomUUID().slice(0, 10)}`;
      upsertDraft(db, {
        id: draftId,
        account_id: accountId,
        to_addr: to,
        cc_addr: cc,
        bcc_addr: bcc ?? "",
        subject,
        body_text: text,
        attachments_json: JSON.stringify(attachments ?? []),
        reply_to_message_id: replyToMessageId ?? null,
        updated_at: Date.now(),
      });
      publishChanged("action");
      return { id: draftId };
    },

    async draft_delete({ id }) {
      const removed = deleteDraft(db, id);
      publishChanged("action");
      return { removed };
    },

    async message_get({ id, markRead }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const accMap = buildAccountMap();
      const acc = getAccount(db, msg.account_id);

      let markReadPromise: Promise<void> | null = null;
      if (markRead && msg.is_unread === 1 && acc) {
        db.prepare("UPDATE messages SET is_unread = 0 WHERE id = ?").run(msg.id);
        msg.is_unread = 0;
        if (acc.provider === "imap_smtp") {
          const uid = msg.imap_uid ?? Number(msg.gmail_id);
          if (Number.isFinite(uid) && uid > 0) {
            markReadPromise = markImapRead(crypto, acc, [uid], msg.imap_mailbox).catch((e) => {
              bb.log.warn(`IMAP mark read failed: ${String(e)}`);
              activityLog.push("warn", "action", `Mark read failed on IMAP: ${String(e)}`, acc.email);
            });
          }
        } else {
          const effOauth = resolveOAuthForAccount(
            acc,
            await getOAuthConfigOrNull(),
            crypto,
          );
          if (effOauth) {
            markReadPromise = batchModifyMessages(
              db,
              crypto,
              effOauth,
              acc,
              [msg.gmail_id],
              [],
              ["UNREAD"],
            ).catch((e) => {
              bb.log.warn(`Mark read failed: ${String(e)}`);
              activityLog.push("warn", "action", `Mark read failed on Gmail: ${String(e)}`, acc.email);
            });
          }
        }
        publishChanged("read");
      }

      const proposal = buildRuleProposal(msg);
      const isGmail = acc?.provider !== "imap_smtp";
      const emailParam = encodeURIComponent(acc?.email ?? "");
      const gmailUrl = isGmail
        ? emailParam
          ? `https://mail.google.com/mail/u/?authuser=${emailParam}#all/${encodeURIComponent(msg.thread_id)}`
          : `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(msg.thread_id)}`
        : null;

      let threadRows: MessageRow[] = msg.thread_id
        ? listThreadMessagesLocal(db, msg.account_id, msg.thread_id)
        : [];
      const hasLocalBody = Boolean(msg.body_html || msg.body_text);
      const hasUnresolvedCid = Boolean(
        msg.body_html && /["'=]\s*cid:/i.test(msg.body_html),
      );
      const threadKey = `${msg.account_id}:${msg.thread_id}`;
      const lastThreadFetch = threadFetchCooldown.get(threadKey) ?? 0;
      const shouldFetchRemoteThread =
        Boolean(acc && acc.provider === "gmail_oauth" && msg.thread_id) &&
        (!hasLocalBody ||
          hasUnresolvedCid ||
          (markRead && Date.now() - lastThreadFetch > 10 * 60_000));

      if (shouldFetchRemoteThread && acc) {
        // Ensure markRead settles before fetching thread so Gmail doesn't overwrite is_unread back to 1
        if (markReadPromise) await markReadPromise;
        const effOauth = resolveOAuthForAccount(
          acc,
          await getOAuthConfigOrNull(),
          crypto,
        );
        if (effOauth) {
          try {
            threadFetchCooldown.set(threadKey, Date.now());
            if (threadFetchCooldown.size > 500) {
              const firstKey = threadFetchCooldown.keys().next().value;
              if (firstKey) threadFetchCooldown.delete(firstKey);
            }
            threadRows = await fetchGmailThread(
              db,
              crypto,
              effOauth,
              acc,
              msg.thread_id,
            );
            if (markRead) {
              // Guarantee opened message remains marked read even if Gmail returned stale labels
              db.prepare("UPDATE messages SET is_unread = 0 WHERE id = ?").run(msg.id);
              const cur = threadRows.find((r) => r.id === msg.id);
              if (cur) cur.is_unread = 0;
            }
          } catch (e) {
            bb.log.warn(`Thread fetch fallback (${msg.thread_id}): ${String(e)}`);
            if (threadRows.length === 0) {
              threadRows = listThreadMessagesLocal(
                db,
                msg.account_id,
                msg.thread_id,
              );
            }
          }
        }
      }
      if (threadRows.length === 0) {
        threadRows = [msg];
      }

      const accEmailLower = (acc?.email ?? "").toLowerCase();
      const threadMessages: ThreadItem[] = threadRows.map((tm) => ({
        id: tm.id,
        fromName: tm.from_name,
        fromEmail: tm.from_email,
        toAddr: tm.to_addr,
        ccAddr: tm.cc_addr ?? "",
        dateMs: tm.date_ms,
        snippet: tm.snippet,
        bodyHtml: tm.body_html,
        bodyText: tm.body_text,
        attachments: safeJsonParse<AttachmentMeta[]>(tm.attachments_json, []),
        isSent:
          tm.in_sent === 1 ||
          (accEmailLower !== "" &&
            tm.from_email.toLowerCase() === accEmailLower),
        isCurrent: tm.id === msg.id,
      }));

      const freshMsg = threadRows.find((r) => r.id === msg.id) ?? msg;
      const freshAttachments = safeJsonParse<AttachmentMeta[]>(
        freshMsg.attachments_json,
        [],
      );

      return {
        ...toSummary(freshMsg, accMap, {
          [`${freshMsg.account_id}:${freshMsg.thread_id}`]: threadMessages.length,
        }),
        bodyHtml: freshMsg.body_html,
        bodyText: freshMsg.body_text,
        attachments: freshAttachments,
        gmailUrl,
        canReply: Boolean(
          acc &&
            (acc.provider === "gmail_oauth" ||
              (acc.smtp_host && acc.smtp_port)),
        ),
        suggestedRule: {
          matchType: proposal.matchType,
          matchValue: proposal.matchValue,
          subjectPattern: proposal.subjectPattern,
          gmailQuery: proposal.gmailQuery,
          description: proposal.description,
          isSecurityCode: Boolean(proposal.isSecurityCode),
        },
        threadMessages,
      };
    },

    async message_raw({ id }) {
      const msg = getMessage(db, id);
      if (!msg) throw new Error("Message not found.");
      const acc = getAccount(db, msg.account_id);
      if (!acc) throw new Error("Account not found.");

      let raw: string;
      if (acc.provider === "imap_smtp") {
        const uid = msg.imap_uid ?? Number(msg.gmail_id);
        raw = await fetchImapRawMessage(crypto, acc, uid, msg.imap_mailbox);
      } else {
        const effOauth = resolveOAuthForAccount(
          acc,
          await getOAuthConfigOrNull(),
          crypto,
        );
        if (!effOauth) throw new Error("Google OAuth is not configured.");
        raw = await fetchGmailRawMessage(db, crypto, effOauth, acc, msg.gmail_id);
      }

      const safeName =
        (msg.subject || "message")
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 64) || "message";
      return {
        raw,
        size: Buffer.byteLength(raw, "utf8"),
        filename: `${safeName}.eml`,
      };
    },

    async message_action({ id, action, matchType }) {
      const msg = getMessage(db, id);
      const acc = msg ? getAccount(db, msg.account_id) : undefined;
      const oauth = await getOAuthConfigOrNull();
      const startedAt = Date.now();
      const res = await executeMessageAction(
        db,
        crypto,
        oauth,
        id,
        action,
        matchType,
      );
      const unsubDetail = res.unsubscribe?.detail ? ` | Unsubscribe: ${res.unsubscribe.detail}` : "";
      const ruleDetail = res.ruleDescription ? ` [${res.ruleDescription}]` : "";
      activityLog.push(
        "info",
        "action",
        `${res.summary}${ruleDetail}${unsubDetail} (${Date.now() - startedAt}ms, subject: "${msg?.subject ?? ""}")`,
        acc?.email,
      );
      publishChanged("action");
      return {
        undoId: res.undoId,
        action: res.action,
        affectedCount: res.affectedCount,
        ruleId: res.ruleId,
        ruleDescription: res.ruleDescription,
        unsubscribeStatus: res.unsubscribe?.status ?? null,
        unsubscribeUrl: res.unsubscribe?.url ?? null,
        summary: res.summary,
      };
    },

    async message_send({
      accountId,
      to,
      cc,
      bcc,
      subject,
      text,
      replyToMessageId,
      draftId,
      attachments,
    }) {
      const acc = getAccount(db, accountId);
      if (!acc) throw new Error("Account not found.");

      const rawOrig = replyToMessageId ? getMessage(db, replyToMessageId) : undefined;
      const orig = rawOrig && rawOrig.account_id === acc.id ? rawOrig : undefined;
      const inReplyTo = orig?.rfc_message_id ?? null;
      const references = orig?.rfc_message_id
        ? [orig.references_header, orig.rfc_message_id].filter(Boolean).join(" ")
        : null;

      const startedAt = Date.now();
      const attCount = attachments?.length ?? 0;
      const transportLabel = acc.provider === "imap_smtp" ? `SMTP ${acc.smtp_host}:${acc.smtp_port}` : "Gmail API";
      activityLog.push(
        "info",
        "send",
        `Sending via ${transportLabel} -> To: ${to}${cc ? ` | CC: ${cc}` : ""}${bcc ? ` | BCC: ${bcc}` : ""}${attCount ? ` | ${attCount} attachment(s)` : ""} | Subject: "${subject}"`,
        acc.email,
      );

      let sentId: string;
      let sentThreadId: string | undefined;
      try {
        if (acc.provider === "imap_smtp") {
          const res = await sendSmtpEmail(crypto, acc, {
            to,
            cc,
            bcc,
            subject,
            text,
            inReplyTo,
            references,
            attachments,
          });
          sentId = res.id;
        } else {
          const effOauth = resolveOAuthForAccount(
            acc,
            await getOAuthConfigOrNull(),
            crypto,
          );
          if (!effOauth) throw new Error("Google OAuth is not configured.");
          const res = await sendGmailMessage(db, crypto, effOauth, acc, {
            to,
            cc,
            bcc,
            subject,
            text,
            threadId: orig?.thread_id ?? null,
            inReplyTo,
            references,
            attachments,
          });
          sentId = res.id;
          sentThreadId = res.threadId;
        }
      } catch (e) {
        activityLog.push(
          "error",
          "send",
          `Send FAILED (${Date.now() - startedAt}ms) via ${transportLabel} -> To: ${to} — ${String(e)}`,
          acc.email,
        );
        throw e;
      }

      const nowMs = Date.now();
      const threadId = sentThreadId ?? orig?.thread_id ?? sentId;
      db.transaction(() => {
        upsertMessage(db, {
          id: `${acc.id}:${sentId}`,
          account_id: acc.id,
          gmail_id: sentId,
          thread_id: threadId,
          from_name: acc.display_name || acc.email,
          from_email: acc.email,
          to_addr: to,
          cc_addr: cc?.trim() ?? "",
          reply_to: "",
          subject,
          snippet: text.replace(/\s+/g, " ").trim().slice(0, 180),
          date_ms: nowMs,
          is_unread: 0,
          in_inbox: 0,
          in_sent: 1,
          in_trash: 0,
          in_spam: 0,
          is_starred: 0,
          snoozed_until: null,
          labels_json: JSON.stringify(["SENT"]),
          list_id: null,
          list_unsubscribe: null,
          list_unsubscribe_post: null,
          has_attachments: (attachments?.length ?? 0) > 0 ? 1 : 0,
          body_html: null,
          body_text: text,
          attachments_json: "[]",
          rfc_message_id: acc.provider === "imap_smtp" ? sentId : null,
          references_header: references,
          imap_uid: null,
          imap_mailbox: null,
          synced_at: nowMs,
        });
        if (draftId) {
          deleteDraft(db, draftId);
        }
      })();
      activityLog.push(
        "info",
        "send",
        `Sent OK (${Date.now() - startedAt}ms) via ${transportLabel} -> To: ${to} | Subject: "${subject}" | id=${sentId}`,
        acc.email,
      );
      publishChanged("action");
      return { ok: true as const, sentId };
    },

    async action_undo({ undoId }) {
      const oauth = await getOAuthConfigOrNull();
      const res = await undoLastAction(db, crypto, oauth, undoId);
      activityLog.push("info", "action", res.summary);
      publishChanged("action");
      return res;
    },

    async rules_list({ accountId }) {
      const accMap = buildAccountMap();
      const rules = listRules(db, accountId).map((r) => {
        const acc = accMap.get(r.account_id) ?? {
          email: "",
          color: "#6b7280",
          provider: "gmail_oauth" as const,
        };
        return {
          id: r.id,
          accountId: r.account_id,
          accountEmail: acc.email,
          accountColor: acc.color,
          kind: r.kind,
          matchType: r.match_type,
          matchValue: r.match_value,
          subjectPattern: r.subject_pattern,
          gmailQuery: r.gmail_query,
          gmailFilterId: r.gmail_filter_id,
          description: r.description,
          hitCount: r.hit_count,
          createdAt: r.created_at,
        };
      });
      return { rules };
    },

    async rules_sync_gmail({ accountId }) {
      const oauth = await getOAuthConfigOrNull();
      const targets = listAccounts(db).filter(
        (a) =>
          a.provider === "gmail_oauth" &&
          (!accountId || a.id === accountId),
      );
      let imported = 0;
      let pruned = 0;
      let checkedAccounts = 0;
      for (const acc of targets) {
        try {
          const res = await syncGmailFiltersForAccount(db, crypto, oauth, acc.id);
          imported += res.imported;
          pruned += res.pruned;
          checkedAccounts += 1;
        } catch (e) {
          activityLog.push(
            "warn",
            "rule",
            `Gmail filter sync skipped: ${String(e).slice(0, 160)}`,
            acc.email,
          );
        }
      }
      if (imported > 0 || pruned > 0) {
        activityLog.push(
          "info",
          "rule",
          `Synced Gmail server filters across ${checkedAccounts} mailbox(es): +${imported} imported, -${pruned} pruned`,
        );
        publishChanged("sync");
      }
      return { imported, pruned, checkedAccounts };
    },

    async rule_delete({ id }) {
      const oauth = await getOAuthConfigOrNull();
      const removed = await removeRuleEverywhere(db, crypto, oauth, id);
      if (removed) activityLog.push("info", "rule", `Deleted rule #${id}`);
      publishChanged("action");
      return { removed };
    },

    async toast_test() {
      const diag = await diagnosePlatformNotifications(true);
      const res = await sendDemoToast();
      if (res.sent && diag.permissionIssue) {
        return {
          sent: true,
          detail: `${diag.permissionIssue} ${diag.permissionFixSteps ?? ""}`.trim(),
        };
      }
      return res;
    },

    async pending_open_consume() {
      if (!pendingOpen) return { messageId: null };
      const ageMs = Date.now() - pendingOpen.at;
      const msgId = ageMs <= 120_000 ? pendingOpen.messageId : null;
      pendingOpen = null;
      return { messageId: msgId };
    },
  });

  bb.background.schedule("gmail-sync", "* * * * *", async () => {
    await wakeDueSnoozed();
    await runSyncAll(undefined, true, true);
    const s = await settings.get();
    void autoUpdater
      .maybeCheckAndUpdate({
        enabled: s.autoUpdate !== false,
        busy: syncing,
        logger: autoUpdateLogger,
      })
      .catch(() => {});
  });

  registerEmailCli(bb, {
    db,
    runSyncAll: () => runSyncAll(undefined, false, false),
    sendDemoToast,
  });

  bb.onDispose(() => {
    cancelActiveOAuth();
    disposeNotifications();
    aiHelper.dispose();
    bb.log.info("Email plugin disposed");
  });
};

export default plugin;
