import { randomUUID } from "node:crypto";
import { request as httpsRequest } from "node:https";
import type Database from "better-sqlite3";
import type { TokenCrypto } from "./crypto.js";
import {
  deleteRuleRow,
  deleteUndo,
  expandThreadMessagesForAction,
  getAccount,
  getMessage,
  getRule,
  getUndo,
  insertRule,
  insertUndo,
  listInboxMessages,
  listRules,
  type MessageRow,
  type RuleMatchType,
  type RuleRow,
} from "./db.js";
import {
  batchDeleteMessages,
  batchModifyMessages,
  createGmailFilter,
  deleteGmailFilter,
  listGmailFilters,
  resolveOAuthForAccount,
  searchMessageIds,
  type OAuthClientConfig,
} from "./gmail.js";
import { deleteImapMessages, moveImapMessages } from "./imap-smtp.js";
import {
  buildRuleProposal,
  doesMessageMatchRule,
  isPrivateOrLocalHost,
  parseGmailFilterToRule,
  resolvePublicHostIp,
} from "./rule-matcher.js";

export { buildRuleProposal };

export interface UnsubscribeResult {
  status: "one-click-sent" | "web-link-only" | "mailto-only" | "none" | "failed";
  url?: string;
  mailto?: string;
  httpStatus?: number;
  method?: "POST" | "WEB" | "MAILTO";
  durationMs?: number;
  detail?: string;
}

/**
 * Performs an HTTPS POST pinned to the pre-validated public IP (preserving TLS SNI),
 * eliminating DNS rebinding TOCTOU and blocking redirects.
 */
const postPinnedHttps = (
  parsed: URL,
  pinned: { address: string; family: 4 | 6 },
  body: string,
  timeoutMs = 8_000,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "POST",
        servername: parsed.hostname,
        lookup: (_host, _opts, cb) => {
          cb(null, pinned.address, pinned.family);
        },
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(body, "utf8"),
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("Unsubscribe request timed out"));
    });
    req.on("error", reject);
    req.end(body);
  });

export const tryOneClickUnsubscribe = async (
  msg: MessageRow,
): Promise<UnsubscribeResult> => {
  if (!msg.list_unsubscribe) {
    return { status: "none" };
  }
  const urls = Array.from(
    msg.list_unsubscribe.matchAll(/<(https:\/\/[^<>\s]+)>/gi),
  )
    .map((m) => m[1])
    .filter((u): u is string => Boolean(u));
  const mailtos = Array.from(
    msg.list_unsubscribe.matchAll(/<(mailto:[^<>\s]+)>/gi),
  )
    .map((m) => m[1])
    .filter((u): u is string => Boolean(u));

  if (urls.length === 0) {
    if (mailtos.length > 0) {
      return { status: "mailto-only", mailto: mailtos[0] };
    }
    return { status: "none" };
  }

  const targetUrl = urls[0]!;
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { status: "none" };
  }
  if (parsed.protocol !== "https:") {
    return { status: "none" };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return {
      status: "failed",
      url: targetUrl,
      detail: `Blocked private/local unsubscribe host: ${parsed.hostname}`,
    };
  }

  const supportsOneClick =
    msg.list_unsubscribe_post &&
    /List-Unsubscribe=One-Click/i.test(msg.list_unsubscribe_post);
  if (!supportsOneClick) {
    return {
      status: "web-link-only",
      url: targetUrl,
      method: "WEB",
      detail: `Sender does not advertise RFC 8058 one-click POST; browser URL available (${parsed.host})`,
    };
  }

  const pinnedIp = await resolvePublicHostIp(parsed.hostname);
  if (!pinnedIp) {
    return {
      status: "failed",
      url: targetUrl,
      detail: `Unsubscribe host ${parsed.hostname} did not resolve to a public IP`,
    };
  }

  const startedAt = Date.now();
  try {
    const status = await postPinnedHttps(
      parsed,
      pinnedIp,
      "List-Unsubscribe=One-Click",
      8_000,
    );
    const durationMs = Date.now() - startedAt;
    if (status >= 200 && status < 300) {
      return {
        status: "one-click-sent",
        url: targetUrl,
        httpStatus: status,
        method: "POST",
        durationMs,
        detail: `POST ${parsed.origin}${parsed.pathname} -> HTTP ${status} OK (${durationMs}ms)`,
      };
    }
    // Many senders advertise List-Unsubscribe-Post but reject POST with 405/3xx/403 (requiring browser GET)
    if (status === 405 || (status >= 300 && status < 400)) {
      return {
        status: "web-link-only",
        url: targetUrl,
        httpStatus: status,
        method: "POST",
        durationMs,
        detail: `POST ${parsed.origin}${parsed.pathname} -> HTTP ${status} (${durationMs}ms); endpoint requires opening the unsubscribe link in browser`,
      };
    }
    return {
      status: "failed",
      url: targetUrl,
      httpStatus: status,
      method: "POST",
      durationMs,
      detail: `POST ${parsed.origin}${parsed.pathname} -> HTTP ${status} (${durationMs}ms)`,
    };
  } catch (e) {
    const durationMs = Date.now() - startedAt;
    return {
      status: "failed",
      url: targetUrl,
      method: "POST",
      durationMs,
      detail: `POST ${parsed.origin}${parsed.pathname} failed after ${durationMs}ms: ${String(e)}`,
    };
  }
};

export interface ActionExecutionResult {
  undoId: string;
  action: "trash" | "archive" | "unimportant" | "spam";
  affectedCount: number;
  ruleId: number | null;
  ruleDescription: string | null;
  unsubscribe: UnsubscribeResult | null;
  summary: string;
}

export const executeMessageAction = async (
  db: Database.Database,
  crypto: TokenCrypto,
  globalOauth: OAuthClientConfig | null,
  messageId: string,
  action: "trash" | "archive" | "unimportant" | "spam",
  matchTypeOverride?: RuleMatchType,
): Promise<ActionExecutionResult> => {
  const msg = getMessage(db, messageId);
  if (!msg) throw new Error("Message not found in local cache.");
  const account = getAccount(db, msg.account_id);
  if (!account) throw new Error("Account not found.");

  const isImap = account.provider === "imap_smtp";
  const effOauth = isImap
    ? null
    : resolveOAuthForAccount(account, globalOauth, crypto);
  if (!isImap && !effOauth) {
    throw new Error("Google OAuth is not configured.");
  }

  const undoId = `undo_${randomUUID().slice(0, 10)}`;

  if (action === "trash") {
    const targets = expandThreadMessagesForAction(db, [msg], "trash");
    const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));
    const imapMoved = new Map<
      string,
      { mailbox: string; nextUid: number | null }
    >();
    if (isImap) {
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
        const uids = Array.from(new Set(items.map((x) => x.uid)));
        const moved = await moveImapMessages(crypto, account, uids, "trash", box);
        if (moved) {
          for (const item of items) {
            imapMoved.set(item.id, {
              mailbox: moved.mailbox,
              nextUid: moved.uidMap?.get(item.uid) ?? null,
            });
          }
        }
      }
    } else {
      await batchModifyMessages(
        db,
        crypto,
        effOauth,
        account,
        targetGmailIds,
        ["TRASH"],
        ["INBOX", "UNREAD", "STARRED"],
      );
    }
    db.transaction(() => {
      const stmt = db.prepare(
        "UPDATE messages SET in_inbox = 0, in_trash = 1, is_unread = 0, is_starred = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
      );
      for (const r of targets) {
        const m = imapMoved.get(r.id);
        stmt.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
      }
      insertUndo(db, {
        id: undoId,
        account_id: account.id,
        action: "trash",
        message_ids_json: JSON.stringify(targetGmailIds),
        rule_id: null,
        gmail_filter_id: null,
        created_at: Date.now(),
      });
    })();
    return {
      undoId,
      action,
      affectedCount: targets.length,
      ruleId: null,
      ruleDescription: null,
      unsubscribe: null,
      summary:
        targets.length > 1
          ? `Moved thread (${targets.length} messages) to Trash.`
          : "Moved to Trash.",
    };
  }

  if (action === "archive") {
    const targets = expandThreadMessagesForAction(db, [msg], "archive");
    const targetGmailIds = Array.from(new Set(targets.map((r) => r.gmail_id)));
    const imapMoved = new Map<
      string,
      { mailbox: string; nextUid: number | null }
    >();
    if (isImap) {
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
        const uids = Array.from(new Set(items.map((x) => x.uid)));
        const moved = await moveImapMessages(crypto, account, uids, "archive", box);
        if (moved) {
          for (const item of items) {
            imapMoved.set(item.id, {
              mailbox: moved.mailbox,
              nextUid: moved.uidMap?.get(item.uid) ?? null,
            });
          }
        }
      }
    } else {
      await batchModifyMessages(
        db,
        crypto,
        effOauth,
        account,
        targetGmailIds,
        [],
        ["INBOX", "UNREAD", "TRASH", "SPAM"],
      );
    }
    // Preserve in_sent so archived Sent messages never disappear from Sent
    db.transaction(() => {
      const stmt = db.prepare(
        "UPDATE messages SET in_inbox = 0, in_trash = 0, in_spam = 0, is_unread = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE id = ?",
      );
      for (const r of targets) {
        const m = imapMoved.get(r.id);
        stmt.run(m?.mailbox ?? null, m ? 1 : 0, m?.nextUid ?? null, r.id);
      }
      insertUndo(db, {
        id: undoId,
        account_id: account.id,
        action: "archive",
        message_ids_json: JSON.stringify(targetGmailIds),
        rule_id: null,
        gmail_filter_id: null,
        created_at: Date.now(),
      });
    })();
    return {
      undoId,
      action,
      affectedCount: targets.length,
      ruleId: null,
      ruleDescription: null,
      unsubscribe: null,
      summary:
        targets.length > 1
          ? `Archived thread (${targets.length} messages).`
          : "Archived.",
    };
  }

  // "unimportant" or "spam":
  const proposal = buildRuleProposal(msg, matchTypeOverride);
  const existingRule = listRules(db, account.id).find(
    (r) =>
      r.kind === action &&
      r.match_type === proposal.matchType &&
      r.match_value.toLowerCase() === proposal.matchValue.toLowerCase() &&
      (r.subject_pattern ?? "").toLowerCase() ===
        (proposal.subjectPattern ?? "").toLowerCase(),
  );

  let gmailFilterId: string | null = existingRule?.gmail_filter_id ?? null;
  let allToMove: string[] = [msg.gmail_id];
  let gmailDeleteMode: "deleted" | "trashed" = "deleted";

  const imapMovedTargets = new Map<
    string,
    { mailbox: string; nextUid: number | null }
  >();

  if (isImap) {
    const tempRule: RuleRow = {
      id: 0,
      account_id: account.id,
      kind: action,
      match_type: proposal.matchType,
      match_value: proposal.matchValue,
      subject_pattern: proposal.subjectPattern,
      gmail_query: proposal.gmailQuery,
      gmail_filter_id: null,
      description: proposal.description,
      hit_count: 0,
      created_at: Date.now(),
    };
    const inboxRows = listInboxMessages(db, {
      accountId: account.id,
      limit: 500,
      groupByThread: false,
    });
    const matched = inboxRows.filter(
      (r) => r.id === msg.id || doesMessageMatchRule(r, tempRule),
    );
    // Always include the clicked message even if it wasn't inside the top 500 inbox slice
    if (!matched.some((r) => r.id === msg.id)) {
      matched.push(msg);
    }
    allToMove = Array.from(new Set(matched.map((r) => r.gmail_id)));

    // Group UIDs by source IMAP mailbox so actions work outside INBOX too
    const byMailbox = new Map<string, Array<{ gmailId: string; uid: number }>>();
    for (const r of matched) {
      const uid = r.imap_uid ?? Number(r.gmail_id);
      if (!Number.isFinite(uid) || uid <= 0) continue;
      const box = r.imap_mailbox || "INBOX";
      const list = byMailbox.get(box) ?? [];
      list.push({ gmailId: r.gmail_id, uid });
      byMailbox.set(box, list);
    }

    for (const [box, items] of byMailbox) {
      const uids = items.map((x) => x.uid);
      if (action === "spam") {
        await deleteImapMessages(crypto, account, uids, box);
      } else {
        const moved = await moveImapMessages(crypto, account, uids, "trash", box);
        if (moved) {
          for (const item of items) {
            imapMovedTargets.set(item.gmailId, {
              mailbox: moved.mailbox,
              nextUid: moved.uidMap?.get(item.uid) ?? null,
            });
          }
        }
      }
    }
  } else {
    // Gmail API: union remote search with locally cached inbox matches so Ignore/Spam
    // always sweeps every visible matching sibling immediately (even if Gmail index lags)
    const tempRule: RuleRow = {
      id: 0,
      account_id: account.id,
      kind: action,
      match_type: proposal.matchType,
      match_value: proposal.matchValue,
      subject_pattern: proposal.subjectPattern,
      gmail_query: proposal.gmailQuery,
      gmail_filter_id: null,
      description: proposal.description,
      hit_count: 0,
      created_at: Date.now(),
    };
    const localMatchingIds = listInboxMessages(db, {
      accountId: account.id,
      limit: 500,
      groupByThread: false,
    })
      .filter((r) => r.id === msg.id || doesMessageMatchRule(r, tempRule))
      .map((r) => r.gmail_id);

    let remoteMatchingIds: string[] = [];
    if (proposal.gmailQuery) {
      remoteMatchingIds = await searchMessageIds(
        db,
        crypto,
        effOauth,
        account,
        `in:inbox (${proposal.gmailQuery})`,
        250,
      );
    }
    allToMove = Array.from(
      new Set([msg.gmail_id, ...localMatchingIds, ...remoteMatchingIds]),
    );

    if (action === "spam") {
      // NEVER report SPAM to Google (avoids Workspace spam-spike alerts).
      gmailDeleteMode = await batchDeleteMessages(
        db,
        crypto,
        effOauth,
        account,
        allToMove,
      );
    } else {
      await batchModifyMessages(
        db,
        crypto,
        effOauth,
        account,
        allToMove,
        ["TRASH"],
        ["INBOX", "UNREAD", "STARRED"],
      );
    }

    if (
      !existingRule &&
      proposal.gmailQuery &&
      Object.keys(proposal.criteria).length > 0
    ) {
      try {
        gmailFilterId = await createGmailFilter(
          db,
          crypto,
          effOauth,
          account,
          proposal.criteria,
          {
            addLabelIds: ["TRASH"],
            removeLabelIds: ["INBOX", "UNREAD"],
          },
        );
      } catch {
        // Message removal already succeeded; keep local state & undo log consistent even if
        // Gmail rejects duplicate filter or lacks gmail.settings.basic scope
        gmailFilterId = null;
      }
    }
  }

  let unsubscribe: UnsubscribeResult | null = null;
  if (action === "spam") {
    unsubscribe = await tryOneClickUnsubscribe(msg);
  }

  let ruleId: number | null = existingRule?.id ?? null;

  // Atomically update local message rows, rule record, and undo log in a single transaction
  db.transaction(() => {
    const purgeLocally =
      action === "spam" && (isImap || gmailDeleteMode === "deleted");
    if (purgeLocally) {
      const deleteStmt = db.prepare(
        "DELETE FROM messages WHERE account_id = ? AND gmail_id = ?",
      );
      for (const gid of allToMove) {
        deleteStmt.run(account.id, gid);
      }
    } else {
      const updateStmt = db.prepare(
        "UPDATE messages SET in_inbox = 0, in_trash = 1, is_unread = 0, is_starred = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE account_id = ? AND gmail_id = ?",
      );
      for (const gid of allToMove) {
        const moved = imapMovedTargets.get(gid);
        updateStmt.run(
          moved?.mailbox ?? null,
          moved ? 1 : 0,
          moved?.nextUid ?? null,
          account.id,
          gid,
        );
      }
    }

    if (existingRule) {
      db.prepare("UPDATE rules SET hit_count = hit_count + ? WHERE id = ?").run(
        allToMove.length,
        existingRule.id,
      );
    } else if (proposal.matchValue) {
      ruleId = insertRule(db, {
        account_id: account.id,
        kind: action,
        match_type: proposal.matchType,
        match_value: proposal.matchValue,
        subject_pattern: proposal.subjectPattern,
        gmail_query: proposal.gmailQuery,
        gmail_filter_id: gmailFilterId,
        description: proposal.description,
        hit_count: allToMove.length,
        created_at: Date.now(),
      });
    }

    insertUndo(db, {
      id: undoId,
      account_id: account.id,
      action,
      message_ids_json: JSON.stringify(allToMove),
      rule_id: existingRule ? null : ruleId,
      gmail_filter_id: existingRule ? null : gmailFilterId,
      created_at: Date.now(),
    });
  })();

  const actionLabel = action === "spam" ? "Spam" : "Ignore";
  const countWord =
    action === "spam" && (isImap || gmailDeleteMode === "deleted")
      ? allToMove.length === 1
        ? "purged 1 message"
        : `purged ${allToMove.length} messages`
      : allToMove.length === 1
        ? "removed 1 message"
        : `removed ${allToMove.length} messages`;
  const filterNote = existingRule
    ? "existing rule updated"
    : isImap
      ? "rule saved"
      : "Gmail filter created";
  const unsubNote =
    unsubscribe?.status === "one-click-sent" ? " · unsubscribed" : "";

  return {
    undoId,
    action,
    affectedCount: allToMove.length,
    ruleId,
    ruleDescription: proposal.description,
    unsubscribe,
    summary: `${actionLabel}: ${filterNote}, ${countWord}${unsubNote}.`,
  };
};

export const removeRuleEverywhere = async (
  db: Database.Database,
  crypto: TokenCrypto,
  globalOauth: OAuthClientConfig | null,
  ruleId: number,
): Promise<boolean> => {
  const rule = getRule(db, ruleId);
  if (!rule) return false;
  const account = getAccount(db, rule.account_id);
  if (account && account.provider === "gmail_oauth" && rule.gmail_filter_id) {
    const effOauth = resolveOAuthForAccount(account, globalOauth, crypto);
    if (effOauth) {
      await deleteGmailFilter(db, crypto, effOauth, account, rule.gmail_filter_id);
    }
  }
  return deleteRuleRow(db, ruleId);
};

export const undoLastAction = async (
  db: Database.Database,
  crypto: TokenCrypto,
  globalOauth: OAuthClientConfig | null,
  undoId: string,
): Promise<{ restoredCount: number; summary: string }> => {
  const undo = getUndo(db, undoId);
  if (!undo) throw new Error("Action to undo was not found or already undone.");
  const account = getAccount(db, undo.account_id);
  if (!account) throw new Error("Account not found.");

  let gmailIds: string[] = [];
  try {
    const parsed = JSON.parse(undo.message_ids_json);
    if (Array.isArray(parsed)) {
      gmailIds = parsed.filter((v): v is string => typeof v === "string");
    }
  } catch {
    gmailIds = [];
  }

  let restoredOnServer = false;
  const imapRestoredTargets = new Map<
    string,
    { mailbox: string; nextUid: number | null }
  >();

  if (account.provider === "gmail_oauth") {
    const effOauth = resolveOAuthForAccount(account, globalOauth, crypto);
    if (!effOauth) throw new Error("Google OAuth is not configured.");
    try {
      await batchModifyMessages(
        db,
        crypto,
        effOauth,
        account,
        gmailIds,
        ["INBOX"],
        ["TRASH"],
      );
      restoredOnServer = true;
    } catch (e) {
      // Only treat as permanently purged on 404/not-found during spam undo; rethrow transient errors
      const msgStr = String(e);
      if (undo.action === "spam" && /\b(404|400)\b|notFound/i.test(msgStr)) {
        restoredOnServer = false;
      } else {
        throw e;
      }
    }
    if (undo.gmail_filter_id) {
      await deleteGmailFilter(db, crypto, effOauth, account, undo.gmail_filter_id);
    }
  } else if (undo.action !== "spam") {
    // IMAP restore back to INBOX for messages whose destination UID was tracked
    const byBox = new Map<string, Array<{ gmailId: string; uid: number }>>();
    for (const gid of gmailIds) {
      const row = getMessage(db, `${account.id}:${gid}`);
      if (row && row.imap_uid && row.imap_uid > 0 && row.imap_mailbox) {
        const list = byBox.get(row.imap_mailbox) ?? [];
        list.push({ gmailId: gid, uid: row.imap_uid });
        byBox.set(row.imap_mailbox, list);
      }
    }
    for (const [box, items] of byBox) {
      const moved = await moveImapMessages(
        crypto,
        account,
        items.map((x) => x.uid),
        "inbox",
        box,
      );
      if (moved) {
        restoredOnServer = true;
        for (const item of items) {
          imapRestoredTargets.set(item.gmailId, {
            mailbox: moved.mailbox,
            nextUid: moved.uidMap?.get(item.uid) ?? null,
          });
        }
      }
    }
  }

  db.transaction(() => {
    if (restoredOnServer) {
      const restoreStmt = db.prepare(
        "UPDATE messages SET in_inbox = 1, in_trash = 0, snoozed_until = NULL, imap_mailbox = COALESCE(?, imap_mailbox), imap_uid = CASE WHEN ? = 1 THEN ? ELSE imap_uid END WHERE account_id = ? AND gmail_id = ?",
      );
      for (const gid of gmailIds) {
        const moved = imapRestoredTargets.get(gid);
        restoreStmt.run(
          moved?.mailbox ?? null,
          moved ? 1 : 0,
          moved?.nextUid ?? null,
          account.id,
          gid,
        );
      }
    }
    if (undo.rule_id !== null) {
      deleteRuleRow(db, undo.rule_id);
    }
    deleteUndo(db, undoId);
  })();

  const hadRule = undo.rule_id !== null || undo.gmail_filter_id !== null;
  return {
    restoredCount: restoredOnServer ? gmailIds.length : 0,
    summary: !restoredOnServer
      ? hadRule
        ? "Rule removed (permanently deleted messages cannot be restored)."
        : "Cannot restore: IMAP server did not return destination UIDs for this move."
      : gmailIds.length === 1
        ? hadRule
          ? "Undone: 1 message restored to Inbox, rule removed."
          : "Undone: 1 message restored to Inbox."
        : hadRule
          ? `Undone: ${gmailIds.length} messages restored to Inbox, rule removed.`
          : `Undone: ${gmailIds.length} messages restored to Inbox.`,
  };
};

/**
 * Imports server-side Gmail filters (Trash / Spam / Skip Inbox) into the local rules table
 * and prunes stale local Gmail rules whose server filter was deleted elsewhere.
 */
export const syncGmailFiltersForAccount = async (
  db: Database.Database,
  crypto: TokenCrypto,
  globalOauth: OAuthClientConfig | null,
  accountId: string,
): Promise<{ imported: number; pruned: number; totalServer: number }> => {
  const account = getAccount(db, accountId);
  if (!account || account.provider !== "gmail_oauth") {
    return { imported: 0, pruned: 0, totalServer: 0 };
  }
  const oauth = resolveOAuthForAccount(account, globalOauth, crypto);
  const serverFilters = await listGmailFilters(db, crypto, oauth, account);

  const serverIds = new Set(serverFilters.map((f) => f.id).filter(Boolean));
  const localRules = listRules(db, account.id);
  const localByFilterId = new Map<string, RuleRow>();
  for (const r of localRules) {
    if (r.gmail_filter_id) {
      localByFilterId.set(r.gmail_filter_id, r);
    }
  }

  let imported = 0;
  let pruned = 0;

  db.transaction(() => {
    for (const sf of serverFilters) {
      if (!sf.id || localByFilterId.has(sf.id)) continue;
      const parsed = parseGmailFilterToRule(sf);
      if (!parsed) continue;
      insertRule(db, {
        account_id: account.id,
        kind: parsed.kind,
        match_type: parsed.matchType,
        match_value: parsed.matchValue,
        subject_pattern: parsed.subjectPattern,
        gmail_query: parsed.gmailQuery,
        gmail_filter_id: parsed.gmailFilterId,
        description: parsed.description,
        hit_count: 0,
        created_at: Date.now(),
      });
      imported += 1;
    }

    for (const r of localRules) {
      if (r.gmail_filter_id && !serverIds.has(r.gmail_filter_id)) {
        deleteRuleRow(db, r.id);
        pruned += 1;
      }
    }
  })();

  return { imported, pruned, totalServer: serverFilters.length };
};
