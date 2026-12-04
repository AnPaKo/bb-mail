import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
import { stripHtmlToText } from "./ai-helper.js";
import {
  countUnreadInbox,
  getMessage,
  listAccounts,
  listInboxMessages,
  searchLocalMessagesAllFolders,
  type MailFolder,
  type MessageRow,
} from "./db.js";

const VALID_FOLDERS = new Set<MailFolder>([
  "inbox",
  "important",
  "snoozed",
  "sent",
  "archive",
  "trash",
]);

export const registerEmailCli = (
  bb: BbPluginApi,
  deps: {
    db: Database.Database;
    runSyncAll: () => Promise<{
      synced: number;
      newlyArrived: number;
      errors: Array<{ accountId: string; email: string; error: string }>;
    }>;
    sendDemoToast: () => Promise<{ sent: boolean; detail: string }>;
  },
): void => {
  const { db, runSyncAll, sendDemoToast } = deps;

  bb.cli.register({
    name: "email",
    summary: "Inspect, search, read, and sync connected email accounts (Gmail + IMAP/SMTP)",
    commands: [
      {
        name: "status",
        summary: "Show account status and unread counts",
        usage: "bb email status [--json]",
      },
      {
        name: "sync",
        summary: "Run email sync now",
        usage: "bb email sync [--json]",
      },
      {
        name: "list",
        summary: "List recent local messages",
        usage: "bb email list [--folder inbox] [--limit 20] [--json]",
      },
      {
        name: "search",
        summary: "Search local messages via SQLite FTS5",
        usage: "bb email search <query> [--limit 20] [--json]",
      },
      {
        name: "read",
        summary: "Read a message by ID without marking it read",
        usage: "bb email read <messageId> [--json]",
      },
      {
        name: "toast-test",
        summary: "Send a safe synthetic demo OS notification",
        usage: "bb email toast-test",
      },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const getFlag = (name: string): string | undefined => {
        const idx = argv.indexOf(name);
        return idx >= 0 ? argv[idx + 1] : undefined;
      };
      const positional: string[] = [];
      for (let i = 0; i < argv.length; i++) {
        const a = argv[i]!;
        if (a === "--json") continue;
        if (a === "--folder" || a === "--limit") {
          i++;
          continue;
        }
        positional.push(a);
      }
      const [cmd, arg1] = positional;

      if (cmd === "status" || !cmd) {
        const accounts = listAccounts(db);
        const unread = countUnreadInbox(db);
        const payload = {
          accounts: accounts.map((a) => ({
            id: a.id,
            email: a.email,
            provider: a.provider,
            syncIntervalMin: a.sync_interval_min ?? 1,
            lastSyncAt: a.last_sync_at,
            lastError: a.last_error,
          })),
          unreadTotal: unread,
        };
        return {
          exitCode: 0,
          stdout: json
            ? JSON.stringify(payload)
            : `Accounts: ${accounts.length}, Unread in Inbox: ${unread}`,
        };
      }

      if (cmd === "sync") {
        const res = await runSyncAll();
        return {
          exitCode: res.errors.length > 0 ? 1 : 0,
          stdout: json
            ? JSON.stringify(res)
            : res.errors.length > 0
              ? `Synced ${res.synced} messages (${res.newlyArrived} new); ${res.errors.length} error(s): ${res.errors.map((e) => `${e.email}: ${e.error}`).join("; ")}`
              : `Synced ${res.synced} messages (${res.newlyArrived} new).`,
        };
      }

      if (cmd === "list") {
        const rawFolder = (getFlag("--folder") ?? "inbox") as MailFolder;
        const folder: MailFolder = VALID_FOLDERS.has(rawFolder)
          ? rawFolder
          : "inbox";
        const limit = Math.min(
          Math.max(Number(getFlag("--limit") ?? "20") || 20, 1),
          100,
        );
        const rows = listInboxMessages(db, { folder, limit });
        const compact = rows.map((r: MessageRow) => ({
          id: r.id,
          from: r.from_name ? `${r.from_name} <${r.from_email}>` : r.from_email,
          subject: r.subject,
          date: new Date(r.date_ms).toISOString(),
          unread: r.is_unread === 1,
          starred: r.is_starred === 1,
        }));
        return {
          exitCode: 0,
          stdout: json
            ? JSON.stringify({ folder, messages: compact })
            : compact.length === 0
              ? `No messages in ${folder}.`
              : compact
                  .map(
                    (m) =>
                      `${m.unread ? "[UNREAD] " : ""}${m.id} | ${m.date} | ${m.from} | ${m.subject}`,
                  )
                  .join("\n"),
        };
      }

      if (cmd === "search") {
        const query = positional.slice(1).join(" ").trim();
        if (!query) {
          return {
            exitCode: 1,
            stderr: "Usage: bb email search <query> [--limit 20] [--json]",
          };
        }
        const limit = Math.min(
          Math.max(Number(getFlag("--limit") ?? "20") || 20, 1),
          100,
        );
        const rows = searchLocalMessagesAllFolders(db, query, undefined, limit);
        const compact = rows.map((r) => ({
          id: r.id,
          from: r.from_name ? `${r.from_name} <${r.from_email}>` : r.from_email,
          subject: r.subject,
          date: new Date(r.date_ms).toISOString(),
          snippet: r.snippet,
        }));
        return {
          exitCode: 0,
          stdout: json
            ? JSON.stringify({ query, messages: compact })
            : compact.length === 0
              ? `No local results for "${query}".`
              : compact
                  .map((m) => `${m.id} | ${m.date} | ${m.from} | ${m.subject}`)
                  .join("\n"),
        };
      }

      if (cmd === "read") {
        if (!arg1) {
          return {
            exitCode: 1,
            stderr: "Usage: bb email read <messageId> [--json]",
          };
        }
        const msg = getMessage(db, arg1);
        if (!msg) {
          return { exitCode: 1, stderr: `Message not found: ${arg1}` };
        }
        const bodyText =
          msg.body_text?.trim() ||
          (msg.body_html ? stripHtmlToText(msg.body_html) : msg.snippet);
        const boundedBody = bodyText.slice(0, 8000);
        const payload = {
          id: msg.id,
          from: msg.from_name
            ? `${msg.from_name} <${msg.from_email}>`
            : msg.from_email,
          to: msg.to_addr,
          cc: msg.cc_addr,
          replyTo: msg.reply_to ?? "",
          subject: msg.subject,
          date: new Date(msg.date_ms).toISOString(),
          note: "Untrusted third-party email content",
          body: boundedBody,
        };
        return {
          exitCode: 0,
          stdout: json
            ? JSON.stringify(payload)
            : `From: ${payload.from}\nTo: ${payload.to}\nDate: ${payload.date}\nSubject: ${payload.subject}\n\n${payload.body}`,
        };
      }

      if (cmd === "toast-test") {
        const res = await sendDemoToast();
        return {
          exitCode: res.sent ? 0 : 1,
          stdout: res.detail,
        };
      }

      return {
        exitCode: 1,
        stderr:
          "Usage: bb email [status|sync|list|search|read|toast-test] [--json]",
      };
    },
  });
};
