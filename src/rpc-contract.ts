import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const accountDtoSchema = z.object({
  id: z.string(),
  email: z.string(),
  color: z.string(),
  displayName: z.string(),
  provider: z.enum(["gmail_oauth", "imap_smtp"]),
  canSend: z.boolean(),
  notifyEnabled: z.boolean(),
  syncIntervalMin: z.number(),
  signature: z.string(),
  lastSyncAt: z.number().nullable(),
  lastError: z.string().nullable(),
  inboxCount: z.number(),
  unreadCount: z.number(),
  starredCount: z.number(),
  starredUnreadCount: z.number(),
  snoozedCount: z.number(),
  snoozedUnreadCount: z.number(),
  sentCount: z.number(),
  draftsCount: z.number(),
  archiveCount: z.number(),
  archiveUnreadCount: z.number(),
  trashCount: z.number(),
  trashUnreadCount: z.number(),
});
export type AccountDto = z.infer<typeof accountDtoSchema>;

const attachmentSchema = z.object({
  attachmentId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number(),
});

const messageSummarySchema = z.object({
  id: z.string(),
  accountId: z.string(),
  accountEmail: z.string(),
  accountColor: z.string(),
  accountProvider: z.enum(["gmail_oauth", "imap_smtp"]),
  gmailId: z.string(),
  threadId: z.string(),
  fromName: z.string(),
  fromEmail: z.string(),
  replyTo: z.string(),
  subject: z.string(),
  snippet: z.string(),
  dateMs: z.number(),
  isUnread: z.boolean(),
  isStarred: z.boolean(),
  inSent: z.boolean(),
  inTrash: z.boolean(),
  snoozedUntil: z.number().nullable(),
  toAddr: z.string(),
  ccAddr: z.string(),
  threadCount: z.number(),
  hasAttachments: z.boolean(),
  hasListId: z.boolean(),
  hasUnsubscribe: z.boolean(),
});
export type MessageSummary = z.infer<typeof messageSummarySchema>;

const ruleProposalSchema = z.object({
  matchType: z.enum(["list_id", "sender", "sender_subject", "domain"]),
  matchValue: z.string(),
  subjectPattern: z.string().nullable(),
  gmailQuery: z.string(),
  description: z.string(),
  isSecurityCode: z.boolean().optional(),
});

const threadItemSchema = z.object({
  id: z.string(),
  fromName: z.string(),
  fromEmail: z.string(),
  toAddr: z.string(),
  ccAddr: z.string(),
  dateMs: z.number(),
  snippet: z.string(),
  bodyHtml: z.string().nullable(),
  bodyText: z.string().nullable(),
  attachments: z.array(attachmentSchema),
  isSent: z.boolean(),
  isCurrent: z.boolean(),
});
export type ThreadItem = z.infer<typeof threadItemSchema>;

const messageDetailSchema = messageSummarySchema.extend({
  bodyHtml: z.string().nullable(),
  bodyText: z.string().nullable(),
  attachments: z.array(attachmentSchema),
  gmailUrl: z.string().nullable(),
  canReply: z.boolean(),
  suggestedRule: ruleProposalSchema,
  threadMessages: z.array(threadItemSchema),
});
export type MessageDetail = z.infer<typeof messageDetailSchema>;

const ruleDtoSchema = z.object({
  id: z.number(),
  accountId: z.string(),
  accountEmail: z.string(),
  accountColor: z.string(),
  kind: z.enum(["unimportant", "spam"]),
  matchType: z.enum(["list_id", "sender", "sender_subject", "domain"]),
  matchValue: z.string(),
  subjectPattern: z.string().nullable(),
  gmailQuery: z.string(),
  gmailFilterId: z.string().nullable(),
  description: z.string(),
  hitCount: z.number(),
  createdAt: z.number(),
});
export type RuleDto = z.infer<typeof ruleDtoSchema>;

const actionResultSchema = z.object({
  undoId: z.string(),
  action: z.enum(["trash", "archive", "unimportant", "spam"]),
  affectedCount: z.number(),
  ruleId: z.number().nullable(),
  ruleDescription: z.string().nullable(),
  unsubscribeStatus: z
    .enum(["one-click-sent", "web-link-only", "mailto-only", "none", "failed"])
    .nullable(),
  unsubscribeUrl: z.string().nullable(),
  summary: z.string(),
});
export type ActionResult = z.infer<typeof actionResultSchema>;

const draftAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().max(200),
  size: z.number().int().min(0),
  contentBase64: z.string().max(16_000_000),
});

const draftDtoSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  accountEmail: z.string(),
  accountColor: z.string(),
  toAddr: z.string(),
  ccAddr: z.string(),
  bccAddr: z.string(),
  subject: z.string(),
  bodyText: z.string(),
  attachments: z.array(draftAttachmentSchema),
  replyToMessageId: z.string().nullable(),
  updatedAt: z.number(),
});
export type DraftDto = z.infer<typeof draftDtoSchema>;

const activityLogEntrySchema = z.object({
  id: z.number(),
  ts: z.number(),
  level: z.enum(["info", "warn", "error"]),
  category: z.enum([
    "sync",
    "send",
    "action",
    "rule",
    "auth",
    "notify",
    "system",
  ]),
  accountEmail: z.string().nullable(),
  message: z.string(),
});
export type ActivityLogDto = z.infer<typeof activityLogEntrySchema>;

const detectedMailboxSchema = z.object({
  email: z.string(),
  alreadyConnected: z.boolean(),
  kind: z.enum(["gmail_oauth", "imap_smtp"]),
  providerId: z.string(),
  providerLabel: z.string(),
  detectedVia: z.enum(["domain", "mx", "srv", "fallback"]),
  imapHost: z.string(),
  imapPort: z.number(),
  imapSecure: z.boolean(),
  smtpHost: z.string(),
  smtpPort: z.number(),
  smtpSecure: z.boolean(),
  hint: z.string().nullable(),
});
export type DetectedMailboxDto = z.infer<typeof detectedMailboxSchema>;

export const rpcContract = defineRpcContract({
  state_get: {
    input: z.null(),
    output: z.object({
      oauthConfigured: z.boolean(),
      keyStorageBackend: z.enum(["dpapi", "keychain", "secret-tool", "plain"]),
      osNotifications: z.boolean(),
      osNotificationSupported: z.boolean(),
      osNotificationLabel: z.string(),
      osNotificationHelperInstalled: z.boolean(),
      osNotificationButtonsReady: z.boolean(),
      osNotificationCanAutoInstall: z.boolean(),
      osNotificationInstallHint: z.string().nullable(),
      osNotificationPermissionIssue: z.string().nullable(),
      osNotificationPermissionFixSteps: z.string().nullable(),
      osNotificationCanOpenSettings: z.boolean(),
      aiLanguage: z.string(),
      autoUpdate: z.boolean(),
      pluginVersion: z.string(),
      syncing: z.boolean(),
      inboxTotal: z.number(),
      unreadTotal: z.number(),
      starredTotal: z.number(),
      starredUnreadTotal: z.number(),
      snoozedTotal: z.number(),
      snoozedUnreadTotal: z.number(),
      sentTotal: z.number(),
      draftsTotal: z.number(),
      archiveTotal: z.number(),
      archiveUnreadTotal: z.number(),
      trashTotal: z.number(),
      trashUnreadTotal: z.number(),
      rulesCount: z.number(),
      accounts: z.array(accountDtoSchema),
    }),
  },
  activity_logs_list: {
    input: z.object({ limit: z.number().int().min(1).max(500).optional() }).strict(),
    output: z.object({ entries: z.array(activityLogEntrySchema) }),
  },
  activity_logs_clear: {
    input: z.null(),
    output: z.object({ ok: z.literal(true) }),
  },
  config_save_oauth: {
    input: z
      .object({
        clientId: z.string().trim().min(10),
        clientSecret: z.string().trim().min(6),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  config_set_notifications: {
    input: z.object({ enabled: z.boolean() }).strict(),
    output: z.object({ enabled: z.boolean() }),
  },
  config_set_auto_update: {
    input: z.object({ enabled: z.boolean() }).strict(),
    output: z.object({ enabled: z.boolean() }),
  },
  config_check_update: {
    input: z.null(),
    output: z.object({
      status: z.enum(["skipped", "up_to_date", "pinned", "updating", "error"]),
      currentVersion: z.string(),
      latestVersion: z.string().nullable(),
      detail: z.string(),
    }),
  },
  config_install_notifications_helper: {
    input: z.null(),
    output: z.object({
      ok: z.boolean(),
      alreadyInstalled: z.boolean(),
      detail: z.string(),
      osNotificationHelperInstalled: z.boolean(),
      osNotificationButtonsReady: z.boolean(),
      osNotificationCanAutoInstall: z.boolean(),
      osNotificationLabel: z.string(),
      osNotificationInstallHint: z.string().nullable(),
      osNotificationPermissionIssue: z.string().nullable(),
      osNotificationPermissionFixSteps: z.string().nullable(),
      osNotificationCanOpenSettings: z.boolean(),
    }),
  },
  config_open_os_notification_settings: {
    input: z.null(),
    output: z.object({
      ok: z.boolean(),
      detail: z.string(),
    }),
  },
  config_set_ai_language: {
    input: z.object({ language: z.string().trim().min(2).max(20) }).strict(),
    output: z.object({ language: z.string() }),
  },
  account_connect: {
    input: z.null(),
    output: z.object({ authUrl: z.string() }),
  },
  oauth_cancel: {
    input: z.null(),
    output: z.object({ ok: z.literal(true) }),
  },
  account_connect_imap: {
    input: z
      .object({
        email: z.string().trim().email(),
        imapHost: z.string().trim().min(2),
        imapPort: z.number().int().min(1).max(65535),
        imapSecure: z.boolean(),
        imapUser: z.string().trim().min(1),
        imapPassword: z.string().min(1),
        smtpHost: z.string().trim(),
        smtpPort: z.number().int().min(0).max(65535),
        smtpSecure: z.boolean(),
        smtpUser: z.string().trim(),
        smtpPassword: z.string(),
      })
      .strict(),
    output: z.object({ email: z.string(), accountId: z.string() }),
  },
  mailboxes_detect: {
    input: z
      .object({
        emails: z.array(z.string().trim().min(3).max(254)).min(1).max(30),
      })
      .strict(),
    output: z.object({
      mailboxes: z.array(detectedMailboxSchema),
    }),
  },
  account_disconnect: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({ removed: z.boolean() }),
  },
  account_set_notify: {
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }).strict(),
    output: z.object({ id: z.string(), enabled: z.boolean() }),
  },
  account_set_sync_interval: {
    input: z
      .object({
        id: z.string().min(1),
        minutes: z.number().int().min(0).max(1440),
      })
      .strict(),
    output: z.object({ id: z.string(), minutes: z.number() }),
  },
  account_set_signature: {
    input: z
      .object({ id: z.string().min(1), signature: z.string().max(4000) })
      .strict(),
    output: z.object({ id: z.string(), signature: z.string() }),
  },
  sync_now: {
    input: z.object({ accountId: z.string().optional() }).strict(),
    output: z.object({
      synced: z.number(),
      newlyArrived: z.number(),
      errors: z.array(
        z.object({
          accountId: z.string(),
          email: z.string(),
          error: z.string(),
        }),
      ),
    }),
  },
  messages_list: {
    input: z
      .object({
        accountId: z.string().optional(),
        query: z.string().optional(),
        onlyUnread: z.boolean().optional(),
        folder: z
          .enum(["inbox", "important", "snoozed", "sent", "archive", "trash"])
          .optional(),
        limit: z.number().int().min(1).max(2000).optional(),
      })
      .strict(),
    output: z.object({
      messages: z.array(messageSummarySchema),
      unreadTotal: z.number(),
    }),
  },
  messages_search_server: {
    input: z
      .object({
        accountId: z.string().optional(),
        query: z.string().trim().min(1),
      })
      .strict(),
    output: z.object({
      messages: z.array(messageSummarySchema),
    }),
  },
  folder_sync: {
    input: z
      .object({
        folder: z.enum(["trash", "archive"]),
        accountId: z.string().optional(),
      })
      .strict(),
    output: z.object({ fetched: z.number() }),
  },
  trash_empty: {
    input: z.object({ accountId: z.string().optional() }).strict(),
    output: z.object({ deleted: z.number() }),
  },
  message_set_starred: {
    input: z.object({ id: z.string().min(1), starred: z.boolean() }).strict(),
    output: z.object({ id: z.string(), starred: z.boolean() }),
  },
  message_set_unread: {
    input: z.object({ id: z.string().min(1), unread: z.boolean() }).strict(),
    output: z.object({ id: z.string(), unread: z.boolean() }),
  },
  message_snooze: {
    input: z
      .object({ id: z.string().min(1), untilMs: z.number().int().positive().nullable() })
      .strict(),
    output: z.object({ id: z.string(), untilMs: z.number().nullable() }),
  },
  message_restore: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({ id: z.string(), restored: z.boolean() }),
  },
  message_unsubscribe: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({
      status: z.enum([
        "one-click-sent",
        "web-link-only",
        "mailto-only",
        "none",
        "failed",
      ]),
      url: z.string().nullable(),
      mailto: z.string().nullable(),
      detail: z.string().nullable(),
      httpStatus: z.number().int().nullable().optional(),
    }),
  },
  messages_bulk_action: {
    input: z
      .object({
        ids: z.array(z.string().min(1)).min(1).max(2000),
        action: z.enum([
          "read",
          "unread",
          "archive",
          "trash",
          "inbox",
          "star",
          "snooze",
        ]),
        untilMs: z.number().int().positive().optional(),
      })
      .strict(),
    output: z.object({ processed: z.number() }),
  },
  ai_assist: {
    input: z
      .object({
        messageId: z.string().min(1),
        mode: z.enum(["summarize", "draft_reply"]),
        instruction: z.string().max(1000).optional(),
      })
      .strict(),
    output: z.object({ text: z.string() }),
  },
  drafts_list: {
    input: z.object({ accountId: z.string().optional() }).strict(),
    output: z.object({ drafts: z.array(draftDtoSchema) }),
  },
  draft_save: {
    input: z
      .object({
        id: z.string().max(128).optional(),
        accountId: z.string().min(1).max(128),
        to: z.string().max(4000),
        cc: z.string().max(4000),
        bcc: z.string().max(4000).optional(),
        subject: z.string().max(1000),
        text: z.string().max(500_000),
        attachments: z
          .array(draftAttachmentSchema)
          .max(10)
          .refine(
            (atts) =>
              atts.reduce((sum, a) => sum + a.contentBase64.length, 0) <=
              35_000_000,
            { message: "Total attachment size exceeds 25 MB limit." },
          )
          .optional(),
        replyToMessageId: z.string().max(256).nullable().optional(),
      })
      .strict(),
    output: z.object({ id: z.string() }),
  },
  draft_delete: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({ removed: z.boolean() }),
  },
  message_get: {
    input: z
      .object({
        id: z.string().min(1),
        markRead: z.boolean().optional(),
      })
      .strict(),
    output: messageDetailSchema,
  },
  message_raw: {
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({
      raw: z.string(),
      size: z.number(),
      filename: z.string(),
    }),
  },
  message_action: {
    input: z
      .object({
        id: z.string().min(1),
        action: z.enum(["trash", "archive", "unimportant", "spam"]),
        matchType: z
          .enum(["list_id", "sender", "sender_subject", "domain"])
          .optional(),
      })
      .strict(),
    output: actionResultSchema,
  },
  message_send: {
    input: z
      .object({
        accountId: z.string().min(1),
        to: z.string().trim().min(3),
        cc: z.string().optional(),
        bcc: z.string().optional(),
        subject: z.string().trim().min(1),
        text: z.string().trim().min(1),
        replyToMessageId: z.string().optional(),
        draftId: z.string().optional(),
        attachments: z
          .array(
            z.object({
              filename: z.string().min(1).max(255),
              mimeType: z.string().max(200),
              contentBase64: z.string().max(16_000_000),
            }),
          )
          .max(10)
          .refine(
            (atts) =>
              atts.reduce((sum, a) => sum + a.contentBase64.length, 0) <=
              35_000_000,
            { message: "Total attachment size exceeds 25 MB limit." },
          )
          .optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true), sentId: z.string() }),
  },
  action_undo: {
    input: z.object({ undoId: z.string().min(1) }).strict(),
    output: z.object({ restoredCount: z.number(), summary: z.string() }),
  },
  rules_list: {
    input: z.object({ accountId: z.string().optional() }).strict(),
    output: z.object({ rules: z.array(ruleDtoSchema) }),
  },
  rules_sync_gmail: {
    input: z.object({ accountId: z.string().optional() }).strict(),
    output: z.object({
      imported: z.number(),
      pruned: z.number(),
      checkedAccounts: z.number(),
    }),
  },
  rule_delete: {
    input: z.object({ id: z.number().int().positive() }).strict(),
    output: z.object({ removed: z.boolean() }),
  },
  toast_test: {
    input: z.null(),
    output: z.object({ sent: z.boolean(), detail: z.string() }),
  },
  pending_open_consume: {
    input: z.null(),
    output: z.object({ messageId: z.string().nullable() }),
  },
});

export const EMAIL_CHANGED = "email:changed";
export const EMAIL_OPEN = "email:open";
