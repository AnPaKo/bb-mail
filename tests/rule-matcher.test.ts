import { describe, expect, it } from "vitest";
import type { MessageRow } from "../src/db.js";
import {
  buildRuleProposal,
  doesMessageMatchRule,
  extractDomain,
  extractListIdToken,
  isPrivateOrLocalHost,
  isPrivateOrLocalIp,
  isSecurityCodeEmail,
  normalizeSubjectPattern,
  parseGmailFilterToRule,
} from "../src/rule-matcher.js";

const makeMsg = (overrides: Partial<MessageRow> = {}): MessageRow => ({
  id: "acc1:m1",
  account_id: "acc1",
  gmail_id: "m1",
  thread_id: "t1",
  from_name: "Alerts Bot",
  from_email: "alerts@example.com",
  to_addr: "me@example.com",
  cc_addr: "",
  subject: "Deploy Notification #48219",
  snippet: "Done",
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
  body_text: "Done",
  attachments_json: "[]",
  rfc_message_id: null,
  references_header: null,
  imap_uid: null,
  synced_at: Date.now(),
  ...overrides,
});

describe("rule-matcher", () => {
  it("normalizes automated subjects with ticket numbers and status suffixes", () => {
    expect(normalizeSubjectPattern("Re: Deploy Alert #99412")).toBe(
      "Deploy Alert",
    );
    expect(normalizeSubjectPattern("Backup job - failed")).toBe("Backup job");
    expect(normalizeSubjectPattern("Weekly report 2026-12-03")).toBe(
      "Weekly report",
    );
    expect(normalizeSubjectPattern("UP | site-up")).toBe("site-up");
    expect(normalizeSubjectPattern("DOWN | site-up")).toBe("site-up");
    expect(normalizeSubjectPattern("[FIRING:1] ProbeJobDirsLeaked (probe warn)")).toBe(
      "ProbeJobDirsLeaked",
    );
    expect(normalizeSubjectPattern("[RESOLVED] ProbeJobDirsLeaked (probe warn)")).toBe(
      "ProbeJobDirsLeaked",
    );
    expect(normalizeSubjectPattern("[FIRING:1] ProbeLauncherPaused (probe page)")).toBe(
      "ProbeLauncherPaused",
    );
    expect(normalizeSubjectPattern("[FIRING:3] [CRITICAL] DiskSpaceLow: /var/log 94% (prod-eu)")).toBe(
      "DiskSpaceLow",
    );
    expect(normalizeSubjectPattern("ALERT: API latency high")).toBe(
      "API latency high",
    );
    expect(normalizeSubjectPattern("Hi")).toBeNull();

    // Universal structural "<Class Prefix>: <Variable Instance>" extraction across any service/language
    expect(
      normalizeSubjectPattern(
        "Canceled event: Weekly SMM Sync @ Wed Dec 30, 2026 21:00 - 21:30 (GMT+7) (user@example.com)",
      ),
    ).toBe("Canceled event");
    expect(
      normalizeSubjectPattern(
        "Canceled event with note: Standup @ Thu Dec 31, 2026 10:00 - 10:30 (UTC)",
      ),
    ).toBe("Canceled event");
    expect(
      normalizeSubjectPattern(
        "Updated invitation: Q1 Review @ Mon Jan 5, 2027 14:00 - 15:00 (GMT+7)",
      ),
    ).toBe("Updated invitation");
    expect(
      normalizeSubjectPattern(
        "Payment received: Invoice #4821 from Acme Corp",
      ),
    ).toBe("Payment received");
    expect(
      normalizeSubjectPattern(
        "Accepted: Design Sync @ Tue Jan 6, 2027 11:00 - 11:30 (GMT+7)",
      ),
    ).toBe("Accepted:");
    expect(
      normalizeSubjectPattern(
        "Отменено мероприятие: Планерка @ Ср 30 дек 2026",
      ),
    ).toBe("Отменено мероприятие");
    expect(
      normalizeSubjectPattern(
        "Новый комментарий: Задача NGD-3886",
      ),
    ).toBe("Новый комментарий");

    const calRule = buildRuleProposal(
      makeMsg({
        from_email: "calendar-notification@google.com",
        subject:
          "Canceled event: Weekly SMM Sync @ Wed Dec 30, 2026 21:00 - 21:30 (GMT+7) (user@example.com)",
      }),
    );
    expect(calRule.matchType).toBe("sender_subject");
    expect(calRule.subjectPattern).toBe("Canceled event");
    expect(
      doesMessageMatchRule(
        {
          from_email: "calendar-notification@google.com",
          subject: "Canceled event with note: Another Meeting @ Fri Jan 9, 2027 12:00",
          list_id: null,
        },
        {
          match_type: calRule.matchType,
          match_value: calRule.matchValue,
          subject_pattern: calRule.subjectPattern,
        },
      ),
    ).toBe(true);
    expect(
      doesMessageMatchRule(
        {
          from_email: "calendar-notification@google.com",
          subject: "Invitation: Important Client Call @ Fri Jan 9, 2027 15:00",
          list_id: null,
        },
        {
          match_type: calRule.matchType,
          match_value: calRule.matchValue,
          subject_pattern: calRule.subjectPattern,
        },
      ),
    ).toBe(false);

    // Ignoring "[FIRING:1] ProbeLauncherPaused (probe page)" must sweep sibling alerts
    // with different statuses/counts/metadata while NOT touching unrelated alerts
    const alertRule = buildRuleProposal(
      makeMsg({
        from_email: "alerts@example.com",
        subject: "[FIRING:1] ProbeLauncherPaused (probe page)",
      }),
    );
    expect(alertRule.matchType).toBe("sender_subject");
    expect(alertRule.subjectPattern).toBe("ProbeLauncherPaused");
    for (const sibling of [
      "[FIRING:1] ProbeLauncherPaused (probe page)",
      "[FIRING:4] ProbeLauncherPaused (probe warn)",
      "[RESOLVED] ProbeLauncherPaused (probe page)",
      "[RESOLVED] ProbeLauncherPaused",
    ]) {
      expect(
        doesMessageMatchRule(
          { from_email: "alerts@example.com", subject: sibling, list_id: null },
          {
            match_type: alertRule.matchType,
            match_value: alertRule.matchValue,
            subject_pattern: alertRule.subjectPattern,
          },
        ),
        `expected sibling "${sibling}" to match`,
      ).toBe(true);
    }
    expect(
      doesMessageMatchRule(
        {
          from_email: "alerts@example.com",
          subject: "[FIRING:1] DiskFull (probe page)",
          list_id: null,
        },
        {
          match_type: alertRule.matchType,
          match_value: alertRule.matchValue,
          subject_pattern: alertRule.subjectPattern,
        },
      ),
    ).toBe(false);

    // Existing legacy rules whose parentheses were stripped still match parenthesized subjects
    expect(
      doesMessageMatchRule(
        {
          from_email: "alerts@example.com",
          subject: "[FIRING:1] ProbeJobDirsLeaked (probe warn)",
          list_id: null,
        },
        {
          match_type: "sender_subject",
          match_value: "alerts@example.com",
          subject_pattern: "ProbeJobDirsLeaked probe warn",
        },
      ),
    ).toBe(true);

    // Issue tracker notifications collapse to tracker + project prefix so sibling tickets are swept together
    const jiraRule = buildRuleProposal(
      makeMsg({
        from_email: "jira@example.atlassian.net",
        subject: "[JIRA] (APP-3886) Config mismatch on staging",
      }),
    );
    expect(jiraRule.matchType).toBe("sender_subject");
    expect(jiraRule.subjectPattern).toBe("JIRA APP-");
    for (const sibling of [
      "[JIRA] (APP-3886) Config mismatch on staging",
      "[JIRA] (APP-3887) Migrate worker queue",
      "[JIRA] (APP-3832) Onboarding form redesign",
    ]) {
      expect(
        doesMessageMatchRule(
          {
            from_email: "jira@example.atlassian.net",
            subject: sibling,
            list_id: null,
          },
          {
            match_type: jiraRule.matchType,
            match_value: jiraRule.matchValue,
            subject_pattern: jiraRule.subjectPattern,
          },
        ),
        `expected Jira sibling "${sibling}" to match`,
      ).toBe(true);
    }
    expect(
      doesMessageMatchRule(
        {
          from_email: "jira@example.atlassian.net",
          subject: "[JIRA] (HR-14) New hire checklist",
          list_id: null,
        },
        {
          match_type: jiraRule.matchType,
          match_value: jiraRule.matchValue,
          subject_pattern: jiraRule.subjectPattern,
        },
      ),
    ).toBe(false);

    // GitHub / GitLab repo notifications collapse to org/repo
    expect(
      normalizeSubjectPattern("[GitHub] [acme/web-app] Run failed: CI - main"),
    ).toBe("acme/web-app");
    expect(normalizeSubjectPattern("[acme/web-app] Fix memory leak (#482)")).toBe(
      "acme/web-app",
    );

    // Ignoring "UP | site-up" must also sweep "DOWN | site-up" from the same sender
    const upRule = buildRuleProposal(
      makeMsg({ from_email: "alerts@healthchecks.io", subject: "UP | site-up" }),
    );
    expect(upRule.matchType).toBe("sender_subject");
    expect(upRule.subjectPattern).toBe("site-up");
    expect(
      doesMessageMatchRule(
        {
          from_email: "alerts@healthchecks.io",
          subject: "DOWN | site-up",
          list_id: null,
        },
        {
          match_type: upRule.matchType,
          match_value: upRule.matchValue,
          subject_pattern: upRule.subjectPattern,
        },
      ),
    ).toBe(true);
  });

  it("extracts and sanitizes List-ID tokens safely", () => {
    expect(extractListIdToken("News <weekly.news.example.com>")).toBe(
      "weekly.news.example.com",
    );
    expect(
      extractListIdToken('Evil <list" OR in:anywhere>'),
    ).toBe("listorinanywhere");
    expect(extractListIdToken(null)).toBeNull();
  });

  it("blocks Gmail query operator injection in from_email and subject", () => {
    // Invalid injected from_email must NOT fall back to a broad display-name Gmail filter
    const injectedEmail = makeMsg({
      from_email: 'attacker@evil.com" OR in:anywhere',
      from_name: 'Bad "OR in:anywhere"',
      subject: 'Invoice "OR label:inbox" #1234',
    });
    const invalidProp = buildRuleProposal(injectedEmail);
    expect(invalidProp.gmailQuery).toBe("");

    // Valid from_email with injected subject must strip quotes/backslashes cleanly
    const injectedSubject = makeMsg({
      from_email: "attacker@evil.com",
      subject: 'Invoice \\"OR label:inbox\\" #1234',
    });
    const proposal = buildRuleProposal(injectedSubject);
    expect(proposal.matchType).toBe("sender_subject");
    expect(proposal.subjectPattern).not.toContain('"');
    expect(proposal.subjectPattern).not.toContain("\\");
    expect((proposal.gmailQuery.match(/"/g) ?? []).length).toBe(4);
    expect(proposal.gmailQuery.startsWith('from:"attacker@evil.com" subject:"')).toBe(true);
    expect(proposal.gmailQuery.endsWith('"')).toBe(true);
  });

  it("defaults to sender_subject safely and supports explicit list_id / sender overrides", () => {
    // Even with a List-ID header, default is tightest Sender + Subject so other topics from the same list/sender aren't silenced
    const listMsg = makeMsg({ list_id: "<updates.example.com>", subject: "Weekly Product Digest" });
    const defaultProp = buildRuleProposal(listMsg);
    expect(defaultProp.matchType).toBe("sender_subject");
    expect(defaultProp.gmailQuery).toBe('from:"alerts@example.com" subject:"Weekly Product Digest"');

    // Explicit List-ID override still builds list:"..." cleanly
    const listProp = buildRuleProposal(listMsg, "list_id");
    expect(listProp.matchType).toBe("list_id");
    expect(listProp.gmailQuery).toBe('list:"updates.example.com"');
    expect(
      doesMessageMatchRule(listMsg, {
        match_type: listProp.matchType,
        match_value: listProp.matchValue,
        subject_pattern: listProp.subjectPattern,
      }),
    ).toBe(true);

    // Falls back to list_id / sender when subject is empty
    const noSubjList = buildRuleProposal(makeMsg({ list_id: "<updates.example.com>", subject: "" }));
    expect(noSubjList.matchType).toBe("list_id");
    const noSubjOnly = buildRuleProposal(makeMsg({ list_id: null, subject: "(no subject)" }));
    expect(noSubjOnly.matchType).toBe("sender");

    const subjMsg = makeMsg({ subject: "Build Pipeline #12345" });
    const subjProp = buildRuleProposal(subjMsg);
    expect(subjProp.matchType).toBe("sender_subject");
    expect(subjProp.subjectPattern).toBe("Build Pipeline");
    expect(
      doesMessageMatchRule(
        {
          from_email: "alerts@example.com",
          subject: "Build Pipeline #99999",
          list_id: null,
        },
        {
          match_type: subjProp.matchType,
          match_value: subjProp.matchValue,
          subject_pattern: subjProp.subjectPattern,
        },
      ),
    ).toBe(true);
    expect(
      doesMessageMatchRule(
        {
          from_email: "alerts@example.com",
          subject: "Unrelated Subject",
          list_id: null,
        },
        {
          match_type: subjProp.matchType,
          match_value: subjProp.matchValue,
          subject_pattern: subjProp.subjectPattern,
        },
      ),
    ).toBe(false);
  });

  it("accepts IDN/punycode domains and rejects invalid domains in extractDomain", () => {
    expect(extractDomain("user@sub.example.com")).toBe("sub.example.com");
    expect(extractDomain("user@xn--d1acufc.xn--p1ai")).toBe("xn--d1acufc.xn--p1ai");
    expect(extractDomain("user@evil.com OR in:inbox")).toBe("");
    expect(extractDomain("invalid")).toBe("");
  });

  it("blocks private/local IPv4, IPv6, RFC 6890 special ranges, CGNAT, and mapped IPv6 SSRF targets", () => {
    const blockedHosts = [
      "localhost",
      "sub.localhost",
      "printer.local",
      "metadata.internal",
      "127.0.0.1",
      "0.0.0.0",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "[::1]",
      "[fe80::1]",
      "fc00::1",
      "fd12:3456::1",
      "64:ff9b::1",
      "100::1",
      "2001:db8::1",
      "2001:0::1",
      "2001:10::1",
      "2002::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "[::ffff:169.254.169.254]",
      "::ffff:7f00:1",
    ];
    for (const host of blockedHosts) {
      expect(isPrivateOrLocalHost(host), `expected ${host} blocked`).toBe(true);
    }

    expect(isPrivateOrLocalIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrLocalIp("1.1.1.1")).toBe(false);
    expect(isPrivateOrLocalIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateOrLocalHost("unsubscribe.example.com")).toBe(false);
  });

  it("protects 2FA / security verification emails from broad sender/domain filters and parses server Gmail filters", () => {
    expect(isSecurityCodeEmail("[GitHub] Sudo email verification code")).toBe(true);
    expect(isSecurityCodeEmail("Ваш код подтверждения входа")).toBe(true);
    expect(isSecurityCodeEmail("Weekly product digest")).toBe(false);

    const secMsg = makeMsg({
      from_email: "noreply@github.com",
      subject: "[GitHub] Sudo email verification code",
    });
    // Even if caller tries to override to broad "sender" or "domain", security guard locks it to sender_subject
    const pSender = buildRuleProposal(secMsg, "sender");
    expect(pSender.matchType).toBe("sender_subject");
    expect(pSender.isSecurityCode).toBe(true);
    const pDomain = buildRuleProposal(secMsg, "domain");
    expect(pDomain.matchType).toBe("sender_subject");

    // Server Gmail filter parsing
    const trashFilter = parseGmailFilterToRule({
      id: "gf_1",
      criteria: { from: "noreply@github.com" },
      action: { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] },
    });
    expect(trashFilter?.kind).toBe("unimportant");
    expect(trashFilter?.matchType).toBe("sender");
    expect(trashFilter?.matchValue).toBe("noreply@github.com");

    const skipInboxFilter = parseGmailFilterToRule({
      id: "gf_2",
      criteria: { query: 'list:"news.example.com"' },
      action: { removeLabelIds: ["INBOX"] },
    });
    expect(skipInboxFilter?.matchType).toBe("list_id");
    expect(skipInboxFilter?.matchValue).toBe("news.example.com");

    // Harmless label-only filter is ignored
    const labelOnly = parseGmailFilterToRule({
      id: "gf_3",
      criteria: { from: "boss@example.com" },
      action: { addLabelIds: ["STARRED"] },
    });
    expect(labelOnly).toBeNull();
  });
});
