export type FolderTab =
  | "inbox"
  | "important"
  | "snoozed"
  | "sent"
  | "archive"
  | "trash";

export type TabKey = FolderTab | "drafts" | "rules" | "accounts";
export type MatchType = "list_id" | "sender" | "sender_subject" | "domain";

export interface LocalAttachment {
  filename: string;
  mimeType: string;
  size: number;
  contentBase64: string;
}

export interface PendingSendPayload {
  id: number;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  replyToMessageId?: string;
  draftId?: string;
  attachments: LocalAttachment[];
  secondsLeft: number;
}

export interface ImapPreset {
  id: string;
  label: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  hint?: string;
}

export const IMAP_PRESETS: ImapPreset[] = [
  {
    id: "gmail_app",
    label: "Gmail (App Pass)",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecure: true,
    hint: "Requires 2-Step Verification + Google App Password (OAuth2 above is recommended for server-side filters).",
  },
  {
    id: "outlook",
    label: "Outlook / 365",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpSecure: false,
    hint: "Note: Microsoft retired basic password auth for modern Outlook.com / Microsoft 365 accounts (only legacy basic-auth tenants work).",
  },
  {
    id: "icloud",
    label: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
    hint: "Create an App-Specific Password at appleid.apple.com -> Sign-In and Security.",
  },
  {
    id: "fastmail",
    label: "Fastmail",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.fastmail.com",
    smtpPort: 465,
    smtpSecure: true,
    hint: "Generate an App Password in Settings -> Privacy & Security -> Integrations.",
  },
  {
    id: "zoho",
    label: "Zoho",
    imapHost: "imap.zoho.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.zoho.com",
    smtpPort: 465,
    smtpSecure: true,
    hint: "Enable IMAP Access in Zoho Mail settings and use an App Password if 2FA is on.",
  },
  {
    id: "yandex",
    label: "Yandex",
    imapHost: "imap.yandex.ru",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.yandex.ru",
    smtpPort: 465,
    smtpSecure: true,
    hint: "Enable IMAP in Yandex Mail settings and generate an App Password in Yandex ID.",
  },
  {
    id: "mailru",
    label: "Mail.ru",
    imapHost: "imap.mail.ru",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.mail.ru",
    smtpPort: 465,
    smtpSecure: true,
    hint: "Create a Password for External Apps in Mail.ru ID -> Security.",
  },
  {
    id: "proton",
    label: "Proton Bridge",
    imapHost: "127.0.0.1",
    imapPort: 1143,
    imapSecure: false,
    smtpHost: "127.0.0.1",
    smtpPort: 1025,
    smtpSecure: false,
    hint: "Requires the local Proton Mail Bridge app running on this machine (copy Bridge password).",
  },
];

const MAIL_FOLDERS: FolderTab[] = [
  "inbox",
  "important",
  "snoozed",
  "sent",
  "archive",
  "trash",
];

export const isMailFolder = (tab: TabKey): tab is FolderTab =>
  (MAIL_FOLDERS as string[]).includes(tab);

export const isMacPlatform = (): boolean =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export const isImageAttachment = (att: {
  mimeType: string;
  filename: string;
}): boolean => {
  const mime = att.mimeType.toLowerCase();
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return true;
  return /\.(png|jpe?g|gif|webp|bmp|ico|avif|heic|heif)$/i.test(att.filename);
};

export type AttachmentPreviewKind =
  | "image"
  | "pdf"
  | "text"
  | "audio"
  | "video"
  | "other";

export const classifyAttachmentPreview = (att: {
  mimeType: string;
  filename: string;
}): AttachmentPreviewKind => {
  if (isImageAttachment(att)) return "image";
  const mime = (att.mimeType || "").toLowerCase();
  const name = att.filename || "";
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (
    mime.startsWith("audio/") ||
    /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(name)
  ) {
    return "audio";
  }
  if (
    mime.startsWith("video/") ||
    /\.(mp4|webm|mov|m4v|ogv)$/i.test(name)
  ) {
    return "video";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    /\.(txt|md|markdown|json|csv|tsv|log|xml|ya?ml|toml|ini|conf|cfg|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|h|hpp|cs|rb|php|sh|bash|zsh|ps1|sql|css|html?|svg|ics|vcf|eml|diff|patch)$/i.test(
      name,
    )
  ) {
    return "text";
  }
  return "other";
};

export interface AttachmentPreviewTarget {
  filename: string;
  mimeType: string;
  size: number;
  inlineUrl?: string;
  downloadUrl?: string;
  contentBase64?: string;
}

export const buildAttachmentUrl = (
  messageId: string,
  att: { attachmentId: string; filename: string; mimeType: string },
  inline = false,
): string =>
  `/api/v1/plugins/email/http/attachment?messageId=${encodeURIComponent(
    messageId,
  )}&attachmentId=${encodeURIComponent(
    att.attachmentId,
  )}&filename=${encodeURIComponent(att.filename)}${inline ? "&inline=1" : ""}`;

// Hoisted Intl singletons: eliminates up to 1,000 Intl.DateTimeFormat allocations per render!
const SHORT_TIME_FMT = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

const SHORT_DATE_YEAR_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const FULL_DATE_FMT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export const formatShortDate = (ms: number): string => {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return SHORT_TIME_FMT.format(d);
  return sameYear ? SHORT_DATE_FMT.format(d) : SHORT_DATE_YEAR_FMT.format(d);
};

export const formatFullDate = (ms: number): string =>
  ms ? FULL_DATE_FMT.format(new Date(ms)) : "";

export const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const extractGreetingName = (
  fromName: string,
  fromEmail: string,
): string | null => {
  const cleaned = fromName
    .replace(/\s+via\s+.+$/i, "")
    .replace(/^['"\s]+|['"\s]+$/g, "")
    .trim();
  if (!cleaned || cleaned.includes("@")) return null;
  if (
    /^(no-?reply|noreply|support|info|team|admin|hello|notifications?|alerts?|news|mailer|billing|legal|hr|sales)$/i.test(
      cleaned,
    )
  ) {
    return null;
  }
  const firstToken = cleaned.split(/[\s,|/]+/)[0] ?? "";
  if (firstToken.length < 2 || firstToken.length > 24) return null;
  if (
    fromEmail &&
    /^(no-?reply|noreply|mailer-daemon|donotreply)@/i.test(fromEmail)
  ) {
    return null;
  }
  return firstToken;
};

export const extractEmailAddresses = (raw: string): string[] => {
  if (!raw) return [];
  const matches = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase())));
};

/**
 * Splits a comma-separated recipient header (preserving commas inside double quotes)
 * and removes entries matching `ownEmail` so the mailbox owner isn't listed twice.
 */
export interface FilterableRule {
  kind: "unimportant" | "spam";
  matchType: "list_id" | "sender" | "sender_subject" | "domain";
  matchValue: string;
  subjectPattern: string | null;
  gmailQuery: string;
  gmailFilterId: string | null;
  description: string;
  accountEmail: string;
}

export const RULE_MATCH_TYPE_META: Record<
  FilterableRule["matchType"],
  { label: string; keywords: string }
> = {
  sender_subject: {
    label: "Sender + Subject",
    keywords: "sender subject sender_subject",
  },
  sender: {
    label: "Sender",
    keywords: "sender from",
  },
  list_id: {
    label: "Mailing List",
    keywords: "list list_id mailing list",
  },
  domain: {
    label: "Domain",
    keywords: "domain",
  },
};

export const filterRules = <T extends FilterableRule>(
  rules: T[],
  opts: {
    query: string;
    kindFilter: "all" | "unimportant" | "spam";
    accountFilter: string;
    matchTypeFilter: "all" | FilterableRule["matchType"];
  },
): T[] => {
  const terms = opts.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return rules.filter((r) => {
    if (opts.kindFilter !== "all" && r.kind !== opts.kindFilter) return false;
    if (
      opts.accountFilter !== "all" &&
      r.accountEmail.toLowerCase() !== opts.accountFilter.toLowerCase()
    ) {
      return false;
    }
    if (
      opts.matchTypeFilter !== "all" &&
      r.matchType !== opts.matchTypeFilter
    ) {
      return false;
    }
    if (terms.length === 0) return true;

    const meta = RULE_MATCH_TYPE_META[r.matchType];
    const haystack = [
      r.description,
      r.matchValue,
      r.subjectPattern ?? "",
      r.gmailQuery,
      r.accountEmail,
      r.kind === "spam" ? "spam purge" : "ignore unimportant trash",
      meta.label,
      meta.keywords,
      r.gmailFilterId
        ? `gmail server filter ${r.gmailFilterId}`
        : "local imap sync",
    ]
      .join(" ")
      .toLowerCase();

    return terms.every((t) => haystack.includes(t));
  });
};

export const splitOtherRecipients = (
  rawList: string,
  ownEmail: string,
): string[] => {
  if (!rawList.trim()) return [];
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < rawList.length; i += 1) {
    const ch = rawList[i]!;
    if (ch === '"' && rawList[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === "<") {
      angleDepth += 1;
      current += ch;
    } else if (!inQuotes && ch === ">" && angleDepth > 0) {
      angleDepth -= 1;
      current += ch;
    } else if (!inQuotes && angleDepth === 0 && ch === ",") {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);

  const ownLower = ownEmail.trim().toLowerCase();
  return parts.filter((entry) => {
    if (!ownLower) return true;
    const angleMatch = entry.match(/<([^>]+)>/);
    const addr = (angleMatch ? angleMatch[1]! : entry).trim().toLowerCase();
    return addr !== ownLower;
  });
};

const safeCodePoint = (cp: number, fallback: string): string =>
  Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff
    ? String.fromCodePoint(cp)
    : fallback;

export const decodeHtmlEntities = (raw: string): string => {
  if (!raw || !raw.includes("&")) return raw;
  return raw
    .replace(/&#(\d+);/g, (m, n: string) => safeCodePoint(Number(n), m))
    .replace(/&#x([0-9a-f]+);/gi, (m, h: string) =>
      safeCodePoint(parseInt(h, 16), m),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&amp;/g, "&");
};

export const stripHtmlPreview = (html: string): string =>
  html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const computeSnoozePresets = (): Array<{
  label: string;
  untilMs: number;
}> => {
  const now = new Date();
  const in3h = new Date(now.getTime() + 3 * 3600_000);

  const evening = new Date(now);
  evening.setHours(18, 0, 0, 0);
  let eveningLabel = "Today 18:00";
  if (evening.getTime() <= now.getTime() + 30 * 60_000) {
    evening.setDate(evening.getDate() + 1);
    eveningLabel = "Tomorrow 18:00";
  }

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  const nextMonday = new Date(now);
  const daysUntilMon = (8 - nextMonday.getDay()) % 7 || 7;
  nextMonday.setDate(nextMonday.getDate() + daysUntilMon);
  nextMonday.setHours(9, 0, 0, 0);

  return [
    { label: `In 3h (${formatShortDate(in3h.getTime())})`, untilMs: in3h.getTime() },
    { label: eveningLabel, untilMs: evening.getTime() },
    { label: "Tomorrow 09:00", untilMs: tomorrowMorning.getTime() },
    { label: "Next Mon 09:00", untilMs: nextMonday.getTime() },
  ];
};

export const readFilesAsAttachments = async (
  files: FileList | File[] | null,
): Promise<LocalAttachment[]> => {
  if (!files || files.length === 0) return [];
  const out: LocalAttachment[] = [];
  for (const file of Array.from(files)) {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error(`File "${file.name}" exceeds the 10 MB limit.`);
    }
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result ?? "");
        const idx = res.indexOf(",");
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
    out.push({
      filename: file.name || `pasted-image-${Date.now()}.png`,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      contentBase64: base64,
    });
  }
  return out;
};

export const buildQuotedReplyBlock = (
  fromLabel: string,
  dateMs: number,
  bodyText: string | null,
  bodyHtml: string | null,
  snippet: string,
): string => {
  const plain = (
    bodyText?.trim() ||
    (bodyHtml ? stripHtmlPreview(bodyHtml) : decodeHtmlEntities(snippet))
  ).slice(0, 2000);
  if (!plain) return "";
  const quoted = plain
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `\n\nOn ${formatFullDate(dateMs)}, ${fromLabel} wrote:\n${quoted}`;
};

/**
 * Builds inline Reply / AI Reply textarea content and caret offset so the cursor
 * lands on the 2nd empty line with 1 empty line above it and 1 empty line below it.
 */
export const buildReplyComposerContent = (opts: {
  presetBody?: string;
  greetingName: string | null;
  signature: string;
  quotedBlock: string;
}): { text: string; caret: number } => {
  const sigRaw = opts.signature.trim();
  const tailParts: string[] = [];
  if (sigRaw) tailParts.push(`--\n${sigRaw}`);
  const cleanQuote = opts.quotedBlock.trimStart();
  if (cleanQuote) tailParts.push(cleanQuote);
  const tail = tailParts.join("\n\n");

  if (opts.presetBody) {
    const cleanBody = opts.presetBody.replace(/\r\n/g, "\n").trim();
    const nlIdx = cleanBody.indexOf("\n");
    if (nlIdx > 0 && nlIdx <= 80) {
      const firstLine = cleanBody.slice(0, nlIdx).trimEnd();
      const rest = cleanBody.slice(nlIdx + 1).replace(/^\n+/, "");
      if (rest) {
        // Line 1: greeting | Line 2: empty | Line 3: caret | Line 4: empty | Line 5: AI body
        const body = `${firstLine}\n\n\n\n${rest}`;
        return {
          text: tail ? `${body}\n\n${tail}` : body,
          caret: firstLine.length + 2,
        };
      }
    }
    const body = `\n\n\n${cleanBody}`;
    return {
      text: tail ? `${body}\n\n${tail}` : body,
      caret: 1,
    };
  }

  if (opts.greetingName) {
    const greeting = `Hi ${opts.greetingName},`;
    // Line 1: greeting | Line 2: empty | Line 3: caret | Line 4: empty | Line 5: tail
    return {
      text: tail ? `${greeting}\n\n\n\n${tail}` : `${greeting}\n\n\n`,
      caret: greeting.length + 2,
    };
  }

  // No greeting: Line 1: empty | Line 2: caret | Line 3: empty | Line 4: tail
  return {
    text: tail ? `\n\n\n${tail}` : "\n\n",
    caret: 1,
  };
};
