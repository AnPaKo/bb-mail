import type Database from "better-sqlite3";

export const ACCOUNT_COLORS = [
  "#3b82f6", // blue
  "#10b981", // emerald
  "#f59e0b", // amber
  "#ec4899", // pink
  "#8b5cf6", // violet
  "#06b6d4", // cyan
  "#ef4444", // red
  "#84cc16", // lime
] as const;

export type AccountProvider = "gmail_oauth" | "imap_smtp";

export interface AccountRow {
  id: string;
  email: string;
  color: string;
  display_name: string;
  provider: AccountProvider;
  access_token_enc: string;
  refresh_token_enc: string;
  token_expires_at: number;
  oauth_client_id: string | null;
  oauth_client_secret_enc: string | null;
  history_id: string | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_secure: number | null;
  imap_user: string | null;
  imap_pass_enc: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number | null;
  smtp_user: string | null;
  smtp_pass_enc: string | null;
  imap_uid_validity: number | null;
  imap_last_uid: number | null;
  notify_enabled: number;
  sync_interval_min: number;
  signature: string;
  last_sync_at: number | null;
  last_error: string | null;
  created_at: number;
}

export interface AttachmentMeta {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface MessageRow {
  id: string;
  account_id: string;
  gmail_id: string;
  thread_id: string;
  from_name: string;
  from_email: string;
  to_addr: string;
  cc_addr: string;
  reply_to?: string;
  subject: string;
  snippet: string;
  date_ms: number;
  is_unread: number;
  in_inbox: number;
  in_sent: number;
  in_trash: number;
  in_spam?: number;
  is_starred: number;
  snoozed_until: number | null;
  labels_json: string;
  list_id: string | null;
  list_unsubscribe: string | null;
  list_unsubscribe_post: string | null;
  has_attachments: number;
  body_html: string | null;
  body_text: string | null;
  attachments_json: string;
  rfc_message_id: string | null;
  references_header: string | null;
  imap_uid: number | null;
  imap_mailbox?: string | null;
  synced_at: number;
}

export type RuleMatchType = "list_id" | "sender" | "sender_subject" | "domain";

export interface RuleRow {
  id: number;
  account_id: string;
  kind: "unimportant" | "spam";
  match_type: RuleMatchType;
  match_value: string;
  subject_pattern: string | null;
  gmail_query: string;
  gmail_filter_id: string | null;
  description: string;
  hit_count: number;
  created_at: number;
}

export interface UndoRow {
  id: string;
  account_id: string;
  action: "trash" | "archive" | "unimportant" | "spam";
  message_ids_json: string;
  rule_id: number | null;
  gmail_filter_id: string | null;
  created_at: number;
}

export interface DraftRow {
  id: string;
  account_id: string;
  to_addr: string;
  cc_addr: string;
  bcc_addr?: string;
  subject: string;
  body_text: string;
  attachments_json?: string;
  reply_to_message_id: string | null;
  updated_at: number;
}

export const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    display_name TEXT NOT NULL,
    access_token_enc TEXT NOT NULL,
    refresh_token_enc TEXT NOT NULL,
    token_expires_at INTEGER NOT NULL,
    history_id TEXT,
    last_sync_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    gmail_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    from_name TEXT NOT NULL DEFAULT '',
    from_email TEXT NOT NULL DEFAULT '',
    to_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    date_ms INTEGER NOT NULL DEFAULT 0,
    is_unread INTEGER NOT NULL DEFAULT 1,
    in_inbox INTEGER NOT NULL DEFAULT 1,
    labels_json TEXT NOT NULL DEFAULT '[]',
    list_id TEXT,
    list_unsubscribe TEXT,
    list_unsubscribe_post TEXT,
    has_attachments INTEGER NOT NULL DEFAULT 0,
    body_html TEXT,
    body_text TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    synced_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_inbox_date ON messages(in_inbox, date_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_account ON messages(account_id, gmail_id)`,
  `CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    match_type TEXT NOT NULL,
    match_value TEXT NOT NULL,
    subject_pattern TEXT,
    gmail_query TEXT NOT NULL,
    gmail_filter_id TEXT,
    description TEXT NOT NULL DEFAULT '',
    hit_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rules_account ON rules(account_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS undo_log (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    action TEXT NOT NULL,
    message_ids_json TEXT NOT NULL,
    rule_id INTEGER,
    gmail_filter_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  // Migration 7+: Universal IMAP/SMTP & Reply headers (append-only)
  `ALTER TABLE accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'gmail_oauth'`,
  `ALTER TABLE accounts ADD COLUMN imap_host TEXT`,
  `ALTER TABLE accounts ADD COLUMN imap_port INTEGER`,
  `ALTER TABLE accounts ADD COLUMN imap_secure INTEGER`,
  `ALTER TABLE accounts ADD COLUMN imap_user TEXT`,
  `ALTER TABLE accounts ADD COLUMN imap_pass_enc TEXT`,
  `ALTER TABLE accounts ADD COLUMN smtp_host TEXT`,
  `ALTER TABLE accounts ADD COLUMN smtp_port INTEGER`,
  `ALTER TABLE accounts ADD COLUMN smtp_secure INTEGER`,
  `ALTER TABLE accounts ADD COLUMN smtp_user TEXT`,
  `ALTER TABLE accounts ADD COLUMN smtp_pass_enc TEXT`,
  `ALTER TABLE accounts ADD COLUMN imap_uid_validity INTEGER`,
  `ALTER TABLE accounts ADD COLUMN imap_last_uid INTEGER`,
  `ALTER TABLE messages ADD COLUMN rfc_message_id TEXT`,
  `ALTER TABLE messages ADD COLUMN references_header TEXT`,
  `ALTER TABLE messages ADD COLUMN imap_uid INTEGER`,
  `ALTER TABLE accounts ADD COLUMN notify_enabled INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE accounts ADD COLUMN sync_interval_min INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE accounts ADD COLUMN signature TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE messages ADD COLUMN is_starred INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_messages_starred_date ON messages(is_starred, date_ms DESC)`,
  `CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    to_addr TEXT NOT NULL DEFAULT '',
    cc_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    reply_to_message_id TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `ALTER TABLE messages ADD COLUMN in_sent INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_messages_sent_date ON messages(in_sent, date_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(account_id, thread_id, date_ms ASC)`,
  `ALTER TABLE messages ADD COLUMN in_trash INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE messages ADD COLUMN snoozed_until INTEGER`,
  `ALTER TABLE messages ADD COLUMN cc_addr TEXT NOT NULL DEFAULT ''`,
  `CREATE INDEX IF NOT EXISTS idx_messages_trash_date ON messages(in_trash, date_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_snooze ON messages(snoozed_until)`,
  `ALTER TABLE accounts ADD COLUMN oauth_client_id TEXT`,
  `ALTER TABLE accounts ADD COLUMN oauth_client_secret_enc TEXT`,
  // Wave 2A append-only migrations: IMAP mailbox tracking, Reply-To, Spam flag, BCC drafts, replay nonces, covering indexes, FTS5
  `ALTER TABLE messages ADD COLUMN imap_mailbox TEXT`,
  `ALTER TABLE messages ADD COLUMN reply_to TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE messages ADD COLUMN in_spam INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE drafts ADD COLUMN bcc_addr TEXT NOT NULL DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS used_toast_nonces (
    nonce TEXT PRIMARY KEY,
    exp INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_folder_counts ON messages(account_id, in_inbox, in_trash, in_sent, in_spam, is_unread, is_starred, snoozed_until)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_acc_inbox_date ON messages(account_id, in_inbox, in_trash, date_ms DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_drafts_account_updated ON drafts(account_id, updated_at DESC)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    subject, from_name, from_email, to_addr, snippet, body_text,
    content='messages', content_rowid='rowid'
  )`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES (new.rowid, new.subject, new.from_name, new.from_email, new.to_addr, new.snippet, COALESCE(new.body_text, ''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_email, old.to_addr, old.snippet, COALESCE(old.body_text, ''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_email, old.to_addr, old.snippet, COALESCE(old.body_text, ''));
    INSERT INTO messages_fts(rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES (new.rowid, new.subject, new.from_name, new.from_email, new.to_addr, new.snippet, COALESCE(new.body_text, ''));
  END`,
  `INSERT INTO messages_fts(messages_fts) VALUES('rebuild')`,
  // Narrow FTS5 UPDATE trigger to searchable text columns so flag toggles (read/star/archive) don't re-index bodies
  `DROP TRIGGER IF EXISTS messages_fts_au`,
  `CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF subject, from_name, from_email, to_addr, snippet, body_text ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES('delete', old.rowid, old.subject, old.from_name, old.from_email, old.to_addr, old.snippet, COALESCE(old.body_text, ''));
    INSERT INTO messages_fts(rowid, subject, from_name, from_email, to_addr, snippet, body_text)
    VALUES(new.rowid, new.subject, new.from_name, new.from_email, new.to_addr, new.snippet, COALESCE(new.body_text, ''));
  END`,
  // Wave 3 append-only migrations: RFC Message-ID & IMAP UID lookup indexes + draft/duplicate cleanup
  `CREATE INDEX IF NOT EXISTS idx_messages_rfc_msg_id ON messages(account_id, rfc_message_id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_imap_uid ON messages(account_id, imap_uid)`,
  `DELETE FROM messages WHERE labels_json LIKE '%"DRAFT"%' OR labels_json LIKE '%"CHAT"%'`,
  `DELETE FROM messages WHERE rowid IN (
    SELECT rowid FROM (
      SELECT rowid,
        ROW_NUMBER() OVER (
          PARTITION BY account_id, lower(trim(rfc_message_id))
          ORDER BY in_inbox DESC, synced_at DESC, date_ms DESC, id DESC
        ) AS rn
      FROM messages
      WHERE rfc_message_id IS NOT NULL AND trim(rfc_message_id) != ''
    ) WHERE rn > 1
  )`,
  `ALTER TABLE drafts ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'`,
];

export const initPragmas = (db: Database.Database): void => {
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
};

export const listAccounts = (db: Database.Database): AccountRow[] =>
  db
    .prepare("SELECT * FROM accounts ORDER BY created_at ASC")
    .all() as AccountRow[];

export const getAccount = (
  db: Database.Database,
  id: string,
): AccountRow | undefined =>
  db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as
    | AccountRow
    | undefined;

export const getAccountByEmail = (
  db: Database.Database,
  email: string,
): AccountRow | undefined =>
  db
    .prepare("SELECT * FROM accounts WHERE lower(email) = lower(?)")
    .get(email) as AccountRow | undefined;

export const upsertAccount = (
  db: Database.Database,
  acc: {
    id: string;
    email: string;
    color: string;
    display_name: string;
    provider?: AccountProvider;
    access_token_enc: string;
    refresh_token_enc: string;
    token_expires_at: number;
    oauth_client_id?: string | null;
    oauth_client_secret_enc?: string | null;
    history_id?: string | null;
    imap_host?: string | null;
    imap_port?: number | null;
    imap_secure?: number | null;
    imap_user?: string | null;
    imap_pass_enc?: string | null;
    smtp_host?: string | null;
    smtp_port?: number | null;
    smtp_secure?: number | null;
    smtp_user?: string | null;
    smtp_pass_enc?: string | null;
    imap_uid_validity?: number | null;
    imap_last_uid?: number | null;
    last_sync_at?: number | null;
    last_error?: string | null;
    created_at: number;
  },
): void => {
  const nextProvider = acc.provider ?? "gmail_oauth";
  const existing = getAccountByEmail(db, acc.email);
  if (existing && existing.provider !== nextProvider) {
    // Switching provider on the same mailbox: purge old provider's cached messages to prevent ID collisions/duplication
    db.prepare("DELETE FROM messages WHERE account_id = ?").run(existing.id);
  }
  db.prepare(
    `INSERT INTO accounts (
      id, email, color, display_name, provider,
      access_token_enc, refresh_token_enc, token_expires_at,
      oauth_client_id, oauth_client_secret_enc, history_id,
      imap_host, imap_port, imap_secure, imap_user, imap_pass_enc,
      smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc,
      imap_uid_validity, imap_last_uid,
      last_sync_at, last_error, created_at
    ) VALUES (
      @id, @email, @color, @display_name, @provider,
      @access_token_enc, @refresh_token_enc, @token_expires_at,
      @oauth_client_id, @oauth_client_secret_enc, @history_id,
      @imap_host, @imap_port, @imap_secure, @imap_user, @imap_pass_enc,
      @smtp_host, @smtp_port, @smtp_secure, @smtp_user, @smtp_pass_enc,
      @imap_uid_validity, @imap_last_uid,
      @last_sync_at, @last_error, @created_at
    )
    ON CONFLICT(email) DO UPDATE SET
      display_name = excluded.display_name,
      provider = excluded.provider,
      access_token_enc = excluded.access_token_enc,
      refresh_token_enc = excluded.refresh_token_enc,
      token_expires_at = excluded.token_expires_at,
      oauth_client_id = COALESCE(excluded.oauth_client_id, accounts.oauth_client_id),
      oauth_client_secret_enc = COALESCE(excluded.oauth_client_secret_enc, accounts.oauth_client_secret_enc),
      history_id = CASE WHEN accounts.provider != excluded.provider THEN NULL ELSE COALESCE(excluded.history_id, accounts.history_id) END,
      imap_host = excluded.imap_host,
      imap_port = excluded.imap_port,
      imap_secure = excluded.imap_secure,
      imap_user = excluded.imap_user,
      imap_pass_enc = excluded.imap_pass_enc,
      smtp_host = excluded.smtp_host,
      smtp_port = excluded.smtp_port,
      smtp_secure = excluded.smtp_secure,
      smtp_user = excluded.smtp_user,
      smtp_pass_enc = excluded.smtp_pass_enc,
      imap_uid_validity = CASE WHEN accounts.provider != excluded.provider THEN NULL ELSE COALESCE(excluded.imap_uid_validity, accounts.imap_uid_validity) END,
      imap_last_uid = CASE WHEN accounts.provider != excluded.provider THEN NULL ELSE COALESCE(excluded.imap_last_uid, accounts.imap_last_uid) END,
      last_error = NULL`,
  ).run({
    ...acc,
    provider: acc.provider ?? "gmail_oauth",
    oauth_client_id: acc.oauth_client_id ?? null,
    oauth_client_secret_enc: acc.oauth_client_secret_enc ?? null,
    history_id: acc.history_id ?? null,
    imap_host: acc.imap_host ?? null,
    imap_port: acc.imap_port ?? null,
    imap_secure: acc.imap_secure ?? null,
    imap_user: acc.imap_user ?? null,
    imap_pass_enc: acc.imap_pass_enc ?? null,
    smtp_host: acc.smtp_host ?? null,
    smtp_port: acc.smtp_port ?? null,
    smtp_secure: acc.smtp_secure ?? null,
    smtp_user: acc.smtp_user ?? null,
    smtp_pass_enc: acc.smtp_pass_enc ?? null,
    imap_uid_validity: acc.imap_uid_validity ?? null,
    imap_last_uid: acc.imap_last_uid ?? null,
    last_sync_at: acc.last_sync_at ?? null,
    last_error: acc.last_error ?? null,
  });
};

export const deleteAccount = (db: Database.Database, id: string): boolean => {
  const res = db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
  return res.changes > 0;
};

export const upsertMessage = (db: Database.Database, msg: MessageRow): void => {
  db.prepare(
    `INSERT INTO messages (
      id, account_id, gmail_id, thread_id, from_name, from_email, to_addr, cc_addr, reply_to,
      subject, snippet, date_ms, is_unread, in_inbox, in_sent, in_trash, in_spam, is_starred, snoozed_until,
      labels_json, list_id, list_unsubscribe, list_unsubscribe_post, has_attachments,
      body_html, body_text, attachments_json, rfc_message_id, references_header, imap_uid, imap_mailbox, synced_at
    ) VALUES (
      @id, @account_id, @gmail_id, @thread_id, @from_name, @from_email, @to_addr, @cc_addr, @reply_to,
      @subject, @snippet, @date_ms, @is_unread, @in_inbox, @in_sent, @in_trash, @in_spam, @is_starred, @snoozed_until,
      @labels_json, @list_id, @list_unsubscribe, @list_unsubscribe_post, @has_attachments,
      @body_html, @body_text, @attachments_json, @rfc_message_id, @references_header, @imap_uid, @imap_mailbox, @synced_at
    )
    ON CONFLICT(id) DO UPDATE SET
      from_name = excluded.from_name,
      from_email = excluded.from_email,
      to_addr = excluded.to_addr,
      cc_addr = COALESCE(NULLIF(excluded.cc_addr, ''), messages.cc_addr),
      reply_to = COALESCE(NULLIF(excluded.reply_to, ''), messages.reply_to),
      subject = excluded.subject,
      snippet = excluded.snippet,
      date_ms = excluded.date_ms,
      is_unread = excluded.is_unread,
      in_inbox = excluded.in_inbox,
      in_sent = excluded.in_sent,
      in_trash = excluded.in_trash,
      in_spam = excluded.in_spam,
      is_starred = excluded.is_starred,
      snoozed_until = CASE WHEN excluded.in_inbox = 1 OR excluded.in_trash = 1 THEN NULL ELSE messages.snoozed_until END,
      labels_json = excluded.labels_json,
      list_id = excluded.list_id,
      list_unsubscribe = excluded.list_unsubscribe,
      list_unsubscribe_post = excluded.list_unsubscribe_post,
      has_attachments = excluded.has_attachments,
      body_html = COALESCE(excluded.body_html, messages.body_html),
      body_text = COALESCE(excluded.body_text, messages.body_text),
      attachments_json = excluded.attachments_json,
      rfc_message_id = COALESCE(excluded.rfc_message_id, messages.rfc_message_id),
      references_header = COALESCE(excluded.references_header, messages.references_header),
      imap_uid = COALESCE(excluded.imap_uid, messages.imap_uid),
      imap_mailbox = COALESCE(excluded.imap_mailbox, messages.imap_mailbox),
      synced_at = excluded.synced_at`,
  ).run({
    ...msg,
    reply_to: msg.reply_to ?? "",
    in_spam: msg.in_spam ?? 0,
    imap_mailbox: msg.imap_mailbox ?? null,
  });
};

export type MailFolder =
  | "inbox"
  | "important"
  | "snoozed"
  | "sent"
  | "archive"
  | "trash";

const SUMMARY_COLUMNS = `
  m.id, m.account_id, m.gmail_id, m.thread_id, m.from_name, m.from_email, m.to_addr, m.cc_addr, m.reply_to,
  m.subject, m.snippet, m.date_ms, m.is_unread, m.in_inbox, m.in_sent, m.in_trash, m.in_spam, m.is_starred,
  m.snoozed_until, '[]' AS labels_json, m.list_id, m.list_unsubscribe, m.list_unsubscribe_post, m.has_attachments,
  NULL AS body_html, NULL AS body_text, '[]' AS attachments_json, m.rfc_message_id, m.references_header,
  m.imap_uid, m.imap_mailbox, m.synced_at
`;

const escapeSqlLike = (s: string): string =>
  s.replace(/[\\%_]/g, (ch) => `\\${ch}`);

const buildFtsMatchQuery = (raw: string): string | null => {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["'*^()]/g, ""))
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;
  // Require alphanumeric/Unicode word chars for FTS5 prefix search; fall back to LIKE for symbols/emails
  if (tokens.some((t) => /[@.:/\\+-]/.test(t))) return null;
  return tokens.map((t) => `"${t}"*`).join(" AND ");
};

const SUMMARY_GROUPED_OUTER_COLUMNS = `
  id, account_id, gmail_id, thread_id, from_name, from_email, to_addr, cc_addr, reply_to,
  subject, snippet, date_ms, is_unread, in_inbox, in_sent, in_trash, in_spam, is_starred,
  snoozed_until, labels_json, list_id, list_unsubscribe, list_unsubscribe_post, has_attachments,
  body_html, body_text, attachments_json, rfc_message_id, references_header,
  imap_uid, imap_mailbox, synced_at
`;

const buildThreadGroupedSelect = (
  fromAndWhereSql: string,
): string => `
  WITH filtered AS (
    SELECT ${SUMMARY_COLUMNS},
      COALESCE(NULLIF(m.thread_id, ''), m.id) AS _tkey
    ${fromAndWhereSql}
  ),
  ranked AS (
    SELECT
      id, account_id, gmail_id, thread_id, from_name, from_email, to_addr, cc_addr, reply_to,
      subject, snippet, date_ms,
      MAX(is_unread) OVER (PARTITION BY account_id, _tkey) AS is_unread,
      in_inbox, in_sent, in_trash, in_spam,
      MAX(is_starred) OVER (PARTITION BY account_id, _tkey) AS is_starred,
      snoozed_until, labels_json, list_id, list_unsubscribe, list_unsubscribe_post,
      MAX(has_attachments) OVER (PARTITION BY account_id, _tkey) AS has_attachments,
      body_html, body_text, attachments_json, rfc_message_id, references_header,
      imap_uid, imap_mailbox, synced_at,
      ROW_NUMBER() OVER (PARTITION BY account_id, _tkey ORDER BY date_ms DESC, id DESC) AS _rn
    FROM filtered
  )
  SELECT ${SUMMARY_GROUPED_OUTER_COLUMNS}
  FROM ranked
  WHERE _rn = 1
  ORDER BY date_ms DESC, id DESC
  LIMIT ?
`;

export const listInboxMessages = (
  db: Database.Database,
  opts: {
    accountId?: string;
    query?: string;
    limit?: number;
    onlyUnread?: boolean;
    folder?: MailFolder;
    groupByThread?: boolean;
  },
): MessageRow[] => {
  const groupByThread = opts.groupByThread !== false;
  const folderCond =
    opts.folder === "important"
      ? "m.is_starred = 1 AND m.in_trash = 0 AND m.in_spam = 0"
      : opts.folder === "snoozed"
        ? "m.snoozed_until IS NOT NULL AND m.snoozed_until > 0 AND m.in_trash = 0 AND m.in_spam = 0"
        : opts.folder === "sent"
          ? "m.in_sent = 1 AND m.in_trash = 0"
          : opts.folder === "trash"
            ? "m.in_trash = 1"
            : opts.folder === "archive"
              ? "m.in_inbox = 0 AND m.in_trash = 0 AND m.in_sent = 0 AND m.in_spam = 0 AND (m.snoozed_until IS NULL OR m.snoozed_until = 0)"
              : "m.in_inbox = 1 AND m.in_trash = 0 AND m.in_spam = 0 AND (m.snoozed_until IS NULL OR m.snoozed_until = 0)";

  const where: string[] = [folderCond];
  const params: unknown[] = [];
  if (opts.accountId) {
    where.push("m.account_id = ?");
    params.push(opts.accountId);
  }
  if (opts.onlyUnread) {
    where.push("m.is_unread = 1");
  }

  let joinFts = "";
  const trimmedQuery = opts.query?.trim() ?? "";
  if (trimmedQuery !== "") {
    const ftsQuery = buildFtsMatchQuery(trimmedQuery);
    if (ftsQuery) {
      joinFts = "JOIN messages_fts fts ON fts.rowid = m.rowid";
      where.push("messages_fts MATCH ?");
      params.push(ftsQuery);
    } else {
      const q = `%${escapeSqlLike(trimmedQuery.toLowerCase())}%`;
      where.push(
        "(lower(m.subject) LIKE ? ESCAPE '\\' OR lower(m.from_name) LIKE ? ESCAPE '\\' OR lower(m.from_email) LIKE ? ESCAPE '\\' OR lower(m.to_addr) LIKE ? ESCAPE '\\' OR lower(m.snippet) LIKE ? ESCAPE '\\')",
      );
      params.push(q, q, q, q, q);
    }
  }

  const limit = Math.min(Math.max(opts.limit ?? 1000, 1), 2000);
  params.push(limit);

  const fromWhere = `FROM messages m ${joinFts} WHERE ${where.join(" AND ")}`;
  const sql = groupByThread
    ? buildThreadGroupedSelect(fromWhere)
    : `SELECT ${SUMMARY_COLUMNS} ${fromWhere} ORDER BY m.date_ms DESC, m.id DESC LIMIT ?`;

  try {
    return db.prepare(sql).all(...params) as MessageRow[];
  } catch (err) {
    // Only fall back to escaped LIKE if FTS5 query syntax rejected an unusual token
    if (!joinFts) throw err;
    if (!trimmedQuery) return [];
    const likeWhere: string[] = [folderCond];
    const likeParams: unknown[] = [];
    if (opts.accountId) {
      likeWhere.push("m.account_id = ?");
      likeParams.push(opts.accountId);
    }
    if (opts.onlyUnread) {
      likeWhere.push("m.is_unread = 1");
    }
    const q = `%${escapeSqlLike(trimmedQuery.toLowerCase())}%`;
    likeWhere.push(
      "(lower(m.subject) LIKE ? ESCAPE '\\' OR lower(m.from_name) LIKE ? ESCAPE '\\' OR lower(m.from_email) LIKE ? ESCAPE '\\' OR lower(m.to_addr) LIKE ? ESCAPE '\\' OR lower(m.snippet) LIKE ? ESCAPE '\\')",
    );
    likeParams.push(q, q, q, q, q, limit);
    const likeFromWhere = `FROM messages m WHERE ${likeWhere.join(" AND ")}`;
    const likeSql = groupByThread
      ? buildThreadGroupedSelect(likeFromWhere)
      : `SELECT ${SUMMARY_COLUMNS} ${likeFromWhere} ORDER BY m.date_ms DESC, m.id DESC LIMIT ?`;
    return db.prepare(likeSql).all(...likeParams) as MessageRow[];
  }
};

export const searchLocalMessagesAllFolders = (
  db: Database.Database,
  query: string,
  accountId?: string,
  limit = 60,
): MessageRow[] => {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const ftsQuery = buildFtsMatchQuery(trimmed);
  const accFilter = accountId ? "AND m.account_id = ?" : "";

  if (ftsQuery) {
    try {
      const params: unknown[] = [ftsQuery];
      if (accountId) params.push(accountId);
      params.push(limit);
      return db
        .prepare(
          buildThreadGroupedSelect(
            `FROM messages m JOIN messages_fts fts ON fts.rowid = m.rowid WHERE m.in_trash = 0 AND m.in_spam = 0 AND messages_fts MATCH ? ${accFilter}`,
          ),
        )
        .all(...params) as MessageRow[];
    } catch {
      // fall through to escaped LIKE
    }
  }

  const q = `%${escapeSqlLike(trimmed.toLowerCase())}%`;
  const params: unknown[] = [q, q, q, q, q];
  if (accountId) params.push(accountId);
  params.push(limit);
  return db
    .prepare(
      buildThreadGroupedSelect(
        `FROM messages m WHERE m.in_trash = 0 AND m.in_spam = 0 AND (lower(m.subject) LIKE ? ESCAPE '\\' OR lower(m.from_name) LIKE ? ESCAPE '\\' OR lower(m.from_email) LIKE ? ESCAPE '\\' OR lower(m.to_addr) LIKE ? ESCAPE '\\' OR lower(m.snippet) LIKE ? ESCAPE '\\') ${accFilter}`,
      ),
    )
    .all(...params) as MessageRow[];
};

export const listDueSnoozed = (
  db: Database.Database,
  nowMs: number,
): MessageRow[] =>
  db
    .prepare(
      "SELECT * FROM messages WHERE snoozed_until IS NOT NULL AND snoozed_until > 0 AND snoozed_until <= ? AND in_trash = 0 AND in_spam = 0",
    )
    .all(nowMs) as MessageRow[];

export interface FolderCounts {
  inbox: number;
  unread: number;
  starred: number;
  starredUnread: number;
  snoozed: number;
  snoozedUnread: number;
  sent: number;
  drafts: number;
  archive: number;
  archiveUnread: number;
  trash: number;
  trashUnread: number;
}

export const emptyFolderCounts = (): FolderCounts => ({
  inbox: 0,
  unread: 0,
  starred: 0,
  starredUnread: 0,
  snoozed: 0,
  snoozedUnread: 0,
  sent: 0,
  drafts: 0,
  archive: 0,
  archiveUnread: 0,
  trash: 0,
  trashUnread: 0,
});

/**
 * Single source of truth for folder counts (total + unread) — exact same SQL predicates as listInboxMessages().
 * Uses covering index idx_messages_folder_counts so multi-MB HTML bodies are never scanned.
 */
export const countFoldersAll = (
  db: Database.Database,
): {
  totals: FolderCounts;
  byAccount: Record<string, FolderCounts>;
} => {
  const totals = emptyFolderCounts();
  const byAccount: Record<string, FolderCounts> = {};

  const msgRows = db
    .prepare(
      `SELECT
        account_id,
        COUNT(DISTINCT CASE WHEN in_inbox = 1 AND in_trash = 0 AND in_spam = 0 AND (snoozed_until IS NULL OR snoozed_until = 0) THEN COALESCE(NULLIF(thread_id, ''), id) END) as inbox,
        COUNT(DISTINCT CASE WHEN in_inbox = 1 AND in_trash = 0 AND in_spam = 0 AND is_unread = 1 AND (snoozed_until IS NULL OR snoozed_until = 0) THEN COALESCE(NULLIF(thread_id, ''), id) END) as unread,
        COUNT(DISTINCT CASE WHEN is_starred = 1 AND in_trash = 0 AND in_spam = 0 THEN COALESCE(NULLIF(thread_id, ''), id) END) as starred,
        COUNT(DISTINCT CASE WHEN is_starred = 1 AND in_trash = 0 AND in_spam = 0 AND is_unread = 1 THEN COALESCE(NULLIF(thread_id, ''), id) END) as starred_unread,
        COUNT(DISTINCT CASE WHEN snoozed_until IS NOT NULL AND snoozed_until > 0 AND in_trash = 0 AND in_spam = 0 THEN COALESCE(NULLIF(thread_id, ''), id) END) as snoozed,
        COUNT(DISTINCT CASE WHEN snoozed_until IS NOT NULL AND snoozed_until > 0 AND in_trash = 0 AND in_spam = 0 AND is_unread = 1 THEN COALESCE(NULLIF(thread_id, ''), id) END) as snoozed_unread,
        COUNT(DISTINCT CASE WHEN in_sent = 1 AND in_trash = 0 THEN COALESCE(NULLIF(thread_id, ''), id) END) as sent,
        COUNT(DISTINCT CASE WHEN in_inbox = 0 AND in_trash = 0 AND in_sent = 0 AND in_spam = 0 AND (snoozed_until IS NULL OR snoozed_until = 0) THEN COALESCE(NULLIF(thread_id, ''), id) END) as archive,
        COUNT(DISTINCT CASE WHEN in_inbox = 0 AND in_trash = 0 AND in_sent = 0 AND in_spam = 0 AND is_unread = 1 AND (snoozed_until IS NULL OR snoozed_until = 0) THEN COALESCE(NULLIF(thread_id, ''), id) END) as archive_unread,
        COUNT(DISTINCT CASE WHEN in_trash = 1 THEN COALESCE(NULLIF(thread_id, ''), id) END) as trash,
        COUNT(DISTINCT CASE WHEN in_trash = 1 AND is_unread = 1 THEN COALESCE(NULLIF(thread_id, ''), id) END) as trash_unread
      FROM messages
      GROUP BY account_id`,
    )
    .all() as Array<{
    account_id: string;
    inbox: number;
    unread: number;
    starred: number;
    starred_unread: number;
    snoozed: number;
    snoozed_unread: number;
    sent: number;
    archive: number;
    archive_unread: number;
    trash: number;
    trash_unread: number;
  }>;

  for (const r of msgRows) {
    const c: FolderCounts = {
      inbox: r.inbox ?? 0,
      unread: r.unread ?? 0,
      starred: r.starred ?? 0,
      starredUnread: r.starred_unread ?? 0,
      snoozed: r.snoozed ?? 0,
      snoozedUnread: r.snoozed_unread ?? 0,
      sent: r.sent ?? 0,
      drafts: 0,
      archive: r.archive ?? 0,
      archiveUnread: r.archive_unread ?? 0,
      trash: r.trash ?? 0,
      trashUnread: r.trash_unread ?? 0,
    };
    byAccount[r.account_id] = c;
    totals.inbox += c.inbox;
    totals.unread += c.unread;
    totals.starred += c.starred;
    totals.starredUnread += c.starredUnread;
    totals.snoozed += c.snoozed;
    totals.snoozedUnread += c.snoozedUnread;
    totals.sent += c.sent;
    totals.archive += c.archive;
    totals.archiveUnread += c.archiveUnread;
    totals.trash += c.trash;
    totals.trashUnread += c.trashUnread;
  }

  const draftRows = db
    .prepare("SELECT account_id, COUNT(*) as cnt FROM drafts GROUP BY account_id")
    .all() as Array<{ account_id: string; cnt: number }>;
  for (const d of draftRows) {
    const cur = byAccount[d.account_id] ?? emptyFolderCounts();
    cur.drafts = d.cnt ?? 0;
    byAccount[d.account_id] = cur;
    totals.drafts += cur.drafts;
  }

  return { totals, byAccount };
};

export const listThreadMessagesLocal = (
  db: Database.Database,
  accountId: string,
  threadId: string,
): MessageRow[] =>
  db
    .prepare(
      "SELECT * FROM messages WHERE account_id = ? AND thread_id = ? ORDER BY date_ms ASC",
    )
    .all(accountId, threadId) as MessageRow[];

/**
 * Counts messages per thread ONLY for the visible rows' (account_id, thread_id) pairs
 * using idx_messages_thread — avoids full-table GROUP BY scans on large mailboxes.
 */
export const countThreadMessagesForKeys = (
  db: Database.Database,
  rows: ReadonlyArray<Pick<MessageRow, "account_id" | "thread_id">>,
  includeTrash = false,
): Record<string, number> => {
  const out: Record<string, number> = {};
  if (rows.length === 0) return out;
  const byAccount = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.thread_id) continue;
    let set = byAccount.get(r.account_id);
    if (!set) {
      set = new Set<string>();
      byAccount.set(r.account_id, set);
    }
    set.add(r.thread_id);
  }
  const trashFilter = includeTrash ? "AND in_spam = 0" : "AND in_trash = 0 AND in_spam = 0";
  const chunkSize = 400;
  for (const [accountId, threadSet] of byAccount) {
    const tids = Array.from(threadSet);
    for (let i = 0; i < tids.length; i += chunkSize) {
      const chunk = tids.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const res = db
        .prepare(
          `SELECT thread_id, COUNT(*) as cnt FROM messages WHERE account_id = ? ${trashFilter} AND thread_id IN (${placeholders}) GROUP BY thread_id`,
        )
        .all(accountId, ...chunk) as Array<{ thread_id: string; cnt: number }>;
      for (const r of res) {
        out[`${accountId}:${r.thread_id}`] = r.cnt;
      }
    }
  }
  return out;
};

export type ThreadActionScope =
  | "archive"
  | "trash"
  | "inbox"
  | "snooze"
  | "read"
  | "unread"
  | "star"
  | "unstar";

/**
 * Expands thread representative card(s) to all sibling messages of the same thread in the
 * matching folder state so archiving/trashing/restoring/snoozing a collapsed thread card
 * moves the whole thread cleanly instead of splitting it across two folders.
 */
export const expandThreadMessagesForAction = (
  db: Database.Database,
  rows: ReadonlyArray<MessageRow>,
  scope: ThreadActionScope,
): MessageRow[] => {
  const byId = new Map<string, MessageRow>();
  for (const r of rows) {
    byId.set(r.id, r);
  }
  if (scope === "unread" || scope === "star") {
    return Array.from(byId.values());
  }

  const visited = new Set<string>();
  for (const row of rows) {
    if (!row.thread_id) continue;
    const key = `${row.account_id}:${row.thread_id}:${row.in_trash}:${row.snoozed_until ? 1 : 0}`;
    if (visited.has(key)) continue;
    visited.add(key);

    let where = "";
    if (scope === "archive") {
      where = "in_inbox = 1 AND in_trash = 0 AND in_spam = 0";
    } else if (scope === "trash") {
      where = "in_trash = 0";
    } else if (scope === "snooze") {
      where =
        row.snoozed_until && row.snoozed_until > 0
          ? "snoozed_until IS NOT NULL AND snoozed_until > 0 AND in_trash = 0"
          : "in_inbox = 1 AND in_trash = 0 AND in_spam = 0";
    } else if (scope === "inbox") {
      if (row.in_trash === 1) {
        where = "in_trash = 1";
      } else if (row.snoozed_until && row.snoozed_until > 0) {
        where = "snoozed_until IS NOT NULL AND snoozed_until > 0 AND in_trash = 0";
      } else {
        where =
          "in_inbox = 0 AND in_trash = 0 AND in_sent = 0 AND in_spam = 0 AND (snoozed_until IS NULL OR snoozed_until = 0)";
      }
    } else if (scope === "read") {
      where = "is_unread = 1";
    } else if (scope === "unstar") {
      where = "is_starred = 1";
    }
    if (!where) continue;

    const siblings = db
      .prepare(
        `SELECT * FROM messages WHERE account_id = ? AND thread_id = ? AND ${where}`,
      )
      .all(row.account_id, row.thread_id) as MessageRow[];
    for (const s of siblings) {
      byId.set(s.id, s);
    }
  }
  return Array.from(byId.values());
};

export const findExistingImapMessage = (
  db: Database.Database,
  accountId: string,
  uid: number,
  rfcMessageId: string | null,
): MessageRow | undefined => {
  const byUid = db
    .prepare(
      "SELECT * FROM messages WHERE account_id = ? AND imap_uid = ? AND (imap_mailbox = 'INBOX' OR imap_mailbox IS NULL) LIMIT 1",
    )
    .get(accountId, uid) as MessageRow | undefined;
  if (byUid) return byUid;

  const trimmedRfc = rfcMessageId?.trim();
  if (trimmedRfc) {
    return db
      .prepare(
        "SELECT * FROM messages WHERE account_id = ? AND lower(trim(rfc_message_id)) = lower(?) ORDER BY in_inbox DESC, synced_at DESC LIMIT 1",
      )
      .get(accountId, trimmedRfc) as MessageRow | undefined;
  }
  return undefined;
};

export const listDrafts = (
  db: Database.Database,
  accountId?: string,
): DraftRow[] => {
  if (accountId) {
    return db
      .prepare(
        "SELECT * FROM drafts WHERE account_id = ? ORDER BY updated_at DESC",
      )
      .all(accountId) as DraftRow[];
  }
  return db
    .prepare("SELECT * FROM drafts ORDER BY updated_at DESC")
    .all() as DraftRow[];
};

export const upsertDraft = (db: Database.Database, draft: DraftRow): void => {
  db.prepare(
    `INSERT INTO drafts (
      id, account_id, to_addr, cc_addr, bcc_addr, subject, body_text, attachments_json, reply_to_message_id, updated_at
    ) VALUES (
      @id, @account_id, @to_addr, @cc_addr, @bcc_addr, @subject, @body_text, @attachments_json, @reply_to_message_id, @updated_at
    )
    ON CONFLICT(id) DO UPDATE SET
      account_id = excluded.account_id,
      to_addr = excluded.to_addr,
      cc_addr = excluded.cc_addr,
      bcc_addr = excluded.bcc_addr,
      subject = excluded.subject,
      body_text = excluded.body_text,
      attachments_json = excluded.attachments_json,
      reply_to_message_id = excluded.reply_to_message_id,
      updated_at = excluded.updated_at`,
  ).run({
    ...draft,
    bcc_addr: draft.bcc_addr ?? "",
    attachments_json: draft.attachments_json ?? "[]",
  });
};

export const deleteDraft = (db: Database.Database, id: string): boolean => {
  const res = db.prepare("DELETE FROM drafts WHERE id = ?").run(id);
  return res.changes > 0;
};

export const getMessage = (
  db: Database.Database,
  id: string,
): MessageRow | undefined =>
  db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as
    | MessageRow
    | undefined;

export const getMessagesByIds = (
  db: Database.Database,
  ids: string[],
): MessageRow[] => {
  const out: MessageRow[] = [];
  const chunkSize = 400;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(`SELECT * FROM messages WHERE id IN (${placeholders})`)
      .all(...chunk) as MessageRow[];
    out.push(...rows);
  }
  return out;
};

export const countUnreadInbox = (db: Database.Database): number => {
  const row = db
    .prepare(
      "SELECT COUNT(DISTINCT COALESCE(NULLIF(thread_id, ''), id)) as cnt FROM messages WHERE in_inbox = 1 AND in_trash = 0 AND in_spam = 0 AND is_unread = 1 AND (snoozed_until IS NULL OR snoozed_until = 0)",
    )
    .get() as { cnt: number };
  return row.cnt;
};

export const countRules = (db: Database.Database): number => {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM rules").get() as {
    cnt: number;
  };
  return row.cnt;
};

export const listRules = (
  db: Database.Database,
  accountId?: string,
): RuleRow[] => {
  if (accountId) {
    return db
      .prepare("SELECT * FROM rules WHERE account_id = ? ORDER BY created_at DESC")
      .all(accountId) as RuleRow[];
  }
  return db
    .prepare("SELECT * FROM rules ORDER BY created_at DESC")
    .all() as RuleRow[];
};

export const getRule = (
  db: Database.Database,
  id: number,
): RuleRow | undefined =>
  db.prepare("SELECT * FROM rules WHERE id = ?").get(id) as
    | RuleRow
    | undefined;

export const insertRule = (
  db: Database.Database,
  rule: Omit<RuleRow, "id">,
): number => {
  const res = db
    .prepare(
      `INSERT INTO rules (
        account_id, kind, match_type, match_value, subject_pattern,
        gmail_query, gmail_filter_id, description, hit_count, created_at
      ) VALUES (
        @account_id, @kind, @match_type, @match_value, @subject_pattern,
        @gmail_query, @gmail_filter_id, @description, @hit_count, @created_at
      )`,
    )
    .run(rule);
  return Number(res.lastInsertRowid);
};

export const deleteRuleRow = (db: Database.Database, id: number): boolean => {
  const res = db.prepare("DELETE FROM rules WHERE id = ?").run(id);
  return res.changes > 0;
};

export const insertUndo = (db: Database.Database, row: UndoRow): void => {
  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO undo_log (id, account_id, action, message_ids_json, rule_id, gmail_filter_id, created_at)
       VALUES (@id, @account_id, @action, @message_ids_json, @rule_id, @gmail_filter_id, @created_at)`,
    ).run(row);
    db.prepare(
      `DELETE FROM undo_log WHERE id NOT IN (SELECT id FROM undo_log ORDER BY created_at DESC LIMIT 50)`,
    ).run();
  });
  run();
};

export const getUndo = (
  db: Database.Database,
  id: string,
): UndoRow | undefined =>
  db.prepare("SELECT * FROM undo_log WHERE id = ?").get(id) as
    | UndoRow
    | undefined;

export const deleteUndo = (db: Database.Database, id: string): void => {
  db.prepare("DELETE FROM undo_log WHERE id = ?").run(id);
};
