import { describe, expect, it, vi } from "vitest";
import { ActivityLogBuffer } from "../src/activity-log.js";
import type { MessageRow } from "../src/db.js";
import { tryOneClickUnsubscribe } from "../src/rules.js";
import { filterRules } from "../src/ui/format.js";

const makeMsg = (overrides: Partial<MessageRow> = {}): MessageRow => ({
  id: "acc1:u1",
  account_id: "acc1",
  gmail_id: "u1",
  thread_id: "t1",
  from_name: "Newsletter",
  from_email: "news@example.com",
  to_addr: "me@example.com",
  cc_addr: "",
  subject: "Weekly Digest",
  snippet: "News",
  date_ms: Date.now(),
  is_unread: 1,
  in_inbox: 1,
  in_sent: 0,
  in_trash: 0,
  in_spam: 0,
  is_starred: 0,
  snoozed_until: null,
  labels_json: "[]",
  list_id: null,
  list_unsubscribe: null,
  list_unsubscribe_post: null,
  has_attachments: 0,
  body_html: null,
  body_text: "News",
  attachments_json: "[]",
  rfc_message_id: null,
  references_header: null,
  imap_uid: null,
  synced_at: Date.now(),
  ...overrides,
});

describe("ActivityLogBuffer", () => {
  it("enforces ring-buffer capacity, monotonic IDs, listeners, and clear", () => {
    const onPush = vi.fn();
    const buf = new ActivityLogBuffer(3, onPush);
    const e1 = buf.push("info", "sync", "first", "a@example.com");
    buf.push("warn", "action", "second");
    buf.push("error", "send", "third", "b@example.com");
    const e4 = buf.push("info", "rule", "fourth");

    expect(e1.id).toBe(1);
    expect(e4.id).toBe(4);
    expect(onPush).toHaveBeenCalledTimes(4);

    const items = buf.list(10);
    expect(items.map((x) => x.message)).toEqual(["second", "third", "fourth"]);
    expect(items[0]?.accountEmail).toBeNull();
    expect(items[1]?.accountEmail).toBe("b@example.com");

    expect(buf.list(2).map((x) => x.message)).toEqual(["third", "fourth"]);

    buf.clear();
    expect(buf.list()).toEqual([]);
  });
});

describe("tryOneClickUnsubscribe", () => {
  it("returns none when no List-Unsubscribe header is present", async () => {
    const res = await tryOneClickUnsubscribe(makeMsg({ list_unsubscribe: null }));
    expect(res.status).toBe("none");
  });

  it("returns mailto-only when only a mailto target is advertised", async () => {
    const res = await tryOneClickUnsubscribe(
      makeMsg({ list_unsubscribe: "<mailto:unsub@example.com?subject=unsubscribe>" }),
    );
    expect(res.status).toBe("mailto-only");
    expect(res.mailto).toBe("mailto:unsub@example.com?subject=unsubscribe");
  });

  it("returns web-link-only when HTTPS URL is present without List-Unsubscribe-Post", async () => {
    const res = await tryOneClickUnsubscribe(
      makeMsg({
        list_unsubscribe: "<https://unsubscribe.example.com/optout?id=42>",
        list_unsubscribe_post: null,
      }),
    );
    expect(res.status).toBe("web-link-only");
    expect(res.url).toBe("https://unsubscribe.example.com/optout?id=42");
  });

  it("blocks private/loopback SSRF targets on RFC 8058 one-click POST", async () => {
    const res = await tryOneClickUnsubscribe(
      makeMsg({
        list_unsubscribe: "<https://127.0.0.1:8443/internal-hook>",
        list_unsubscribe_post: "List-Unsubscribe=One-Click",
      }),
    );
    expect(res.status).toBe("failed");
    expect(res.detail).toMatch(/private|local/i);
  });

  it("rejects insecure non-HTTPS unsubscribe targets", async () => {
    const res = await tryOneClickUnsubscribe(
      makeMsg({
        list_unsubscribe: "<http://unsubscribe.example.com/optout>",
        list_unsubscribe_post: "List-Unsubscribe=One-Click",
      }),
    );
    expect(res.status).toBe("none");
  });

  it("filters rules across sender, subject, mailbox, kind, match type, and query terms", () => {
    const sample = [
      {
        id: 1,
        kind: "unimportant" as const,
        matchType: "sender_subject" as const,
        matchValue: "alerts@healthchecks.io",
        subjectPattern: "site-up",
        gmailQuery: 'from:"alerts@healthchecks.io" subject:"site-up"',
        gmailFilterId: null,
        description: 'alerts@healthchecks.io · subject "site-up"',
        accountEmail: "ops@example.com",
      },
      {
        id: 2,
        kind: "spam" as const,
        matchType: "domain" as const,
        matchValue: "promo-spam.test",
        subjectPattern: null,
        gmailQuery: 'from:"@promo-spam.test"',
        gmailFilterId: "gf_123",
        description: "Domain @promo-spam.test",
        accountEmail: "sales@example.com",
      },
    ];

    expect(
      filterRules(sample, {
        query: "site-up ops@example.com",
        kindFilter: "all",
        accountFilter: "all",
        matchTypeFilter: "all",
      }).map((r) => r.id),
    ).toEqual([1]);

    expect(
      filterRules(sample, {
        query: "spam gmail",
        kindFilter: "all",
        accountFilter: "all",
        matchTypeFilter: "all",
      }).map((r) => r.id),
    ).toEqual([2]);

    expect(
      filterRules(sample, {
        query: "",
        kindFilter: "spam",
        accountFilter: "sales@example.com",
        matchTypeFilter: "domain",
      }).map((r) => r.id),
    ).toEqual([2]);
  });
});
