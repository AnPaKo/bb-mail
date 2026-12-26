import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { MessageRow, RuleMatchType, RuleRow } from "./db.js";

export interface RuleProposal {
  matchType: RuleMatchType;
  matchValue: string;
  subjectPattern: string | null;
  gmailQuery: string;
  criteria: { from?: string; query?: string; subject?: string };
  description: string;
  isSecurityCode?: boolean;
}

const SECURITY_CODE_SUBJECT_RE =
  /\b(?:verification\s+code|verify\s+your(?:\s+device|\s+identity|\s+email|\s+login)?|authentication\s+code|security\s+(?:code|alert)|login\s+code|sign[- ]?in\s+code|one[- ]?time\s+(?:code|password|passcode)|passcode|2fa|mfa|otp|sudo\s+email|confirm\s+your\s+identity)\b|код\s+(?:подтверждения|безопасности|доступа)|одноразовый\s+код|подтверждение\s+входа/i;

export const isSecurityCodeEmail = (subject: string): boolean =>
  SECURITY_CODE_SUBJECT_RE.test(subject);

export interface ParsedServerFilter {
  gmailFilterId: string;
  kind: "unimportant" | "spam";
  matchType: RuleMatchType;
  matchValue: string;
  subjectPattern: string | null;
  gmailQuery: string;
  description: string;
}

/**
 * Converts a Gmail API `/settings/filters` resource into a local Rule entry
 * if it hides incoming mail (adds TRASH/SPAM or removes INBOX).
 * Returns null for harmless labeling/starring filters.
 */
export const parseGmailFilterToRule = (filter: {
  id: string;
  criteria?: {
    from?: string;
    to?: string;
    subject?: string;
    query?: string;
  };
  action?: {
    addLabelIds?: string[];
    removeLabelIds?: string[];
  };
}): ParsedServerFilter | null => {
  if (!filter.id) return null;
  const add = filter.action?.addLabelIds ?? [];
  const rem = filter.action?.removeLabelIds ?? [];
  const isSpam = add.includes("SPAM");
  const isTrash = add.includes("TRASH");
  const skipsInbox = rem.includes("INBOX");
  if (!isSpam && !isTrash && !skipsInbox) return null;

  const kind: "unimportant" | "spam" = isSpam ? "spam" : "unimportant";
  const from = (filter.criteria?.from ?? "").trim();
  const subject = (filter.criteria?.subject ?? "").trim().replace(/^"+|"+$/g, "");
  const query = (filter.criteria?.query ?? "").trim();
  const to = (filter.criteria?.to ?? "").trim();

  const queryParts: string[] = [];
  if (from) queryParts.push(`from:"${from}"`);
  if (subject) queryParts.push(`subject:"${subject}"`);
  if (to) queryParts.push(`to:"${to}"`);
  if (query) queryParts.push(query);
  const combinedQuery = queryParts.join(" ").trim();
  if (!combinedQuery) return null;

  // Detect list:"..." or list:(...)
  const listMatch = query.match(/\blist\s*:\s*(?:"([^"]+)"|\(([^)]+)\)|([^\s)]+))/i);
  if (listMatch && !from && !subject) {
    const token = (listMatch[1] || listMatch[2] || listMatch[3] || "").trim().toLowerCase();
    if (token) {
      return {
        gmailFilterId: filter.id,
        kind,
        matchType: "list_id",
        matchValue: token,
        subjectPattern: null,
        gmailQuery: combinedQuery,
        description: `Mailing list ${token}`,
      };
    }
  }

  if (from && subject) {
    return {
      gmailFilterId: filter.id,
      kind,
      matchType: "sender_subject",
      matchValue: from.toLowerCase(),
      subjectPattern: subject,
      gmailQuery: combinedQuery,
      description: `${from.toLowerCase()} · subject "${subject}"`,
    };
  }

  if (from.startsWith("@") && from.length > 3) {
    const dom = from.slice(1).toLowerCase();
    return {
      gmailFilterId: filter.id,
      kind,
      matchType: "domain",
      matchValue: dom,
      subjectPattern: null,
      gmailQuery: combinedQuery,
      description: `Domain @${dom}`,
    };
  }

  if (from) {
    return {
      gmailFilterId: filter.id,
      kind,
      matchType: "sender",
      matchValue: from.toLowerCase(),
      subjectPattern: null,
      gmailQuery: combinedQuery,
      description: `Sender ${from.toLowerCase()}`,
    };
  }

  return {
    gmailFilterId: filter.id,
    kind,
    matchType: subject ? "sender_subject" : "sender",
    matchValue: to || query || "(Gmail filter)",
    subjectPattern: subject || null,
    gmailQuery: combinedQuery,
    description: `Gmail filter: ${combinedQuery.slice(0, 80)}`,
  };
};

const STRICT_EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z0-9-]{2,}$/i;
const STRICT_DOMAIN_RE = /^[a-z0-9.-]+\.[a-z0-9-]{2,}$/i;
const STRICT_LIST_TOKEN_RE = /^[a-z0-9._+-]{2,120}$/i;

export const extractDomain = (email: string): string => {
  const idx = email.lastIndexOf("@");
  const dom = idx >= 0 ? email.slice(idx + 1).trim().toLowerCase() : "";
  return STRICT_DOMAIN_RE.test(dom) ? dom : "";
};

export const extractListIdToken = (listId: string | null): string | null => {
  if (!listId) return null;
  const angle = listId.match(/<([^>]+)>/);
  const raw = (angle ? angle[1]! : listId).trim().toLowerCase();
  const sanitized = raw.replace(/[^a-z0-9._+-]/g, "");
  return STRICT_LIST_TOKEN_RE.test(sanitized) ? sanitized : null;
};

/**
 * Extracts the stable core essence of an automated notification/alert subject so
 * Ignore/Spam filters catch sibling alerts (e.g. "[FIRING:1] ProbeLauncherPaused (probe page)",
 * "[RESOLVED] ProbeLauncherPaused (probe warn)", "[FIRING:3] ProbeLauncherPaused")
 * instead of overfitting to transient status prefixes, counts, or parenthetical metadata.
 */
export const normalizeSubjectPattern = (subject: string): string | null => {
  let s = subject.trim();
  if (!s) return null;

  // Strip repeated Re:/Fwd:/Fw: prefixes
  s = s.replace(/^(?:(?:re|fwd|fw)\s*:\s*)+/i, "").trim();

  // Never collapse 2FA / security verification subjects into broad service/tracker prefixes
  if (!isSecurityCodeEmail(s)) {
    // Issue tracker + project key: "[JIRA] (PROJ-3886) Ticket title..." -> "JIRA PROJ-"
    const trackerProjectMatch = s.match(
      /^\[([A-Za-z][A-Za-z0-9._-]{1,24})\]\s*\(([A-Z][A-Z0-9_]{1,14})-\d+\)/,
    );
    if (trackerProjectMatch) {
      return `${trackerProjectMatch[1]!} ${trackerProjectMatch[2]!}-`;
    }

    // Bare bracketed or parenthesized issue key: "[PROJ-123] Fix..." or "(PROJ-123) Fix..." -> "PROJ-"
    const bareIssueKeyMatch = s.match(
      /^(?:\[([A-Z][A-Z0-9_]{1,14})-\d+\]|\(([A-Z][A-Z0-9_]{1,14})-\d+\))\s+\S/,
    );
    if (bareIssueKeyMatch) {
      const key = bareIssueKeyMatch[1] ?? bareIssueKeyMatch[2];
      if (key && key.length >= 2) {
        return `${key}-`;
      }
    }

    // GitHub / GitLab repo notifications: "[org/repo] Fix bug (#12)" or "[GitHub] [org/repo] Run failed" -> "org/repo"
    const repoMatch = s.match(
      /^(?:\[(?:GitHub|GitLab)\]\s*)?\[([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\]\s+\S/i,
    );
    if (repoMatch) {
      return repoMatch[1]!.slice(0, 60);
    }
  }

  // Strip stacked leading status / severity / environment tags in a loop
  const leadingBracketRe =
    /^\[(?:firing(?::\d+)?|resolved(?::\d+)?|alert|ok|up|down|critical|crit|warning|warn|error|err|failed|fail|passed|succeeded|success|recovered|recovery|triggered|incident|problem|info|notice|urgent|high|medium|low|p[0-4]|sev[0-5]|prod(?:uction)?|staging|stage|dev|qa)\]\s*/i;
  const leadingWordStatusRe =
    /^(?:up|down|firing(?::\d+)?|resolved(?::\d+)?|alert|ok|critical|crit|warning|warn|error|failed|passed|succeeded|success|recovered|recovery|triggered|incident|problem)\s*(?:[|:–—-]|\s+-\s+)\s*/i;

  let strippedLeadingStatus = false;
  for (let pass = 0; pass < 4; pass += 1) {
    const afterBracket = s.replace(leadingBracketRe, "").trim();
    if (afterBracket !== s) {
      strippedLeadingStatus = true;
      s = afterBracket;
      continue;
    }
    const afterWord = s.replace(leadingWordStatusRe, "").trim();
    if (afterWord !== s) {
      strippedLeadingStatus = true;
      s = afterWord;
      continue;
    }
    break;
  }

  // Universal structural class-prefix extraction ("<Class Prefix>: <Variable Instance>").
  // Works across any language & service (e.g. "Canceled event: Meeting @ Wed Dec 30...",
  // "Payment received: Invoice #4821", "Отменено мероприятие: Планерка @ ...",
  // "Accepted: Design Sync @ Tue Jan 6...") without hardcoding per-service word lists.
  if (!isSecurityCodeEmail(s)) {
    const classPrefixMatch = s.match(/^([^:()[\]{}<>@/#$%=+\d]{3,40}?)\s*:\s+(.{3,})$/);
    if (classPrefixMatch) {
      let prefix = classPrefixMatch[1]!.trim().replace(/\s+/g, " ");
      const instance = classPrefixMatch[2]!.trim();
      // Strip optional trailing modifiers like "with note" / "with comment"
      prefix = prefix.replace(/\s+with\s+(?:note|comment|details)$/i, "").trim();
      const words = prefix.split(" ").filter(Boolean);
      const isConversationalPrefix =
        /^(?:re|fw|fwd|aw|sv|отв|пересл|fyi|note|ps|p\.s\.|http|https|mailto|tel)$/i.test(
          prefix,
        );
      if (!isConversationalPrefix && prefix.length >= 4 && words.length >= 1 && words.length <= 4) {
        if (words.length >= 2) {
          // Multi-word prefix before ":" (e.g. "Canceled event", "Payment received", "Отменено мероприятие")
          return prefix;
        }
        // Single-word prefix before ":" — treat as a class prefix when the right-hand side
        // clearly carries structured instance metadata (date/@, #id, digits, parens, or path)
        if (/(?:@|#\d|\d|\([^)]+\)|\/)/.test(instance)) {
          const isCodeIdentifier =
            strippedLeadingStatus ||
            /[a-z][A-Z]|[_.]/.test(prefix);
          return isCodeIdentifier ? prefix : `${prefix}:`;
        }
      }
    }
  }

  // Strip trailing secondary metadata (parens, brackets, ticket/order IDs, hashes, statuses, dates, counts)
  // while preserving a meaningful core (>= 4 chars) before the suffix.
  const trailingPatterns: RegExp[] = [
    /\s+@\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{1,2}[./-]\d{1,2})\b.*$/i,
    /\s*#\d[\dA-Za-z-]*.*$/,
    /\s*\|\s*[0-9a-f]{6,}.*$/i,
    /\s+[-|:]\s*(?:failed|succeeded|passed|resolved|firing|triggered|recovered|error|ok|up|down)\b.*$/i,
    /\s+\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?.*$/,
    /\s+[-|]\s*\d+\s*(?:alerts?|errors?|failures?|items?|events?)\b.*$/i,
    /\s*\([^)]{1,60}\)\s*$/,
    /\s*\[[^\]]{1,40}\]\s*$/,
  ];

  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const re of trailingPatterns) {
      const candidate = s.replace(re, "").trim();
      if (candidate !== s && candidate.length >= 4) {
        s = candidate;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // For identifier-style alert subjects like "DiskSpaceLow: /var/log 92%" or "HighLatency: api-03.prod",
  // strip the variable host/path/numeric detail after ":" when the left-hand core is a clear identifier
  const colonDetailMatch = s.match(
    /^([A-Za-z][A-Za-z0-9_.-]{3,59})\s*:\s*(.+)$/,
  );
  if (colonDetailMatch) {
    const core = colonDetailMatch[1]!.trim();
    const detail = colonDetailMatch[2]!.trim();
    if (/(?:\d|\/|=|%|\b(?:prod|staging|dev|node|host|pod|eu|us|ap)\b)/i.test(detail)) {
      s = core;
    }
  }

  s = s.replace(/^[-|:–—\s]+|[-|:–—\s]+$/g, "").trim();
  const minLen = strippedLeadingStatus ? 3 : 6;
  if (s.length < minLen) return null;
  return s.slice(0, 60);
};

const normalizeForRuleMatch = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[\r\n\0"(){}[\]\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const sanitizeGmailQueryToken = (s: string): string =>
  s
    .replace(/[\r\n\0"(){}[\]\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const buildRuleProposal = (
  msg: MessageRow,
  overrideType?: RuleMatchType,
): RuleProposal => {
  const listToken = extractListIdToken(msg.list_id);
  const rawSender = msg.from_email.trim().toLowerCase();
  const sender = STRICT_EMAIL_RE.test(rawSender) ? rawSender : "";
  const domain = extractDomain(sender);
  const rawCleanedSubject = msg.subject
    .trim()
    .replace(/^(re|fwd|fw)\s*:\s*/i, "")
    .trim();
  const isPlaceholderSubject =
    !rawCleanedSubject || /^\(no subject\)$/i.test(rawCleanedSubject);
  const subjectPattern = isPlaceholderSubject
    ? null
    : (normalizeSubjectPattern(msg.subject) ??
      (sanitizeGmailQueryToken(rawCleanedSubject).slice(0, 60) || null));

  const isSecurityCode = isSecurityCodeEmail(msg.subject);

  let matchType: RuleMatchType = overrideType ?? "sender_subject";
  // Guard: never allow a broad sender/domain/list filter to be created from a 2FA / verification code email
  if (isSecurityCode && sender && subjectPattern) {
    matchType = "sender_subject";
  } else if (!overrideType) {
    if (sender && subjectPattern) {
      matchType = "sender_subject";
    } else if (listToken) {
      matchType = "list_id";
    } else if (sender) {
      matchType = "sender";
    } else if (domain) {
      matchType = "domain";
    }
  }

  if (matchType === "list_id" && listToken) {
    const query = `list:"${listToken}"`;
    return {
      matchType: "list_id",
      matchValue: listToken,
      subjectPattern: null,
      gmailQuery: query,
      criteria: { query },
      description: `Mailing list ${listToken}`,
    };
  }

  if (matchType === "domain" && domain) {
    const query = `from:"@${domain}"`;
    return {
      matchType: "domain",
      matchValue: domain,
      subjectPattern: null,
      gmailQuery: query,
      criteria: { from: `@${domain}` },
      description: `Domain @${domain}`,
    };
  }

  if (matchType === "sender_subject" && sender && subjectPattern) {
    const safeSubj = sanitizeGmailQueryToken(subjectPattern);
    if (safeSubj) {
      const query = `from:"${sender}" subject:"${safeSubj}"`;
      return {
        matchType: "sender_subject",
        matchValue: sender,
        subjectPattern: safeSubj,
        gmailQuery: query,
        criteria: { from: sender, subject: `"${safeSubj}"` },
        description: `${sender} · subject "${safeSubj}"`,
        isSecurityCode,
      };
    }
  }

  // Fallback: exact validated sender only (never build broad filters from unvalidated display names)
  const query = sender ? `from:"${sender}"` : "";
  return {
    matchType: "sender",
    matchValue: sender,
    subjectPattern: null,
    gmailQuery: query,
    criteria: sender ? { from: sender } : {},
    description: sender ? `Sender ${sender}` : "Unknown sender",
    isSecurityCode,
  };
};

export const doesMessageMatchRule = (
  msg: {
    from_email: string;
    subject: string;
    list_id: string | null;
  },
  rule: Pick<RuleRow, "match_type" | "match_value" | "subject_pattern">,
): boolean => {
  const fromLower = msg.from_email.trim().toLowerCase();
  const valLower = rule.match_value.trim().toLowerCase();
  if (!valLower) return false;
  if (rule.match_type === "list_id") {
    const token = extractListIdToken(msg.list_id);
    return token === valLower;
  }
  if (rule.match_type === "domain") {
    return extractDomain(fromLower) === valLower;
  }
  if (rule.match_type === "sender_subject") {
    const pat = (rule.subject_pattern ?? "").trim().toLowerCase();
    if (fromLower !== valLower || pat.length === 0) return false;
    if (msg.subject.toLowerCase().includes(pat)) return true;
    const normPat = normalizeForRuleMatch(pat);
    return (
      normPat.length > 0 &&
      normalizeForRuleMatch(msg.subject).includes(normPat)
    );
  }
  return fromLower === valLower;
};

const isPrivateIpv4 = (ip: string): boolean => {
  const octets = ip.split(".").map((p) => Number(p));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark 198.18.0.0/15
  if (a >= 224) return true; // multicast / reserved
  return false;
};

const parseIpv6ToBigInt = (raw: string): bigint | null => {
  // Handle trailing dotted IPv4 inside IPv6 (e.g. ::ffff:127.0.0.1 or ::127.0.0.1)
  let ip = raw.toLowerCase();
  const lastColon = ip.lastIndexOf(":");
  if (lastColon >= 0 && ip.includes(".")) {
    const v4Part = ip.slice(lastColon + 1);
    const octs = v4Part.split(".").map(Number);
    if (
      octs.length !== 4 ||
      octs.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const [a, b, c, d] = octs as [number, number, number, number];
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;

  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
};

const isPrivateIpv6 = (ip: string): boolean => {
  const n = parseIpv6ToBigInt(ip);
  if (n === null) return true;
  // ::/128 (unspecified) and ::1/128 (loopback)
  if (n === 0n || n === 1n) return true;
  // ::/96 (deprecated IPv4-compatible IPv6, e.g. ::127.0.0.1)
  if (n >> 32n === 0n) {
    const v4 = Number(n & 0xffffffffn);
    const dotted = `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`;
    return isPrivateIpv4(dotted);
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6, compressed or expanded 0:0:0:0:0:ffff:...)
  if (n >> 32n === 0xffffn) {
    const v4 = Number(n & 0xffffffffn);
    const dotted = `${(v4 >>> 24) & 255}.${(v4 >>> 16) & 255}.${(v4 >>> 8) & 255}.${v4 & 255}`;
    return isPrivateIpv4(dotted);
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (n >> 32n === 0x0064ff9b0000000000000000n) return true;
  // 100::/64 (discard-only)
  if (n >> 64n === 0x0100000000000000n) return true;
  // 2001::/32 (Teredo), 2001:db8::/32 (documentation), 2001:10::/28 (ORCHID)
  const top32 = n >> 96n;
  if (top32 === 0x20010000n || top32 === 0x20010db8n) return true;
  if (n >> 100n === 0x2001001n) return true;
  // 2002::/16 (6to4)
  if (n >> 112n === 0x2002n) return true;
  // fc00::/7 (unique local), fe80::/10 (link-local), ff00::/8 (multicast)
  if (n >> 121n === 0x7en) return true;
  if (n >> 118n === 0x3fan) return true;
  if (n >> 120n === 0xffn) return true;
  return false;
};

export const isPrivateOrLocalIp = (rawIp: string): boolean => {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const ver = isIP(ip);
  if (ver === 4) {
    return isPrivateIpv4(ip);
  }
  if (ver === 6) {
    return isPrivateIpv6(ip);
  }
  return false;
};

export const isPrivateOrLocalHost = (hostname: string): boolean => {
  const stripped = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!stripped) return true;
  if (
    stripped === "localhost" ||
    stripped.endsWith(".localhost") ||
    stripped.endsWith(".local") ||
    stripped.endsWith(".internal") ||
    stripped.endsWith(".arpa")
  ) {
    return true;
  }
  if (isIP(stripped) !== 0) {
    return isPrivateOrLocalIp(stripped);
  }
  return false;
};

export const resolvePublicHostIp = async (
  hostname: string,
): Promise<{ address: string; family: 4 | 6 } | null> => {
  if (isPrivateOrLocalHost(hostname)) return null;
  const stripped = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const ipVer = isIP(stripped);
  if (ipVer === 4 || ipVer === 6) {
    return isPrivateOrLocalIp(stripped)
      ? null
      : { address: stripped, family: ipVer };
  }
  try {
    const records = await lookup(stripped, { all: true });
    if (records.length === 0) return null;
    if (records.some((r) => isPrivateOrLocalIp(r.address))) return null;
    const first = records[0];
    if (!first || (first.family !== 4 && first.family !== 6)) return null;
    return { address: first.address, family: first.family };
  } catch {
    return null;
  }
};
