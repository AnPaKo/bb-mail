import { resolveMx, resolveSrv } from "node:dns/promises";
import { createConnection } from "node:net";

export interface DetectedMailbox {
  email: string;
  alreadyConnected: boolean;
  kind: "gmail_oauth" | "imap_smtp";
  providerId: string;
  providerLabel: string;
  detectedVia: "domain" | "mx" | "srv" | "fallback";
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  hint: string | null;
}

interface ProviderProfile {
  kind: "gmail_oauth" | "imap_smtp";
  providerId: string;
  providerLabel: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  hint: string | null;
}

const GMAIL_PROFILE: ProviderProfile = {
  kind: "gmail_oauth",
  providerId: "gmail_oauth",
  providerLabel: "Gmail (Google OAuth2)",
  imapHost: "imap.gmail.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.gmail.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Recommended: Google OAuth2 gives full server-side filters (or switch to IMAP App Password).",
};

const WORKSPACE_PROFILE: ProviderProfile = {
  kind: "gmail_oauth",
  providerId: "google_workspace",
  providerLabel: "Google Workspace (Gmail OAuth2)",
  imapHost: "imap.gmail.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.gmail.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Detected Google MX records. Connect via Google OAuth2 (recommended) or switch to IMAP App Password.",
};

const ICLOUD_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "icloud",
  providerLabel: "iCloud Mail",
  imapHost: "imap.mail.me.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.mail.me.com",
  smtpPort: 587,
  smtpSecure: false,
  hint: "Requires an Apple App-Specific Password from appleid.apple.com.",
};

const FASTMAIL_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "fastmail",
  providerLabel: "Fastmail",
  imapHost: "imap.fastmail.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.fastmail.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Create a Fastmail App Password under Settings → Privacy & Security → Integrations.",
};

const ZOHO_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "zoho",
  providerLabel: "Zoho Mail",
  imapHost: "imap.zoho.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.zoho.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Enable IMAP in Zoho Mail Settings and use an App Password if 2FA is enabled.",
};

const YANDEX_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "yandex",
  providerLabel: "Yandex Mail",
  imapHost: "imap.yandex.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.yandex.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Enable IMAP in Yandex Mail settings and generate an App Password at id.yandex.ru.",
};

const MAILRU_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "mailru",
  providerLabel: "Mail.ru",
  imapHost: "imap.mail.ru",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.mail.ru",
  smtpPort: 465,
  smtpSecure: true,
  hint: "Generate an external-app password under Mail.ru Account Security.",
};

const PROTON_PROFILE = (bridgeListening: boolean): ProviderProfile => ({
  kind: "imap_smtp",
  providerId: "proton",
  providerLabel: bridgeListening
    ? "Proton Mail Bridge (running locally)"
    : "Proton Mail Bridge",
  imapHost: "127.0.0.1",
  imapPort: 1143,
  imapSecure: false,
  smtpHost: "127.0.0.1",
  smtpPort: 1025,
  smtpSecure: false,
  hint: bridgeListening
    ? "Local Proton Mail Bridge detected on 127.0.0.1:1143 — use your Bridge password."
    : "Requires the local Proton Mail Bridge app running on this machine (copy Bridge password).",
});

const OUTLOOK_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "outlook",
  providerLabel: "Outlook / Microsoft 365",
  imapHost: "outlook.office365.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.office365.com",
  smtpPort: 587,
  smtpSecure: false,
  hint: "Note: Microsoft retired basic IMAP password login for personal Outlook.com/Hotmail; works only on Exchange/365 servers with IMAP AUTH enabled.",
};

const MIGADU_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "migadu",
  providerLabel: "Migadu",
  imapHost: "imap.migadu.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "smtp.migadu.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: null,
};

const PRIVATEEMAIL_PROFILE: ProviderProfile = {
  kind: "imap_smtp",
  providerId: "privateemail",
  providerLabel: "Namecheap Private Email",
  imapHost: "mail.privateemail.com",
  imapPort: 993,
  imapSecure: true,
  smtpHost: "mail.privateemail.com",
  smtpPort: 465,
  smtpSecure: true,
  hint: null,
};

const PROTON_BRIDGE_LOCAL_PORTS = { imap: 1143, smtp: 1025 };

const isLocalPortOpen = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const sock = createConnection({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(350);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });

const withTimeout = async <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<T | null>([
      p.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const classifyMailboxFromDomainAndMx = (
  email: string,
  mxHosts: string[],
  bridgeListening = false,
  alreadyConnected = false,
): DetectedMailbox => {
  const cleanEmail = email.trim().toLowerCase();
  const domain = cleanEmail.split("@")[1] ?? "";

  const make = (
    p: ProviderProfile,
    detectedVia: DetectedMailbox["detectedVia"],
  ): DetectedMailbox => ({
    email: cleanEmail,
    alreadyConnected,
    ...p,
    detectedVia,
  });

  if (domain === "gmail.com" || domain === "googlemail.com") {
    return make(GMAIL_PROFILE, "domain");
  }
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") {
    return make(ICLOUD_PROFILE, "domain");
  }
  if (
    domain === "fastmail.com" ||
    domain === "fastmail.fm" ||
    domain === "fastmail.org"
  ) {
    return make(FASTMAIL_PROFILE, "domain");
  }
  if (domain === "zoho.com" || domain === "zohomail.com" || domain === "zohomail.eu") {
    return make(ZOHO_PROFILE, "domain");
  }
  if (
    domain === "yandex.ru" ||
    domain === "yandex.com" ||
    domain === "ya.ru" ||
    domain === "yandex.kz" ||
    domain === "yandex.by"
  ) {
    return make(YANDEX_PROFILE, "domain");
  }
  if (
    domain === "mail.ru" ||
    domain === "bk.ru" ||
    domain === "list.ru" ||
    domain === "inbox.ru"
  ) {
    return make(MAILRU_PROFILE, "domain");
  }
  if (domain === "proton.me" || domain === "protonmail.com" || domain === "pm.me") {
    return make(PROTON_PROFILE(bridgeListening), "domain");
  }
  if (
    domain === "outlook.com" ||
    domain === "hotmail.com" ||
    domain === "live.com" ||
    domain === "msn.com"
  ) {
    return make(OUTLOOK_PROFILE, "domain");
  }

  const lowerMx = mxHosts.map((h) => h.trim().toLowerCase().replace(/\.$/, ""));
  const hasMx = (re: RegExp) => lowerMx.some((h) => re.test(h));

  if (hasMx(/(?:^|\.)(?:google\.com|googlemail\.com)$/)) {
    return make(WORKSPACE_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)(?:protonmail\.ch|proton\.me)$/)) {
    return make(PROTON_PROFILE(bridgeListening), "mx");
  }
  if (hasMx(/(?:^|\.)(?:messagingengine\.com|fastmail\.com)$/)) {
    return make(FASTMAIL_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)(?:zoho\.com|zoho\.eu|zoho\.in|zohomail\.com)$/)) {
    return make(ZOHO_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)(?:yandex\.net|yandex\.ru)$/)) {
    return make(YANDEX_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)(?:mail\.ru|biz\.mail\.ru)$/)) {
    return make(MAILRU_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)icloud\.com$/)) {
    return make(ICLOUD_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)migadu\.com$/)) {
    return make(MIGADU_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)privateemail\.com$/)) {
    return make(PRIVATEEMAIL_PROFILE, "mx");
  }
  if (hasMx(/(?:^|\.)outlook\.com$/)) {
    return make(OUTLOOK_PROFILE, "mx");
  }

  // Fallback for custom mail servers
  const fallbackHost = domain ? `mail.${domain}` : "";
  return {
    email: cleanEmail,
    alreadyConnected,
    kind: "imap_smtp",
    providerId: "custom",
    providerLabel:
      lowerMx.length > 0
        ? `Custom Mail Server (MX: ${lowerMx[0]})`
        : "Custom IMAP / SMTP Server",
    detectedVia: "fallback",
    imapHost: fallbackHost,
    imapPort: 993,
    imapSecure: true,
    smtpHost: fallbackHost,
    smtpPort: 465,
    smtpSecure: true,
    hint: "Custom domain detected — verify IMAP/SMTP hosts or let AI Assistant detect exact settings.",
  };
};

export const detectMailboxProviders = async (
  rawEmails: string[],
  connectedEmails: Set<string>,
): Promise<DetectedMailbox[]> => {
  const unique = Array.from(
    new Set(
      rawEmails
        .map((e) => e.trim().toLowerCase())
        .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)),
    ),
  ).slice(0, 30);

  if (unique.length === 0) return [];

  const bridgeListening = await isLocalPortOpen(PROTON_BRIDGE_LOCAL_PORTS.imap);
  const mxCache = new Map<string, string[]>();

  const results = await Promise.all(
    unique.map(async (email) => {
      const alreadyConnected = connectedEmails.has(email);
      const domain = email.split("@")[1] ?? "";

      // Skip DNS lookup for known consumer domains
      const quick = classifyMailboxFromDomainAndMx(
        email,
        [],
        bridgeListening,
        alreadyConnected,
      );
      if (quick.detectedVia === "domain") return quick;

      let mxHosts = mxCache.get(domain);
      if (!mxHosts) {
        const records = await withTimeout(resolveMx(domain), 2_500);
        mxHosts = records
          ? [...records]
              .sort((a, b) => a.priority - b.priority)
              .map((r) => r.exchange)
          : [];
        mxCache.set(domain, mxHosts);
      }

      const byMx = classifyMailboxFromDomainAndMx(
        email,
        mxHosts,
        bridgeListening,
        alreadyConnected,
      );
      if (byMx.detectedVia === "mx") return byMx;

      // Try RFC 6186 SRV records for custom domains (_imaps._tcp / _submissions._tcp)
      const [imapsSrv, smtpSrv] = await Promise.all([
        withTimeout(resolveSrv(`_imaps._tcp.${domain}`), 2_000),
        withTimeout(resolveSrv(`_submissions._tcp.${domain}`), 2_000),
      ]);
      const imapRec = imapsSrv?.[0];
      const smtpRec = smtpSrv?.[0];
      if (imapRec?.name && imapRec.name !== ".") {
        return {
          ...byMx,
          providerLabel: `Custom Mail Server (${imapRec.name})`,
          detectedVia: "srv" as const,
          imapHost: imapRec.name.replace(/\.$/, ""),
          imapPort: imapRec.port || 993,
          imapSecure: (imapRec.port || 993) === 993,
          smtpHost:
            smtpRec?.name && smtpRec.name !== "."
              ? smtpRec.name.replace(/\.$/, "")
              : imapRec.name.replace(/\.$/, ""),
          smtpPort: smtpRec?.port || 465,
          smtpSecure: (smtpRec?.port || 465) === 465,
          hint: "Auto-detected via DNS SRV records.",
        };
      }

      return byMx;
    }),
  );

  return results;
};
