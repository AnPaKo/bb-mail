import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  countFoldersAll,
  countThreadMessagesForKeys,
  expandThreadMessagesForAction,
  findExistingImapMessage,
  initPragmas,
  listDrafts,
  listInboxMessages,
  MIGRATIONS,
  searchLocalMessagesAllFolders,
  upsertAccount,
  upsertDraft,
  upsertMessage,
  type MessageRow,
} from "../src/db.js";

const createTestDb = (): Database.Database => {
  const db = new Database(":memory:");
  initPragmas(db);
  for (const sql of MIGRATIONS) {
    db.exec(sql);
  }
  return db;
};

const seedAccount = (db: Database.Database, id = "acc1", email = "alice@example.com") => {
  upsertAccount(db, {
    id,
    email,
    color: "#3b82f6",
    display_name: "Alice",
    access_token_enc: "enc",
    refresh_token_enc: "enc",
    token_expires_at: Date.now() + 3600_000,
    history_id: "100",
    created_at: Date.now(),
  });
};

const makeRow = (id: string, overrides: Partial<MessageRow> = {}): MessageRow => ({
  id: `acc1:${id}`,
  account_id: "acc1",
  gmail_id: id,
  thread_id: `thr_${id}`,
  from_name: "Bob",
  from_email: "bob@example.com",
  to_addr: "alice@example.com",
  cc_addr: "",
  reply_to: "",
  subject: `Subject ${id}`,
  snippet: `Snippet for ${id}`,
  date_ms: 1700000000000,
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
  body_html: "<p>Large HTML body payload</p>",
  body_text: "Quarterly financial roadmap document",
  attachments_json: "[]",
  rfc_message_id: null,
  references_header: null,
  imap_uid: null,
  synced_at: Date.now(),
  ...overrides,
});

describe("SQLite db & FTS5 search", () => {
  it("runs all append-only migrations cleanly and computes consistent folder counts", () => {
    const db = createTestDb();
    seedAccount(db);
    upsertMessage(db, makeRow("m1", { in_inbox: 1, is_unread: 1, date_ms: 100 }));
    upsertMessage(db, makeRow("m2", { in_inbox: 1, is_unread: 0, is_starred: 1, date_ms: 200 }));
    upsertMessage(db, makeRow("m3", { in_inbox: 0, in_sent: 1, is_unread: 0, date_ms: 300 }));
    upsertMessage(db, makeRow("m4", { in_inbox: 0, in_trash: 1, is_unread: 0, date_ms: 400 }));
    upsertMessage(db, makeRow("m5", { in_inbox: 0, in_sent: 0, in_trash: 0, is_unread: 0, date_ms: 500 }));
    upsertMessage(db, makeRow("m6", { in_inbox: 0, in_spam: 1, is_unread: 0, date_ms: 600 }));

    const { totals: counts } = countFoldersAll(db);
    expect(counts.inbox).toBe(2);
    expect(counts.unread).toBe(1);
    expect(counts.starred).toBe(1);
    expect(counts.sent).toBe(1);
    expect(counts.trash).toBe(1);
    // Spam must NOT bleed into archive
    expect(counts.archive).toBe(1);

    // Summary list parity with counts
    expect(listInboxMessages(db, { folder: "inbox" })).toHaveLength(2);
    expect(listInboxMessages(db, { folder: "archive" })).toHaveLength(1);
    expect(listInboxMessages(db, { folder: "trash" })).toHaveLength(1);

    // Summary projection must NOT read full body_html/body_text blobs (projects NULL)
    const first = listInboxMessages(db, { folder: "inbox" })[0] as unknown as Record<string, unknown>;
    expect(first["body_html"]).toBeNull();
    expect(first["body_text"]).toBeNull();
    db.close();
  });

  it("supports FTS5 word search and special-character LIKE fallback", () => {
    const db = createTestDb();
    seedAccount(db);
    upsertMessage(
      db,
      makeRow("m1", {
        subject: "Invoice 2026 Q4",
        body_text: "Quarterly financial roadmap for engineering",
      }),
    );
    upsertMessage(
      db,
      makeRow("m2", {
        subject: "100% discount_offer",
        body_text: "Special promo code",
      }),
    );

    // FTS5 match on body_text
    const ftsHits = listInboxMessages(db, {
      folder: "inbox",
      query: "roadmap",
    });
    expect(ftsHits.map((m) => m.gmail_id)).toEqual(["m1"]);

    // LIKE fallback with % and _ metacharacters escaped properly
    const specialHits = listInboxMessages(db, {
      folder: "inbox",
      query: "100% discount_offer",
    });
    expect(specialHits.map((m) => m.gmail_id)).toEqual(["m2"]);

    // All-folder local search
    const allHits = searchLocalMessagesAllFolders(db, "financial");
    expect(allHits.map((m) => m.gmail_id)).toEqual(["m1"]);
    db.close();
  });

  it("scopes thread counts strictly to requested keys", () => {
    const db = createTestDb();
    seedAccount(db);
    upsertMessage(db, makeRow("m1", { thread_id: "thr_shared" }));
    upsertMessage(db, makeRow("m2", { thread_id: "thr_shared" }));
    upsertMessage(db, makeRow("m3", { thread_id: "thr_other" }));

    const counts = countThreadMessagesForKeys(db, [
      { account_id: "acc1", thread_id: "thr_shared" },
    ]);
    expect(counts["acc1:thr_shared"]).toBe(2);
    expect(counts["acc1:thr_other"]).toBeUndefined();
    db.close();
  });

  it("computes unread counters across Starred, Snoozed, Archive, and Trash folders", () => {
    const db = createTestDb();
    seedAccount(db);
    upsertMessage(db, makeRow("u1", { in_inbox: 1, is_unread: 1, is_starred: 1 }));
    upsertMessage(db, makeRow("u2", { in_inbox: 0, is_unread: 1, snoozed_until: Date.now() + 60_000 }));
    upsertMessage(db, makeRow("u3", { in_inbox: 0, in_sent: 0, in_trash: 0, is_unread: 1 }));
    upsertMessage(db, makeRow("u4", { in_inbox: 0, in_trash: 1, is_unread: 1 }));
    upsertMessage(db, makeRow("u5", { in_inbox: 0, in_trash: 1, is_unread: 0 }));

    const { totals, byAccount } = countFoldersAll(db);
    expect(totals.starred).toBe(1);
    expect(totals.starredUnread).toBe(1);
    expect(totals.snoozed).toBe(1);
    expect(totals.snoozedUnread).toBe(1);
    expect(totals.archive).toBe(1);
    expect(totals.archiveUnread).toBe(1);
    expect(totals.trash).toBe(2);
    expect(totals.trashUnread).toBe(1);
    expect(byAccount["acc1"]?.trashUnread).toBe(1);

    // Moving a snoozed message back into Inbox via sync clears snoozed_until
    upsertMessage(db, makeRow("u2", { in_inbox: 1, is_unread: 1, snoozed_until: null }));
    const after = countFoldersAll(db).totals;
    expect(after.snoozed).toBe(0);
    expect(after.inbox).toBe(2);
    db.close();
  });

  it("collapses multi-message threads into one card per folder, expands thread actions, and deduplicates IMAP restores", () => {
    const db = createTestDb();
    seedAccount(db);

    // 4 messages in one archived thread + 1 unread message in another Inbox thread
    upsertMessage(db, makeRow("a1", { thread_id: "thr_arch", in_inbox: 0, is_unread: 0, date_ms: 1000 }));
    upsertMessage(db, makeRow("a2", { thread_id: "thr_arch", in_inbox: 0, is_unread: 0, date_ms: 2000 }));
    upsertMessage(db, makeRow("a3", { thread_id: "thr_arch", in_inbox: 0, is_unread: 1, date_ms: 3000, is_starred: 1 }));
    upsertMessage(db, makeRow("a4", { thread_id: "thr_arch", in_inbox: 0, is_unread: 0, date_ms: 4000 }));
    upsertMessage(db, makeRow("i1", { thread_id: "thr_in", in_inbox: 1, is_unread: 1, date_ms: 5000, rfc_message_id: "<msg-i1@example.com>", imap_uid: 100, imap_mailbox: "INBOX" }));
    upsertMessage(db, makeRow("i2", { thread_id: "thr_in", in_inbox: 1, is_unread: 0, date_ms: 6000 }));

    // Archive list & counter collapse all 4 thread messages into ONE card with thread-level unread/starred
    const archiveRows = listInboxMessages(db, { folder: "archive" });
    expect(archiveRows).toHaveLength(1);
    expect(archiveRows[0]?.gmail_id).toBe("a4");
    expect(archiveRows[0]?.is_unread).toBe(1);
    expect(archiveRows[0]?.is_starred).toBe(1);

    const inboxRows = listInboxMessages(db, { folder: "inbox" });
    expect(inboxRows).toHaveLength(1);
    expect(inboxRows[0]?.gmail_id).toBe("i2");
    expect(inboxRows[0]?.is_unread).toBe(1);

    // Counts align with distinct thread cards
    const counts = countFoldersAll(db).totals;
    expect(counts.archive).toBe(1);
    expect(counts.archiveUnread).toBe(1);
    expect(counts.inbox).toBe(1);
    expect(counts.unread).toBe(1);

    // groupByThread=false returns every raw row (used by Ignore/Spam rule sweeps)
    expect(listInboxMessages(db, { folder: "inbox", groupByThread: false })).toHaveLength(2);

    // Expanding Archive -> Inbox restore grabs all 4 archived siblings of the thread
    const restoreTargets = expandThreadMessagesForAction(db, [archiveRows[0]!], "inbox");
    expect(restoreTargets.map((r) => r.gmail_id).sort()).toEqual(["a1", "a2", "a3", "a4"]);

    // IMAP dedup finds existing row by RFC Message-ID even when restore assigned a new UID (e.g. 205)
    const foundByRfc = findExistingImapMessage(db, "acc1", 205, "<msg-i1@example.com>");
    expect(foundByRfc?.id).toBe("acc1:i1");
    const foundByUid = findExistingImapMessage(db, "acc1", 100, null);
    expect(foundByUid?.id).toBe("acc1:i1");

    // Provider switch purges old provider's cached rows cleanly
    upsertAccount(db, {
      id: "acc1",
      email: "alice@example.com",
      color: "#3b82f6",
      display_name: "Alice",
      provider: "imap_smtp",
      access_token_enc: "",
      refresh_token_enc: "",
      token_expires_at: 0,
      created_at: Date.now(),
    });
    expect(listInboxMessages(db, { folder: "inbox" })).toHaveLength(0);
    expect(listInboxMessages(db, { folder: "archive" })).toHaveLength(0);
    db.close();
  });

  it("persists and restores draft attachments cleanly across save and reload", () => {
    const db = createTestDb();
    seedAccount(db);
    const sampleAtts = [
      {
        filename: "photo.jpg",
        mimeType: "image/jpeg",
        size: 1234,
        contentBase64: "AAAA",
      },
    ];
    upsertDraft(db, {
      id: "draft_att1",
      account_id: "acc1",
      to_addr: "bob@example.com",
      cc_addr: "",
      bcc_addr: "",
      subject: "With photo",
      body_text: "See attached",
      attachments_json: JSON.stringify(sampleAtts),
      reply_to_message_id: null,
      updated_at: Date.now(),
    });
    const loaded = listDrafts(db, "acc1");
    expect(loaded).toHaveLength(1);
    expect(JSON.parse(loaded[0]!.attachments_json ?? "[]")).toEqual(sampleAtts);
    db.close();
  });
});
