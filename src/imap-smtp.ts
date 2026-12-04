import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type { TokenCrypto } from "./crypto.js";
import {
  ACCOUNT_COLORS,
  findExistingImapMessage,
  getAccountByEmail,
  listAccounts,
  listRules,
  upsertAccount,
  upsertMessage,
  type AccountRow,
  type AttachmentMeta,
  type MessageRow,
} from "./db.js";
import { SAFE_INLINE_IMAGE_MIMES } from "./gmail.js";
import { doesMessageMatchRule } from "./rule-matcher.js";

export interface ImapAccountInput {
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
}

const SAFE_MIME_RE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

const makeImapClient = (opts: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): ImapFlow => {
  const isLocal = opts.host === "127.0.0.1" || opts.host === "localhost";
  const client = new ImapFlow({
    host: opts.host,
    port: opts.port,
    secure: opts.secure,
    doSTARTTLS: !isLocal && !opts.secure ? true : undefined,
    auth: { user: opts.user, pass: opts.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    tls: isLocal ? { rejectUnauthorized: false } : undefined,
  });
  // Always attach an error listener so asynchronous TCP/TLS drops never crash the host process
  client.on("error", () => {});
  return client;
};

const makeSmtpTransport = (opts: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}) => {
  const isLocal = opts.host === "127.0.0.1" || opts.host === "localhost";
  return nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.secure,
    requireTLS: !isLocal && !opts.secure,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    auth: { user: opts.user, pass: opts.pass },
    tls: isLocal ? { rejectUnauthorized: false } : undefined,
  });
};

const getImapCreds = (crypto: TokenCrypto, account: AccountRow) => {
  if (
    !account.imap_host ||
    !account.imap_port ||
    !account.imap_user ||
    !account.imap_pass_enc
  ) {
    throw new Error(`IMAP is not configured for account ${account.id}`);
  }
  return {
    host: account.imap_host,
    port: account.imap_port,
    secure: account.imap_secure !== 0,
    user: account.imap_user,
    pass: crypto.decrypt(account.imap_pass_enc),
  };
};

const getSmtpCreds = (crypto: TokenCrypto, account: AccountRow) => {
  if (
    !account.smtp_host ||
    !account.smtp_port ||
    !account.smtp_user ||
    !account.smtp_pass_enc
  ) {
    throw new Error(`SMTP is not configured for account ${account.id}`);
  }
  return {
    host: account.smtp_host,
    port: account.smtp_port,
    secure: account.smtp_secure !== 0,
    user: account.smtp_user,
    pass: crypto.decrypt(account.smtp_pass_enc),
  };
};

export const testAndSaveImapAccount = async (
  db: Database.Database,
  crypto: TokenCrypto,
  input: ImapAccountInput,
): Promise<{ email: string; accountId: string }> => {
  const imap = makeImapClient({
    host: input.imapHost,
    port: input.imapPort,
    secure: input.imapSecure,
    user: input.imapUser,
    pass: input.imapPassword,
  });
  try {
    await imap.connect();
    await imap.logout();
  } catch (e) {
    throw new Error(
      `IMAP connection failed (${input.imapHost}:${input.imapPort}): ${String(e)}`,
      { cause: e },
    );
  } finally {
    imap.close();
  }

  if (input.smtpHost && input.smtpPort) {
    const transport = makeSmtpTransport({
      host: input.smtpHost,
      port: input.smtpPort,
      secure: input.smtpSecure,
      user: input.smtpUser || input.imapUser,
      pass: input.smtpPassword || input.imapPassword,
    });
    try {
      await transport.verify();
    } catch (e) {
      throw new Error(
        `SMTP connection failed (${input.smtpHost}:${input.smtpPort}): ${String(e)}`,
        { cause: e },
      );
    } finally {
      transport.close();
    }
  }

  const email = input.email.trim().toLowerCase();
  const existing = getAccountByEmail(db, email);
  const existingCount = listAccounts(db).length;
  const accountId = existing?.id ?? `acc_${randomBytes(6).toString("hex")}`;

  upsertAccount(db, {
    id: accountId,
    email,
    color: existing?.color ?? ACCOUNT_COLORS[existingCount % ACCOUNT_COLORS.length]!,
    display_name: email.split("@")[0] ?? email,
    provider: "imap_smtp",
    access_token_enc: "",
    refresh_token_enc: "",
    token_expires_at: 0,
    history_id: null,
    imap_host: input.imapHost.trim(),
    imap_port: input.imapPort,
    imap_secure: input.imapSecure ? 1 : 0,
    imap_user: input.imapUser.trim(),
    imap_pass_enc: crypto.encrypt(input.imapPassword),
    smtp_host: input.smtpHost.trim() || null,
    smtp_port: input.smtpPort || null,
    smtp_secure: input.smtpSecure ? 1 : 0,
    smtp_user: (input.smtpUser || input.imapUser).trim(),
    smtp_pass_enc: crypto.encrypt(input.smtpPassword || input.imapPassword),
    imap_uid_validity: existing?.imap_uid_validity ?? null,
    imap_last_uid: existing?.imap_last_uid ?? null,
    created_at: existing?.created_at ?? Date.now(),
  });

  return { email, accountId };
};

const resolveSpecialFolder = async (
  client: ImapFlow,
  kind: "trash" | "spam" | "archive" | "sent",
): Promise<string | null> => {
  const list = await client.list();
  const specialUseMap: Record<typeof kind, string[]> = {
    trash: ["\\Trash"],
    spam: ["\\Junk"],
    archive: ["\\Archive", "\\All"],
    sent: ["\\Sent"],
  };
  const nameHints: Record<typeof kind, RegExp> = {
    trash: /^(trash|deleted|корзина|удалённые|удаленные|deleted items|bin)$/i,
    spam: /^(spam|junk|спам|нежелательная почта|junk e-mail)$/i,
    archive: /^(archive|архив|all mail|вся почта)$/i,
    sent: /^(sent|sent items|sent mail|отправленные)$/i,
  };

  for (const box of list) {
    if (box.specialUse && specialUseMap[kind].includes(box.specialUse)) {
      return box.path;
    }
  }
  for (const box of list) {
    if (nameHints[kind].test(box.name) || nameHints[kind].test(box.path)) {
      return box.path;
    }
  }
  return null;
};

export const syncImapAccount = async (
  db: Database.Database,
  crypto: TokenCrypto,
  account: AccountRow,
): Promise<{ newlyArrived: MessageRow[]; totalSynced: number }> => {
  const creds = getImapCreds(crypto, account);
  const client = makeImapClient(creds);
  const rules = listRules(db, account.id);
  const newlyArrived: MessageRow[] = [];
  let totalSynced = 0;

  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const mailbox = client.mailbox;
      const uidValidity =
        mailbox && typeof mailbox !== "boolean" ? Number(mailbox.uidValidity) : 0;
      const uidValidityChanged =
        Boolean(account.imap_uid_validity) &&
        account.imap_uid_validity !== uidValidity;
      const isInitial = !account.imap_last_uid || uidValidityChanged;

      // On UIDVALIDITY reset, detach old INBOX UIDs so actions never target the wrong email
      if (uidValidityChanged) {
        db.prepare(
          "UPDATE messages SET imap_uid = NULL, in_inbox = 0 WHERE account_id = ? AND (imap_mailbox = 'INBOX' OR imap_mailbox IS NULL)",
        ).run(account.id);
      }

      const allUids = await client.search({ all: true }, { uid: true });
      const sortedUids = Array.isArray(allUids)
        ? [...allUids].sort((a, b) => a - b)
        : [];
      const uidSet = new Set(sortedUids);

      let targetUids: number[];
      if (isInitial) {
        targetUids = sortedUids.slice(-60);
      } else {
        targetUids = sortedUids.filter((u) => u > (account.imap_last_uid ?? 0));
      }

      // Sync removals across ALL INBOX UIDs (sorted ascending so slice(-100) targets the newest 100)
      const cachedInboxRows = db
        .prepare(
          "SELECT id, imap_uid, gmail_id, is_unread, is_starred FROM messages WHERE account_id = ? AND in_inbox = 1 AND in_trash = 0 ORDER BY imap_uid ASC",
        )
        .all(account.id) as Array<{
        id: string;
        imap_uid: number | null;
        gmail_id: string;
        is_unread: number;
        is_starred: number;
      }>;

      const removedIds: string[] = [];
      const existingUidsForFlagSync: number[] = [];
      const cachedByUid = new Map<
        number,
        { id: string; is_unread: number; is_starred: number }
      >();

      for (const r of cachedInboxRows) {
        const uid = r.imap_uid ?? Number(r.gmail_id);
        if (!Number.isFinite(uid) || uid <= 0 || !uidSet.has(uid)) {
          removedIds.push(r.id);
        } else {
          existingUidsForFlagSync.push(uid);
          cachedByUid.set(uid, r);
        }
      }

      if (removedIds.length > 0) {
        const markRemoved = db.prepare(
          "UPDATE messages SET in_inbox = 0 WHERE id = ?",
        );
        db.transaction(() => {
          for (const id of removedIds) markRemoved.run(id);
        })();
      }

      // Lightweight flag sync (\Seen / \Flagged) for up to 100 latest cached INBOX messages
      if (!isInitial && existingUidsForFlagSync.length > 0) {
        const flagSyncUids = existingUidsForFlagSync.slice(-100);
        const flagUpdates: Array<{
          id: string;
          isUnread: number;
          isStarred: number;
        }> = [];
        for await (const item of client.fetch(
          flagSyncUids,
          { uid: true, flags: true },
          { uid: true },
        )) {
          const cached = cachedByUid.get(item.uid);
          if (!cached) continue;
          const nextUnread = item.flags?.has("\\Seen") ? 0 : 1;
          const nextStarred = item.flags?.has("\\Flagged") ? 1 : 0;
          if (
            nextUnread !== cached.is_unread ||
            nextStarred !== cached.is_starred
          ) {
            flagUpdates.push({
              id: cached.id,
              isUnread: nextUnread,
              isStarred: nextStarred,
            });
          }
        }
        if (flagUpdates.length > 0) {
          const stmt = db.prepare(
            "UPDATE messages SET is_unread = ?, is_starred = ? WHERE id = ?",
          );
          db.transaction(() => {
            for (const u of flagUpdates) {
              stmt.run(u.isUnread, u.isStarred, u.id);
            }
          })();
          totalSynced += flagUpdates.length;
        }
      }

      const CHUNK_SIZE = 20;
      const trashBoxPath =
        rules.some((r) => r.kind === "unimportant")
          ? await resolveSpecialFolder(client, "trash")
          : null;

      for (let i = 0; i < targetUids.length; i += CHUNK_SIZE) {
        const uidChunk = targetUids.slice(i, i + CHUNK_SIZE);
        const toTrashUids: number[] = [];
        const toSpamUids: number[] = [];
        const hitRuleIds: number[] = [];
        const rowsToUpsert: MessageRow[] = [];

        for await (const fetched of client.fetch(
          uidChunk,
          { uid: true, flags: true, source: true, internalDate: true },
          { uid: true },
        )) {
          if (!fetched.source) continue;
          const parsed = await simpleParser(fetched.source);
          const fromVal = parsed.from?.value?.[0];
          const fromEmail = (fromVal?.address ?? "").trim().toLowerCase();
          const fromName = (fromVal?.name ?? "").trim() || fromEmail || "Unknown";
          const toText = parsed.to
            ? Array.isArray(parsed.to)
              ? parsed.to.map((t) => t.text).join(", ")
              : parsed.to.text
            : "";
          const ccText = parsed.cc
            ? Array.isArray(parsed.cc)
              ? parsed.cc.map((t) => t.text).join(", ")
              : parsed.cc.text
            : "";
          const replyToText = parsed.replyTo?.text?.trim() ?? "";
          const subject = (parsed.subject ?? "").trim() || "(No subject)";
          const textBody = parsed.text ?? null;
          let htmlBody = typeof parsed.html === "string" ? parsed.html : null;
          const snippet = (textBody ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180);

          const attachments: AttachmentMeta[] = [];
          const cidReplacements: Array<{ cid: string; dataUri: string }> = [];
          for (const att of parsed.attachments ?? []) {
            const mimeLower = (att.contentType ?? "").toLowerCase().trim();
            if (
              att.cid &&
              htmlBody &&
              SAFE_INLINE_IMAGE_MIMES.has(mimeLower) &&
              att.content.length <= 512 * 1024
            ) {
              const cidClean = att.cid.replace(/^<|>$/g, "");
              const safeMime =
                mimeLower === "image/jpg" ? "image/jpeg" : mimeLower;
              cidReplacements.push({
                cid: cidClean,
                dataUri: `data:${safeMime};base64,${att.content.toString("base64")}`,
              });
            } else if (att.filename) {
              attachments.push({
                attachmentId: att.filename,
                filename: att.filename,
                mimeType: att.contentType || "application/octet-stream",
                size: att.size ?? att.content.length,
              });
            }
          }
          // Sort CIDs longest-first so cid:img1 cannot corrupt cid:img10
          if (htmlBody && cidReplacements.length > 0) {
            cidReplacements.sort((a, b) => b.cid.length - a.cid.length);
            for (const { cid, dataUri } of cidReplacements) {
              const re = new RegExp(
                `cid:${cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=["'\\s)>]|$)`,
                "gi",
              );
              htmlBody = htmlBody.replace(re, () => dataUri);
            }
          }

          const getRawHeader = (name: string): string | null => {
            const v = parsed.headers.get(name.toLowerCase());
            if (!v) return null;
            if (typeof v === "string") return v.trim() || null;
            if (typeof v === "object" && "text" in v && typeof v.text === "string") {
              return v.text.trim() || null;
            }
            return String(v).trim() || null;
          };

          const isUnread = fetched.flags?.has("\\Seen") ? 0 : 1;
          const isStarred = fetched.flags?.has("\\Flagged") ? 1 : 0;
          const uidStr = String(fetched.uid);
          const parsedTs = parsed.date?.getTime();
          const internalTs =
            fetched.internalDate instanceof Date
              ? fetched.internalDate.getTime()
              : NaN;
          const dateMs =
            typeof parsedTs === "number" && Number.isFinite(parsedTs)
              ? parsedTs
              : Number.isFinite(internalTs)
                ? internalTs
                : Date.now();

          const refsList = Array.isArray(parsed.references)
            ? parsed.references
            : parsed.references
              ? String(parsed.references).split(/\s+/).filter(Boolean)
              : [];
          const threadKey =
            refsList[0] ?? parsed.inReplyTo ?? parsed.messageId ?? uidStr;

          const existingRow = findExistingImapMessage(
            db,
            account.id,
            fetched.uid,
            parsed.messageId ?? null,
          );

          const row: MessageRow = {
            id: existingRow?.id ?? `${account.id}:${uidStr}`,
            account_id: account.id,
            gmail_id: existingRow?.gmail_id ?? uidStr,
            thread_id: existingRow?.thread_id ?? threadKey,
            from_name: fromName,
            from_email: fromEmail,
            to_addr: toText,
            cc_addr: ccText,
            reply_to: replyToText,
            subject,
            snippet,
            date_ms: dateMs,
            is_unread: isUnread,
            in_inbox: 1,
            in_sent: existingRow?.in_sent ?? 0,
            in_trash: 0,
            in_spam: 0,
            is_starred: isStarred,
            snoozed_until: null,
            labels_json: JSON.stringify([
              "INBOX",
              ...(isUnread ? ["UNREAD"] : []),
              ...(isStarred ? ["STARRED"] : []),
            ]),
            list_id: getRawHeader("list-id"),
            list_unsubscribe: getRawHeader("list-unsubscribe"),
            list_unsubscribe_post: getRawHeader("list-unsubscribe-post"),
            has_attachments: attachments.length > 0 ? 1 : 0,
            body_html: htmlBody,
            body_text: textBody,
            attachments_json: JSON.stringify(attachments),
            rfc_message_id: parsed.messageId ?? existingRow?.rfc_message_id ?? null,
            references_header: Array.isArray(parsed.references)
              ? parsed.references.join(" ")
              : (parsed.references ?? existingRow?.references_header ?? null),
            imap_uid: fetched.uid,
            imap_mailbox: "INBOX",
            synced_at: Date.now(),
          };

          const matchedRule = existingRow
            ? undefined
            : rules.find((r) => doesMessageMatchRule(row, r));
          if (matchedRule) {
            row.in_inbox = 0;
            row.is_unread = 0;
            hitRuleIds.push(matchedRule.id);
            if (matchedRule.kind === "spam") {
              toSpamUids.push(fetched.uid);
              totalSynced += 1;
              continue;
            }
            row.in_trash = 1;
            row.is_starred = 0;
            toTrashUids.push(fetched.uid);
          } else if (!existingRow && !isInitial && isUnread === 1) {
            newlyArrived.push(row);
          }

          rowsToUpsert.push(row);
          totalSynced += 1;
        }

        let movedUidMap: Map<number, number> | null = null;
        if (toTrashUids.length > 0) {
          await client.messageFlagsAdd(toTrashUids, ["\\Seen"], { uid: true });
          await client.messageFlagsRemove(toTrashUids, ["\\Flagged"], {
            uid: true,
          });
          if (trashBoxPath) {
            const moveRes = await client.messageMove(toTrashUids, trashBoxPath, {
              uid: true,
            });
            if (
              moveRes &&
              typeof moveRes === "object" &&
              "uidMap" in moveRes &&
              moveRes.uidMap instanceof Map
            ) {
              movedUidMap = moveRes.uidMap;
            }
          }
        }
        if (toSpamUids.length > 0) {
          await client.messageDelete(toSpamUids, { uid: true });
        }

        const chunkMaxUid = uidChunk[uidChunk.length - 1] ?? 0;
        db.transaction(() => {
          const hitStmt = db.prepare(
            "UPDATE rules SET hit_count = hit_count + 1 WHERE id = ?",
          );
          for (const rid of hitRuleIds) hitStmt.run(rid);
          for (const r of rowsToUpsert) {
            if (r.in_trash === 1 && trashBoxPath) {
              const oldUid = r.imap_uid;
              r.imap_mailbox = trashBoxPath;
              // Never keep stale INBOX UID in Trash (prevents deleting wrong email on Empty Trash)
              r.imap_uid =
                oldUid !== null && movedUidMap ? (movedUidMap.get(oldUid) ?? null) : null;
            }
            upsertMessage(db, r);
          }
          if (chunkMaxUid > 0) {
            db.prepare(
              "UPDATE accounts SET imap_uid_validity = ?, imap_last_uid = MAX(COALESCE(imap_last_uid, 0), ?) WHERE id = ?",
            ).run(uidValidity, chunkMaxUid, account.id);
          }
        })();
      }

      const maxUid =
        sortedUids.length > 0
          ? sortedUids[sortedUids.length - 1]!
          : (account.imap_last_uid ?? 0);
      db.prepare(
        "UPDATE accounts SET imap_uid_validity = ?, imap_last_uid = ?, last_sync_at = ?, last_error = NULL WHERE id = ?",
      ).run(uidValidity, maxUid, Date.now(), account.id);
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
    return { newlyArrived, totalSynced };
  } catch (e) {
    db.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").run(
      String(e).slice(0, 300),
      account.id,
    );
    throw e;
  } finally {
    client.close();
  }
};

export const deleteImapMessages = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uids: number[],
  sourceMailbox?: string | null,
): Promise<void> => {
  const validUids = uids.filter((u) => Number.isFinite(u) && u > 0);
  if (validUids.length === 0) return;
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      await client.messageDelete(validUids, { uid: true });
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
  } finally {
    client.close();
  }
};

export interface ImapMoveResult {
  mailbox: string;
  uidMap: Map<number, number> | null;
}

export const moveImapMessages = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uids: number[],
  dest: "trash" | "spam" | "archive" | "inbox",
  sourceMailbox?: string | null,
): Promise<ImapMoveResult | null> => {
  const validUids = uids.filter((u) => Number.isFinite(u) && u > 0);
  if (validUids.length === 0) return null;
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const targetBox =
      dest === "inbox"
        ? "INBOX"
        : (await resolveSpecialFolder(client, dest)) ??
          (dest === "archive" ? null : await resolveSpecialFolder(client, "trash"));
    const fromBox = sourceMailbox || "INBOX";
    if (!targetBox) {
      throw new Error(`Folder "${dest}" was not found on the IMAP server.`);
    }
    if (fromBox === targetBox) {
      await client.logout().catch(() => {});
      const sameMap = new Map<number, number>(validUids.map((u) => [u, u]));
      return { mailbox: targetBox, uidMap: sameMap };
    }
    let uidMap: Map<number, number> | null = null;
    const lock = await client.getMailboxLock(fromBox);
    try {
      if (dest !== "inbox") {
        await client.messageFlagsAdd(validUids, ["\\Seen"], { uid: true });
      }
      if (dest === "trash") {
        await client.messageFlagsRemove(validUids, ["\\Flagged"], { uid: true });
      }
      const res = await client.messageMove(validUids, targetBox, { uid: true });
      if (res && typeof res === "object" && "uidMap" in res && res.uidMap instanceof Map) {
        uidMap = res.uidMap;
      }
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
    return { mailbox: targetBox, uidMap };
  } finally {
    client.close();
  }
};

export const markImapRead = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uids: number[],
  sourceMailbox?: string | null,
): Promise<void> => {
  const validUids = uids.filter((u) => Number.isFinite(u) && u > 0);
  if (validUids.length === 0) return;
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      await client.messageFlagsAdd(validUids, ["\\Seen"], { uid: true });
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
  } finally {
    client.close();
  }
};

export const markImapUnread = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uids: number[],
  sourceMailbox?: string | null,
): Promise<void> => {
  const validUids = uids.filter((u) => Number.isFinite(u) && u > 0);
  if (validUids.length === 0) return;
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      await client.messageFlagsRemove(validUids, ["\\Seen"], { uid: true });
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
  } finally {
    client.close();
  }
};

export const setImapStarred = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uids: number[],
  starred: boolean,
  sourceMailbox?: string | null,
): Promise<void> => {
  const validUids = uids.filter((u) => Number.isFinite(u) && u > 0);
  if (validUids.length === 0) return;
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      if (starred) {
        await client.messageFlagsAdd(validUids, ["\\Flagged"], { uid: true });
      } else {
        await client.messageFlagsRemove(validUids, ["\\Flagged"], { uid: true });
      }
    } finally {
      lock.release();
    }
    await client.logout().catch(() => {});
  } finally {
    client.close();
  }
};

export const downloadImapAttachment = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uid: number,
  filename: string,
  sourceMailbox?: string | null,
): Promise<Buffer> => {
  if (!Number.isFinite(uid) || uid <= 0) {
    throw new Error("Invalid IMAP message UID.");
  }
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      const msg = await client.fetchOne(uid, { source: true }, { uid: true });
      if (!msg || !msg.source) {
        throw new Error("Message not found on IMAP server.");
      }
      const parsed = await simpleParser(msg.source);
      const found = (parsed.attachments ?? []).find((a) => a.filename === filename);
      if (!found) throw new Error(`Attachment "${filename}" not found.`);
      return found.content;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
    client.close();
  }
};

export const fetchImapRawMessage = async (
  crypto: TokenCrypto,
  account: AccountRow,
  uid: number,
  sourceMailbox?: string | null,
): Promise<string> => {
  if (!Number.isFinite(uid) || uid <= 0) {
    throw new Error("Invalid IMAP message UID.");
  }
  const client = makeImapClient(getImapCreds(crypto, account));
  await client.connect();
  try {
    const lock = await client.getMailboxLock(sourceMailbox || "INBOX");
    try {
      const msg = await client.fetchOne(uid, { source: true }, { uid: true });
      if (!msg || !msg.source) {
        throw new Error("Message not found on IMAP server.");
      }
      return msg.source.toString("utf8");
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
    client.close();
  }
};

export const sendSmtpEmail = async (
  crypto: TokenCrypto,
  account: AccountRow,
  opts: {
    to: string;
    cc?: string | null;
    bcc?: string | null;
    subject: string;
    text: string;
    inReplyTo?: string | null;
    references?: string | null;
    attachments?: Array<{
      filename: string;
      mimeType: string;
      contentBase64: string;
    }>;
  },
): Promise<{ id: string }> => {
  const creds = getSmtpCreds(crypto, account);
  const transport = makeSmtpTransport(creds);
  try {
    const clean = (s: string) => s.replace(/[\r\n\0]+/g, " ").trim();
    const info = await transport.sendMail({
      from: clean(account.email),
      to: clean(opts.to),
      cc: opts.cc && clean(opts.cc) ? clean(opts.cc) : undefined,
      bcc: opts.bcc && clean(opts.bcc) ? clean(opts.bcc) : undefined,
      subject: clean(opts.subject),
      text: opts.text,
      inReplyTo: opts.inReplyTo ? clean(opts.inReplyTo) : undefined,
      references: opts.references ? clean(opts.references) : undefined,
      attachments: (opts.attachments ?? []).map((a) => {
        const rawMime = clean(a.mimeType || "");
        return {
          filename: clean(a.filename),
          content: Buffer.from(a.contentBase64, "base64"),
          contentType: SAFE_MIME_RE.test(rawMime)
            ? rawMime
            : "application/octet-stream",
        };
      }),
    });
    return { id: info.messageId || `smtp_${Date.now()}` };
  } finally {
    transport.close();
  }
};
