import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type Database from "better-sqlite3";
import type { TokenCrypto } from "./crypto.js";
import {
  ACCOUNT_COLORS,
  getAccount,
  getAccountByEmail,
  listAccounts,
  upsertAccount,
  upsertMessage,
  type AccountRow,
  type AttachmentMeta,
  type MessageRow,
} from "./db.js";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const OAUTH_SCOPES = [
  "https://mail.google.com/",
  "https://www.googleapis.com/auth/gmail.settings.basic",
].join(" ");

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
}

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

interface GmailMessageResource {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  payload?: GmailPart;
}

const base64UrlDecode = (data: string): Buffer => {
  const padded = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(padded, "base64");
}

const base64UrlEncode = (buf: Buffer): string => {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export const parseFromHeader = (raw: string): { name: string; email: string } => {
  const trimmed = raw.trim();
  const angleMatch = trimmed.match(/^(.*?)<([^<>@\s]+@[^<>@\s]+)>$/);
  if (angleMatch) {
    const name = angleMatch[1]!.trim().replace(/^["']|["']$/g, "");
    const email = angleMatch[2]!.trim().toLowerCase();
    return { name: name || email, email };
  }
  const emailMatch = trimmed.match(/([^\s<>]+@[^\s<>]+)/);
  if (emailMatch) {
    const email = emailMatch[1]!.trim().toLowerCase();
    return { name: email, email };
  }
  return { name: trimmed || "Unknown", email: "" };
}

const getHeader = (headers: GmailHeader[] | undefined, name: string): string => {
  if (!headers) return "";
  const lower = name.toLowerCase();
  const found = headers.find((h) => h.name.toLowerCase() === lower);
  return found?.value ?? "";
}

export const SAFE_INLINE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
  "image/avif",
]);

const inferImageMime = (mime: string, filename: string): string | null => {
  const lower = mime.toLowerCase().trim();
  if (SAFE_INLINE_IMAGE_MIMES.has(lower)) {
    return lower === "image/jpg" ? "image/jpeg" : lower;
  }
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "ico":
      return "image/x-icon";
    case "avif":
      return "image/avif";
    default:
      return null;
  }
}

const extractBodyAndAttachments = (
  payload: GmailPart | undefined,
  messageKey: string,
): {
  html: string | null;
  text: string | null;
  attachments: AttachmentMeta[];
  cidMap: Map<string, string>;
} => {
  let html: string | null = null;
  let text: string | null = null;
  const attachments: AttachmentMeta[] = [];
  const cidMap = new Map<string, string>();
  const locationMap = new Map<string, string>();

  const walk = (part: GmailPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? "").toLowerCase();
    const filename = (part.filename ?? "").trim();
    const contentId = getHeader(part.headers, "Content-ID")
      .trim()
      .replace(/^<|>$/g, "");
    const contentLocation = getHeader(part.headers, "Content-Location").trim();
    const disposition = getHeader(part.headers, "Content-Disposition").toLowerCase();
    const imageMime = inferImageMime(mime, filename);

    if ((contentId || contentLocation) && imageMime) {
      let imgSrc: string | null = null;
      if (part.body?.data) {
        imgSrc = `data:${imageMime};base64,${base64UrlDecode(part.body.data).toString("base64")}`;
      } else if (part.body?.attachmentId) {
        imgSrc = `/api/v1/plugins/email/http/attachment?messageId=${encodeURIComponent(
          messageKey,
        )}&attachmentId=${encodeURIComponent(
          part.body.attachmentId,
        )}&filename=${encodeURIComponent(
          filename || "inline-image",
        )}&mimeType=${encodeURIComponent(imageMime)}&inline=1`;
      }
      if (imgSrc) {
        if (contentId) cidMap.set(contentId, imgSrc);
        if (contentLocation) locationMap.set(contentLocation, imgSrc);
      }
      // Only also list in attachments bar if explicitly marked as attachment
      if (part.body?.attachmentId && filename && disposition.startsWith("attachment")) {
        attachments.push({
          attachmentId: part.body.attachmentId,
          filename,
          mimeType: imageMime || mime || "application/octet-stream",
          size: part.body.size ?? 0,
        });
      }
    } else if (part.body?.attachmentId && filename) {
      attachments.push({
        attachmentId: part.body.attachmentId,
        filename,
        mimeType: mime || "application/octet-stream",
        size: part.body.size ?? 0,
      });
    } else if (
      mime === "text/html" &&
      part.body?.data &&
      !disposition.startsWith("attachment")
    ) {
      const decoded = base64UrlDecode(part.body.data).toString("utf8");
      html = html ? `${html}\n${decoded}` : decoded;
    } else if (
      mime === "text/plain" &&
      part.body?.data &&
      !disposition.startsWith("attachment")
    ) {
      const decoded = base64UrlDecode(part.body.data).toString("utf8");
      text = text ? `${text}\n${decoded}` : decoded;
    }

    if (part.parts) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  };

  walk(payload);

  if (html && (cidMap.size > 0 || locationMap.size > 0)) {
    let resolved: string = html;
    // Sort CIDs longest-first so cid:img1 cannot corrupt cid:img10
    const sortedCids = Array.from(cidMap.entries()).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [cid, imgSrc] of sortedCids) {
      const variants = new Set([cid, encodeURIComponent(cid)]);
      for (const variant of variants) {
        const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`cid:${escaped}(?=["'\\s)>]|$)`, "gi");
        resolved = resolved.replace(re, () => imgSrc);
      }
    }
    for (const [loc, imgSrc] of locationMap) {
      const escaped = loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(["'])${escaped}\\1`, "gi");
      resolved = resolved.replace(re, (_m, q: string) => `${q}${imgSrc}${q}`);
    }
    html = resolved;
  }

  return { html, text, attachments, cidMap };
}

export const gmailResourceToRow = (
  accountId: string,
  res: GmailMessageResource,
): MessageRow => {
  const headers = res.payload?.headers;
  const from = parseFromHeader(getHeader(headers, "From"));
  const to = getHeader(headers, "To");
  const cc = getHeader(headers, "Cc");
  const replyTo = getHeader(headers, "Reply-To").trim();
  const subject = getHeader(headers, "Subject") || "(No subject)";
  const listId = getHeader(headers, "List-Id").trim() || null;
  const listUnsub = getHeader(headers, "List-Unsubscribe").trim() || null;
  const listUnsubPost =
    getHeader(headers, "List-Unsubscribe-Post").trim() || null;
  const rfcMessageId = getHeader(headers, "Message-ID").trim() || null;
  const referencesHeader = getHeader(headers, "References").trim() || null;
  const labels = res.labelIds ?? [];
  const isUnread = labels.includes("UNREAD") ? 1 : 0;
  const isStarred = labels.includes("STARRED") ? 1 : 0;
  const inTrash = labels.includes("TRASH") ? 1 : 0;
  const inSpam = labels.includes("SPAM") ? 1 : 0;
  const inSent = labels.includes("SENT") && !inTrash ? 1 : 0;
  const inInbox = labels.includes("INBOX") && !inTrash && !inSpam ? 1 : 0;
  const messageKey = `${accountId}:${res.id}`;
  const { html, text, attachments } = extractBodyAndAttachments(
    res.payload,
    messageKey,
  );

  const parsedInternalDate = Number(res.internalDate);
  const safeDateMs =
    Number.isFinite(parsedInternalDate) && parsedInternalDate > 0
      ? parsedInternalDate
      : Date.now();
  return {
    id: messageKey,
    account_id: accountId,
    gmail_id: res.id,
    thread_id: res.threadId,
    from_name: from.name,
    from_email: from.email,
    to_addr: to,
    cc_addr: cc,
    reply_to: replyTo,
    subject,
    snippet: res.snippet ?? "",
    date_ms: safeDateMs,
    is_unread: isUnread,
    in_inbox: inInbox,
    in_sent: inSent,
    in_trash: inTrash,
    in_spam: inSpam,
    is_starred: isStarred,
    snoozed_until: null,
    labels_json: JSON.stringify(labels),
    list_id: listId,
    list_unsubscribe: listUnsub,
    list_unsubscribe_post: listUnsubPost,
    has_attachments: attachments.length > 0 ? 1 : 0,
    body_html: html,
    body_text: text,
    attachments_json: JSON.stringify(attachments),
    rfc_message_id: rfcMessageId,
    references_header: referencesHeader,
    imap_uid: null,
    synced_at: Date.now(),
  };
}

const escapeCallbackHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const statesEqual = (a: string | null, b: string): boolean => {
  if (!a) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
};

let activeOAuthCleanup: (() => void) | null = null;

export const cancelActiveOAuth = (): void => {
  if (activeOAuthCleanup) {
    const fn = activeOAuthCleanup;
    activeOAuthCleanup = null;
    fn();
  }
}

export const startOAuthFlow = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig,
  onCompleted: (result: { email: string; accountId: string }) => void,
  onError: (err: Error) => void,
  timeoutMs = 60 * 60 * 1000,
): Promise<{ authUrl: string }> => {
  cancelActiveOAuth();

  const verifier = base64UrlEncode(randomBytes(32));
  const challenge = base64UrlEncode(createHash("sha256").update(verifier).digest());
  const state = randomBytes(16).toString("hex");

  return new Promise((resolve, reject) => {
    const server: Server = createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/oauth2callback") {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const returnedState = reqUrl.searchParams.get("state");
        if (!statesEqual(returnedState, state)) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Invalid OAuth state");
          return;
        }
        const err = reqUrl.searchParams.get("error");
        if (err) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            Connection: "close",
          });
          res.end(
            `<!doctype html><html lang="en"><meta charset="utf-8"><body style="font-family:system-ui;padding:40px;background:#111;color:#eee"><h2>Authorization cancelled</h2><p>${escapeCallbackHtml(err)}</p></body></html>`,
            () => {
              setTimeout(cleanup, 150).unref();
            },
          );
          try {
            onError(new Error(`Google OAuth error: ${err}`));
          } catch {
            // ignore callback errors
          }
          return;
        }
        const code = reqUrl.searchParams.get("code");
        if (!code) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Missing OAuth authorization code");
          return;
        }

        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;

        const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          signal: AbortSignal.timeout(15_000),
          body: new URLSearchParams({
            code,
            client_id: oauth.clientId,
            client_secret: oauth.clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
            code_verifier: verifier,
          }),
        });
        const tokenText = await tokenRes.text();
        let tokenJson: {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          error?: string;
          error_description?: string;
        } = {};
        try {
          tokenJson = JSON.parse(tokenText) as typeof tokenJson;
        } catch {
          // non-JSON upstream error body
        }
        if (!tokenRes.ok || !tokenJson.access_token) {
          throw new Error(
            `Token exchange failed (HTTP ${tokenRes.status}): ${tokenJson.error_description ?? tokenJson.error ?? tokenText.slice(0, 120)}`,
          );
        }

        const profileRes = await fetch(`${GMAIL_API}/profile`, {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          signal: AbortSignal.timeout(15_000),
        });
        const profileText = await profileRes.text();
        let profile: { emailAddress?: string; historyId?: string } = {};
        try {
          profile = JSON.parse(profileText) as typeof profile;
        } catch {
          // non-JSON upstream error body
        }
        if (!profileRes.ok || !profile.emailAddress) {
          throw new Error(`Failed to read Gmail profile (HTTP ${profileRes.status})`);
        }

        const email = profile.emailAddress.toLowerCase();
        const existing = getAccountByEmail(db, email);
        const existingCount = listAccounts(db).length;
        const accountId = existing?.id ?? `acc_${randomBytes(6).toString("hex")}`;
        const refreshToken =
          tokenJson.refresh_token ??
          (existing ? crypto.decrypt(existing.refresh_token_enc) : "");
        if (!refreshToken) {
          throw new Error(
            "Google did not return a refresh token. Revoke app access at myaccount.google.com/permissions and try again.",
          );
        }

        upsertAccount(db, {
          id: accountId,
          email,
          color:
            existing?.color ??
            ACCOUNT_COLORS[existingCount % ACCOUNT_COLORS.length]!,
          display_name: email.split("@")[0] ?? email,
          access_token_enc: crypto.encrypt(tokenJson.access_token),
          refresh_token_enc: crypto.encrypt(refreshToken),
          token_expires_at:
            Date.now() + ((tokenJson.expires_in ?? 3600) - 60) * 1000,
          oauth_client_id: oauth.clientId,
          oauth_client_secret_enc: crypto.encrypt(oauth.clientSecret),
          history_id: existing?.history_id ?? null,
          created_at: existing?.created_at ?? Date.now(),
        });

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          Connection: "close",
        });
        res.end(
          `<!doctype html><html lang="en"><meta charset="utf-8"><body style="font-family:system-ui;padding:48px;background:#0f1115;color:#e5e7eb;text-align:center"><h2 style="color:#22c55e">Account ${escapeCallbackHtml(email)} connected</h2><p>You can close this tab and return to BB.</p></body></html>`,
          () => {
            setTimeout(cleanup, 150).unref();
          },
        );
        try {
          onCompleted({ email, accountId });
        } catch {
          // ignore callback errors after response sent
        }
      } catch (e) {
        if (!res.headersSent) {
          res.writeHead(500, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            Connection: "close",
          });
          res.end(
            "OAuth authorization failed. Return to BB to check details.",
            () => {
              setTimeout(cleanup, 150).unref();
            },
          );
        } else {
          setTimeout(cleanup, 150).unref();
        }
        try {
          onError(e instanceof Error ? e : new Error(String(e)));
        } catch {
          // ignore secondary callback error
        }
      }
    });

    let cleaned = false;
    const timer = setTimeout(() => {
      cleanup();
    }, timeoutMs);
    timer.unref();

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      if (activeOAuthCleanup === cleanup) activeOAuthCleanup = null;
      server.close();
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    };

    activeOAuthCleanup = cleanup;

    server.on("error", (err) => {
      cleanup();
      reject(err);
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        cleanup();
        reject(new Error("Failed to bind loopback OAuth server"));
        return;
      }
      const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
      const params = new URLSearchParams({
        client_id: oauth.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: OAUTH_SCOPES,
        access_type: "offline",
        prompt: "consent",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      const authUrl = `${GOOGLE_AUTH_URL}?${params.toString()}`;
      resolve({ authUrl });
    });
  });
}

class GmailApiError extends Error {
  readonly status: number;
  readonly isNotFound: boolean;
  readonly isQuota: boolean;

  constructor(status: number, path: string, bodyPreview: string) {
    super(`Gmail API ${status} (${path}): ${bodyPreview}`);
    this.name = "GmailApiError";
    this.status = status;
    this.isNotFound = status === 404;
    this.isQuota =
      status === 429 ||
      (status === 403 && /quota|rateLimitExceeded|userRateLimitExceeded/i.test(bodyPreview));
  }
}

export const resolveOAuthForAccount = (
  account: AccountRow,
  globalOAuth: OAuthClientConfig | null,
  crypto: TokenCrypto,
): OAuthClientConfig | null => {
  if (account.oauth_client_id && account.oauth_client_secret_enc) {
    return {
      clientId: account.oauth_client_id,
      clientSecret: crypto.decrypt(account.oauth_client_secret_enc),
    };
  }
  return globalOAuth;
};

export const isTokenRevokedError = (
  errMsg: string | null | undefined,
): boolean => {
  if (!errMsg) return false;
  return /invalid_grant|expired or revoked|token has been revoked|token error:|token refresh failed/i.test(
    errMsg,
  );
};

const tokenRefreshInFlight = new Map<string, Promise<string>>();

const getValidAccessToken = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
): Promise<string> => {
  const fresh = getAccount(db, account.id) ?? account;
  if (fresh.token_expires_at > Date.now() + 30_000) {
    return crypto.decrypt(fresh.access_token_enc);
  }
  const existing = tokenRefreshInFlight.get(fresh.id);
  if (existing) return existing;

  const promise = (async () => {
    const latest = getAccount(db, fresh.id) ?? fresh;
    if (latest.token_expires_at > Date.now() + 30_000) {
      return crypto.decrypt(latest.access_token_enc);
    }
    const effective = resolveOAuthForAccount(latest, oauth, crypto);
    if (!effective) {
      throw new Error(`OAuth credentials missing for account ${latest.id}`);
    }
    const refreshToken = crypto.decrypt(latest.refresh_token_enc);
    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({
        client_id: effective.clientId,
        client_secret: effective.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const text = await res.text();
    let json: {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    } = {};
    try {
      json = JSON.parse(text) as typeof json;
    } catch {
      // non-JSON upstream error
    }
    if (!res.ok || !json.access_token) {
      const msg =
        json.error_description ?? json.error ?? `HTTP ${res.status} ${text.slice(0, 80)}`;
      db.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").run(
        `Token error: ${msg}`,
        latest.id,
      );
      throw new Error(`Gmail token refresh failed (${latest.id}): ${msg}`);
    }
    const expiresAt = Date.now() + ((json.expires_in ?? 3600) - 60) * 1000;
    if (json.refresh_token && json.refresh_token.trim().length > 0) {
      db.prepare(
        "UPDATE accounts SET access_token_enc = ?, refresh_token_enc = ?, token_expires_at = ?, last_error = NULL WHERE id = ?",
      ).run(
        crypto.encrypt(json.access_token),
        crypto.encrypt(json.refresh_token.trim()),
        expiresAt,
        latest.id,
      );
    } else {
      db.prepare(
        "UPDATE accounts SET access_token_enc = ?, token_expires_at = ?, last_error = NULL WHERE id = ?",
      ).run(crypto.encrypt(json.access_token), expiresAt, latest.id);
    }
    return json.access_token;
  })().finally(() => {
    tokenRefreshInFlight.delete(fresh.id);
  });

  tokenRefreshInFlight.set(fresh.id, promise);
  return promise;
}

const sleepMs = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const gmailFetch = async <T>(
  token: string,
  path: string,
  init?: RequestInit,
  maxRetries = 2,
): Promise<T> => {
  let attempt = 0;
  while (true) {
    const res = await fetch(`${GMAIL_API}${path}`, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(20_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!res.ok) {
      const err = new GmailApiError(res.status, path, text.slice(0, 300));
      const retryable = err.isQuota || (res.status >= 500 && res.status < 600);
      if (retryable && attempt < maxRetries) {
        attempt++;
        const retryAfter = Number(res.headers.get("retry-after"));
        const delayMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 8_000)
            : 800 * attempt * attempt;
        await sleepMs(delayMs);
        continue;
      }
      throw err;
    }
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }
}

const isDraftOrChatResource = (m: GmailMessageResource): boolean => {
  const labels = m.labelIds ?? [];
  return labels.includes("DRAFT") || labels.includes("CHAT");
};

const fetchAndStoreMessages = async (
  db: Database.Database,
  token: string,
  accountId: string,
  gmailIds: string[],
): Promise<MessageRow[]> => {
  const stored: MessageRow[] = [];
  const batchSize = 4;
  const upsertBatch = db.transaction((rows: MessageRow[]) => {
    for (const row of rows) {
      upsertMessage(db, row);
    }
  });
  for (let i = 0; i < gmailIds.length; i += batchSize) {
    const chunk = gmailIds.slice(i, i + batchSize);
    const results = await Promise.all(
      chunk.map(async (gid) => {
        try {
          return await gmailFetch<GmailMessageResource>(
            token,
            `/messages/${encodeURIComponent(gid)}?format=full`,
          );
        } catch (e) {
          // Ignore 404 (message was permanently deleted), but NEVER swallow quota/5xx/network errors
          if (e instanceof GmailApiError && e.isNotFound) {
            return null;
          }
          throw e;
        }
      }),
    );
    const rows: MessageRow[] = [];
    const draftOrChatIds: string[] = [];
    for (const msg of results) {
      if (!msg) continue;
      if (isDraftOrChatResource(msg)) {
        draftOrChatIds.push(`${accountId}:${msg.id}`);
        continue;
      }
      const row = gmailResourceToRow(accountId, msg);
      rows.push(row);
      stored.push(row);
    }
    if (rows.length > 0) {
      upsertBatch(rows);
    }
    if (draftOrChatIds.length > 0) {
      const delStmt = db.prepare("DELETE FROM messages WHERE id = ?");
      db.transaction(() => {
        for (const id of draftOrChatIds) delStmt.run(id);
      })();
    }
  }
  return stored;
}

const findExistingGmailIds = (
  db: Database.Database,
  accountId: string,
  gmailIds: string[],
): Set<string> => {
  const existing = new Set<string>();
  const chunkSize = 400;
  for (let i = 0; i < gmailIds.length; i += chunkSize) {
    const chunk = gmailIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT gmail_id FROM messages WHERE account_id = ? AND gmail_id IN (${placeholders})`,
      )
      .all(accountId, ...chunk) as Array<{ gmail_id: string }>;
    for (const r of rows) existing.add(r.gmail_id);
  }
  return existing;
};

export const syncAccount = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  reconcileInbox = false,
): Promise<{ newlyArrived: MessageRow[]; totalSynced: number }> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const profile = await gmailFetch<{ historyId: string }>(token, "/profile");
  const isInitial = !account.history_id;

  if (!isInitial && account.history_id) {
    try {
      const addedIds = new Set<string>();
      const changedIds = new Set<string>();
      const deletedIds = new Set<string>();
      let pageToken: string | undefined;

      do {
        const qs = new URLSearchParams({
          startHistoryId: account.history_id,
          maxResults: "100",
        });
        qs.append("historyTypes", "messageAdded");
        qs.append("historyTypes", "messageDeleted");
        qs.append("historyTypes", "labelAdded");
        qs.append("historyTypes", "labelRemoved");
        if (pageToken) qs.set("pageToken", pageToken);

        const hist = await gmailFetch<{
          history?: Array<{
            messagesAdded?: Array<{ message: { id: string; labelIds?: string[] } }>;
            messagesDeleted?: Array<{ message: { id: string } }>;
            labelsAdded?: Array<{ message: { id: string } }>;
            labelsRemoved?: Array<{ message: { id: string } }>;
          }>;
          nextPageToken?: string;
          historyId?: string;
        }>(token, `/history?${qs.toString()}`);

        for (const h of hist.history ?? []) {
          for (const a of h.messagesAdded ?? []) {
            addedIds.add(a.message.id);
            changedIds.add(a.message.id);
          }
          for (const d of h.messagesDeleted ?? []) {
            deletedIds.add(d.message.id);
            addedIds.delete(d.message.id);
            changedIds.delete(d.message.id);
          }
          for (const l of h.labelsAdded ?? []) {
            if (!deletedIds.has(l.message.id)) changedIds.add(l.message.id);
          }
          for (const l of h.labelsRemoved ?? []) {
            if (!deletedIds.has(l.message.id)) changedIds.add(l.message.id);
          }
        }
        pageToken = hist.nextPageToken;
      } while (pageToken);

      // Cheap 5-unit inbox catch-up on manual refresh: self-heals any emails missed during transient quota windows
      if (reconcileInbox) {
        const topList = await gmailFetch<{ messages?: Array<{ id: string }> }>(
          token,
          "/messages?labelIds=INBOX&maxResults=25",
        );
        const topIds = (topList.messages ?? []).map((m) => m.id);
        if (topIds.length > 0) {
          const cachedInbox = new Set<string>();
          const placeholders = topIds.map(() => "?").join(",");
          const cachedRows = db
            .prepare(
              `SELECT gmail_id FROM messages WHERE account_id = ? AND in_inbox = 1 AND gmail_id IN (${placeholders})`,
            )
            .all(account.id, ...topIds) as Array<{ gmail_id: string }>;
          for (const r of cachedRows) cachedInbox.add(r.gmail_id);
          for (const gid of topIds) {
            if (!cachedInbox.has(gid) && !deletedIds.has(gid)) {
              addedIds.add(gid);
              changedIds.add(gid);
            }
          }
        }
      }

      const toFetch = Array.from(changedIds);
      const existingBefore =
        toFetch.length > 0
          ? findExistingGmailIds(db, account.id, toFetch)
          : new Set<string>();

      const stored = await fetchAndStoreMessages(db, token, account.id, toFetch);
      const newlyArrived = stored.filter(
        (m) =>
          (addedIds.has(m.gmail_id) || !existingBefore.has(m.gmail_id)) &&
          m.in_inbox === 1 &&
          m.is_unread === 1,
      );

      db.transaction(() => {
        for (const gid of deletedIds) {
          db.prepare("DELETE FROM messages WHERE id = ?").run(
            `${account.id}:${gid}`,
          );
        }
        db.prepare(
          "UPDATE accounts SET history_id = ?, last_sync_at = ?, last_error = NULL WHERE id = ?",
        ).run(profile.historyId, Date.now(), account.id);
      })();

      // One-time backfill of recent SENT messages if none cached yet for this account
      const sentCnt = (
        db
          .prepare(
            "SELECT COUNT(*) as cnt FROM messages WHERE account_id = ? AND in_sent = 1",
          )
          .get(account.id) as { cnt: number }
      ).cnt;
      if (sentCnt === 0) {
        const sentList = await gmailFetch<{ messages?: Array<{ id: string }> }>(
          token,
          "/messages?labelIds=SENT&maxResults=30",
        );
        const sentIds = (sentList.messages ?? []).map((m) => m.id);
        if (sentIds.length > 0) {
          await fetchAndStoreMessages(db, token, account.id, sentIds);
        }
      }

      return { newlyArrived, totalSynced: stored.length };
    } catch (e) {
      // Only fall through to full Inbox sync if historyId genuinely expired (HTTP 404)
      if (!(e instanceof GmailApiError && e.isNotFound)) {
        const msg = String(e);
        db.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").run(
          msg.slice(0, 300),
          account.id,
        );
        throw e;
      }
    }
  }

  // Initial or 404-fallback sync: fetch latest 60 INBOX messages
  const list = await gmailFetch<{
    messages?: Array<{ id: string; threadId: string }>;
  }>(token, "/messages?labelIds=INBOX&maxResults=60");
  const ids = (list.messages ?? []).map((m) => m.id);

  const stored = await fetchAndStoreMessages(db, token, account.id, ids);

  // Only clear stale in_inbox flags if the full inbox fits within our 60-item window
  if (ids.length === 0) {
    db.prepare("UPDATE messages SET in_inbox = 0 WHERE account_id = ?").run(
      account.id,
    );
  } else if (ids.length < 60) {
    const placeholders = ids.map(() => "?").join(",");
    db.prepare(
      `UPDATE messages SET in_inbox = 0 WHERE account_id = ? AND in_inbox = 1 AND gmail_id NOT IN (${placeholders})`,
    ).run(account.id, ...ids);
  }

  // Also fetch latest 30 SENT messages on initial sync
  const sentList = await gmailFetch<{ messages?: Array<{ id: string }> }>(
    token,
    "/messages?labelIds=SENT&maxResults=30",
  );
  const sentIds = (sentList.messages ?? [])
    .map((m) => m.id)
    .filter((id) => !ids.includes(id));
  if (sentIds.length > 0) {
    await fetchAndStoreMessages(db, token, account.id, sentIds);
  }

  db.prepare(
    "UPDATE accounts SET history_id = ?, last_sync_at = ?, last_error = NULL WHERE id = ?",
  ).run(profile.historyId, Date.now(), account.id);

  return { newlyArrived: [], totalSynced: stored.length + sentIds.length };
}

export const fetchGmailThread = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  threadId: string,
): Promise<MessageRow[]> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const thread = await gmailFetch<{
    id: string;
    messages?: GmailMessageResource[];
  }>(token, `/threads/${encodeURIComponent(threadId)}?format=full`);

  const rows: MessageRow[] = [];
  for (const m of thread.messages ?? []) {
    if (isDraftOrChatResource(m)) continue;
    rows.push(gmailResourceToRow(account.id, m));
  }
  if (rows.length > 0) {
    db.transaction(() => {
      for (const row of rows) upsertMessage(db, row);
    })();
  }
  rows.sort((a, b) => a.date_ms - b.date_ms);
  return rows;
}

export const fetchGmailRawMessage = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  gmailId: string,
): Promise<string> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const res = await gmailFetch<{ id: string; raw?: string }>(
    token,
    `/messages/${encodeURIComponent(gmailId)}?format=raw`,
  );
  if (!res.raw) {
    throw new Error("Gmail API returned an empty raw message.");
  }
  return base64UrlDecode(res.raw).toString("utf8");
}

export const batchModifyMessages = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  gmailIds: string[],
  addLabelIds: string[],
  removeLabelIds: string[],
): Promise<void> => {
  if (gmailIds.length === 0) return;
  const token = await getValidAccessToken(db, crypto, oauth, account);
  // Gmail batchModify accepts up to 1000 IDs per request
  for (let i = 0; i < gmailIds.length; i += 500) {
    const chunk = gmailIds.slice(i, i + 500);
    await gmailFetch(token, "/messages/batchModify", {
      method: "POST",
      body: JSON.stringify({
        ids: chunk,
        addLabelIds,
        removeLabelIds,
      }),
    });
  }
}

/**
 * Permanently delete messages via Gmail batchDelete (no Trash, no Archive, no SPAM report).
 * If the existing OAuth token only has gmail.modify (HTTP 403), transparently falls back
 * to moving to TRASH without ever reporting SPAM to Google.
 */
export const batchDeleteMessages = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  gmailIds: string[],
): Promise<"deleted" | "trashed"> => {
  if (gmailIds.length === 0) return "deleted";
  const token = await getValidAccessToken(db, crypto, oauth, account);
  try {
    for (let i = 0; i < gmailIds.length; i += 500) {
      const chunk = gmailIds.slice(i, i + 500);
      await gmailFetch(token, "/messages/batchDelete", {
        method: "POST",
        body: JSON.stringify({ ids: chunk }),
      });
    }
    return "deleted";
  } catch (e) {
    const msg = String(e);
    const isScopeError =
      !(e instanceof GmailApiError && e.isQuota) &&
      /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(msg);
    if (isScopeError) {
      await batchModifyMessages(
        db,
        crypto,
        oauth,
        account,
        gmailIds,
        ["TRASH"],
        ["INBOX", "UNREAD"],
      );
      return "trashed";
    }
    throw e;
  }
}

export const searchMessageIds = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  query: string,
  maxTotal = 250,
): Promise<string[]> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const out: string[] = [];
  let pageToken: string | undefined;

  while (out.length < maxTotal) {
    const qs = new URLSearchParams({
      q: query,
      maxResults: String(Math.min(100, maxTotal - out.length)),
    });
    if (pageToken) qs.set("pageToken", pageToken);
    const res = await gmailFetch<{
      messages?: Array<{ id: string }>;
      nextPageToken?: string;
    }>(token, `/messages?${qs.toString()}`);
    for (const m of res.messages ?? []) {
      out.push(m.id);
    }
    if (!res.nextPageToken) break;
    pageToken = res.nextPageToken;
  }
  return out;
}

export interface GmailFilterResource {
  id: string;
  criteria?: {
    from?: string;
    to?: string;
    subject?: string;
    query?: string;
    negatedQuery?: string;
  };
  action?: {
    addLabelIds?: string[];
    removeLabelIds?: string[];
    forward?: string;
  };
}

export const listGmailFilters = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
): Promise<GmailFilterResource[]> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const res = await gmailFetch<{ filter?: GmailFilterResource[] }>(
    token,
    "/settings/filters",
  );
  return Array.isArray(res.filter) ? res.filter : [];
};

export const createGmailFilter = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  criteria: { from?: string; query?: string; subject?: string },
  action: { addLabelIds?: string[]; removeLabelIds?: string[] },
): Promise<string> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const res = await gmailFetch<{ id: string }>(token, "/settings/filters", {
    method: "POST",
    body: JSON.stringify({ criteria, action }),
  });
  return res.id;
}

export const deleteGmailFilter = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  filterId: string,
): Promise<void> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  try {
    await gmailFetch(token, `/settings/filters/${encodeURIComponent(filterId)}`, {
      method: "DELETE",
    });
  } catch (e) {
    if (!(e instanceof GmailApiError && e.isNotFound)) throw e;
  }
}

export const downloadAttachment = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  gmailId: string,
  attachmentId: string,
): Promise<Buffer> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const res = await gmailFetch<{ data: string }>(
    token,
    `/messages/${encodeURIComponent(gmailId)}/attachments/${encodeURIComponent(attachmentId)}`,
  );
  return base64UrlDecode(res.data);
}

/**
 * Encodes non-ASCII MIME headers into RFC 2047 UTF-8 Base64 encoded-words,
 * splitting cleanly on Unicode codepoint boundaries so every word stays <= 75 chars.
 */
const encodeMimeHeader = (value: string): string => {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let chunk = "";
  let chunkBytes = 0;
  for (const ch of value) {
    const bLen = Buffer.byteLength(ch, "utf8");
    if (chunkBytes + bLen > 45 && chunk.length > 0) {
      words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
      chunk = ch;
      chunkBytes = bLen;
    } else {
      chunk += ch;
      chunkBytes += bLen;
    }
  }
  if (chunk.length > 0) {
    words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
  }
  return words.join("\r\n ");
};

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  contentBase64: string;
}

const sanitizeHeaderValue = (value: string): string =>
  value.replace(/[\r\n\0]+/g, " ").trim();

const sanitizeMessageIdList = (value: string): string => {
  const matches = value.match(/<[^<>\s\r\n]+>/g);
  return matches ? matches.join(" ") : "";
};

const SAFE_MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;

const foldBase64 = (rawBase64: string): string => {
  const normalized = Buffer.from(rawBase64, "base64").toString("base64");
  return normalized.replace(/.{1,76}/g, "$&\r\n").trimEnd();
};

export const searchGmailServer = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  query: string,
  maxResults = 30,
  includeSpamTrash = false,
  skipCached = false,
): Promise<MessageRow[]> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const qs = new URLSearchParams({
    q: query,
    maxResults: String(maxResults),
  });
  if (includeSpamTrash) qs.set("includeSpamTrash", "true");
  const list = await gmailFetch<{ messages?: Array<{ id: string }> }>(
    token,
    `/messages?${qs.toString()}`,
  );
  const allIds = (list.messages ?? []).map((m) => m.id);
  if (allIds.length === 0) return [];
  if (!skipCached) {
    return fetchAndStoreMessages(db, token, account.id, allIds);
  }
  const existing = findExistingGmailIds(db, account.id, allIds);
  const missingIds = allIds.filter((id) => !existing.has(id));
  if (missingIds.length === 0) return [];
  return fetchAndStoreMessages(db, token, account.id, missingIds);
}

export const buildRawMimeMessage = (
  fromEmail: string,
  opts: {
    to: string;
    cc?: string | null;
    bcc?: string | null;
    subject: string;
    text: string;
    inReplyTo?: string | null;
    references?: string | null;
    attachments?: OutgoingAttachment[];
  },
): string => {
  const atts = opts.attachments ?? [];
  const safeFrom = sanitizeHeaderValue(fromEmail);
  const safeTo = sanitizeHeaderValue(opts.to);
  const safeSubject = sanitizeHeaderValue(opts.subject);
  const headers = [`From: ${safeFrom}`, `To: ${safeTo}`];
  if (opts.cc && sanitizeHeaderValue(opts.cc)) {
    headers.push(`Cc: ${sanitizeHeaderValue(opts.cc)}`);
  }
  if (opts.bcc && sanitizeHeaderValue(opts.bcc)) {
    headers.push(`Bcc: ${sanitizeHeaderValue(opts.bcc)}`);
  }
  headers.push(`Subject: ${encodeMimeHeader(safeSubject)}`, "MIME-Version: 1.0");
  const safeInReplyTo = opts.inReplyTo ? sanitizeMessageIdList(opts.inReplyTo) : "";
  const safeReferences = opts.references ? sanitizeMessageIdList(opts.references) : "";
  if (safeInReplyTo) headers.push(`In-Reply-To: ${safeInReplyTo}`);
  if (safeReferences) headers.push(`References: ${safeReferences}`);

  if (atts.length === 0) {
    headers.push(
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
    );
    return [
      ...headers,
      "",
      foldBase64(Buffer.from(opts.text, "utf8").toString("base64")),
    ].join("\r\n");
  }

  const boundary = `bb_email_${randomBytes(12).toString("hex")}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts: string[] = [
    `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${foldBase64(
      Buffer.from(opts.text, "utf8").toString("base64"),
    )}`,
  ];
  for (const att of atts) {
    const safeName = sanitizeHeaderValue(att.filename).replace(/["\\]/g, "_");
    const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, "_") || "attachment";
    const rfc2231 = encodeURIComponent(safeName);
    const rawMime = sanitizeHeaderValue(att.mimeType || "");
    const mime = SAFE_MIME_RE.test(rawMime)
      ? rawMime
      : "application/octet-stream";
    parts.push(
      `--${boundary}\r\nContent-Type: ${mime}; name="${asciiFallback}"\r\nContent-Disposition: attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc2231}\r\nContent-Transfer-Encoding: base64\r\n\r\n${foldBase64(att.contentBase64)}`,
    );
  }
  parts.push(`--${boundary}--`);
  return [...headers, "", parts.join("\r\n")].join("\r\n");
};

export const sendGmailMessage = async (
  db: Database.Database,
  crypto: TokenCrypto,
  oauth: OAuthClientConfig | null,
  account: AccountRow,
  opts: {
    to: string;
    cc?: string | null;
    bcc?: string | null;
    subject: string;
    text: string;
    threadId?: string | null;
    inReplyTo?: string | null;
    references?: string | null;
    attachments?: OutgoingAttachment[];
  },
): Promise<{ id: string; threadId?: string }> => {
  const token = await getValidAccessToken(db, crypto, oauth, account);
  const mimeMessage = buildRawMimeMessage(account.email, opts);
  const raw = base64UrlEncode(Buffer.from(mimeMessage, "utf8"));
  const body: { raw: string; threadId?: string } = { raw };
  if (opts.threadId) body.threadId = opts.threadId;

  return gmailFetch<{ id: string; threadId?: string }>(token, "/messages/send", {
    method: "POST",
    body: JSON.stringify(body),
  });
};
