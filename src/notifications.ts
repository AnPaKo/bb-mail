import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type Database from "better-sqlite3";
import type { TokenCrypto } from "./crypto.js";
import type { MessageRow } from "./db.js";

const execFileAsync = promisify(execFile);

export type ToastActionKind = "view" | "trash" | "unimportant" | "spam";
const ALLOWED_ACTIONS = new Set<ToastActionKind>([
  "view",
  "trash",
  "unimportant",
  "spam",
]);

export interface ToastActionPayload {
  action: ToastActionKind;
  messageId: string;
  exp: number;
  nonce: string;
}

export type DirectActionCallback = (
  action: ToastActionKind,
  messageId: string,
) => Promise<void>;

const LOOPBACK_ACTION_URL_RE =
  /^http:\/\/(127\.0\.0\.1|localhost):\d+\/api\/v1\/plugins\/email\/http\/toast-action\?token=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export class ToastTokenStore {
  private readonly secret: Buffer;
  private readonly usedNonces = new Set<string>();
  private readonly db?: Database.Database;

  constructor(secret?: Buffer, db?: Database.Database) {
    this.secret = secret && secret.length === 32 ? secret : randomBytes(32);
    this.db = db;
  }

  static async create(
    kv: {
      get<T>(key: string): Promise<T | undefined>;
      set(key: string, value: unknown): Promise<void>;
    },
    crypto: TokenCrypto,
    db?: Database.Database,
  ): Promise<ToastTokenStore> {
    const kvKey = "toast_hmac_secret_v1";
    const storedEnc = await kv.get<string>(kvKey);
    if (storedEnc) {
      try {
        const hex = crypto.decrypt(storedEnc).trim();
        if (/^[0-9a-f]{64}$/i.test(hex)) {
          return new ToastTokenStore(Buffer.from(hex, "hex"), db);
        }
      } catch {
        // rotate secret if unreadable
      }
    }
    const created = randomBytes(32);
    await kv.set(kvKey, crypto.encrypt(created.toString("hex")));
    return new ToastTokenStore(created, db);
  }

  sign(
    action: ToastActionKind,
    messageId: string,
    ttlMs?: number,
  ): string {
    const effectiveTtl =
      ttlMs ??
      (action === "view" ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000);
    const payload: ToastActionPayload = {
      action,
      messageId,
      exp: Date.now() + effectiveTtl,
      nonce: randomBytes(12).toString("hex"),
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    );
    const sig = createHmac("sha256", this.secret)
      .update(encoded)
      .digest("base64url");
    return `${encoded}.${sig}`;
  }

  verify(token: string): ToastActionPayload | null {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;
    const expected = createHmac("sha256", this.secret)
      .update(encoded)
      .digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    let payload: ToastActionPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as ToastActionPayload;
    } catch {
      return null;
    }
    if (
      !payload ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp) ||
      typeof payload.messageId !== "string" ||
      typeof payload.nonce !== "string" ||
      !ALLOWED_ACTIONS.has(payload.action)
    ) {
      return null;
    }
    const now = Date.now();
    if (payload.exp < now) return null;
    if (payload.action !== "view") {
      if (this.db) {
        try {
          this.db
            .prepare("DELETE FROM used_toast_nonces WHERE exp < ?")
            .run(now);
          const inserted = this.db
            .prepare(
              "INSERT OR IGNORE INTO used_toast_nonces (nonce, exp) VALUES (?, ?)",
            )
            .run(payload.nonce, payload.exp);
          if (inserted.changes === 0) return null;
        } catch {
          if (this.usedNonces.has(payload.nonce)) return null;
          this.usedNonces.add(payload.nonce);
        }
      } else {
        if (this.usedNonces.has(payload.nonce)) return null;
        this.usedNonces.add(payload.nonce);
        if (this.usedNonces.size > 10_000) {
          const oldest = this.usedNonces.values().next().value;
          if (oldest) this.usedNonces.delete(oldest);
        }
      }
    }
    return payload;
  }
}

const stripControlChars = (text: string): string =>
  text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u2028\u2029]/g, " ");

const decodeBasicEntities = (text: string): string =>
  text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");

export const escapeXml = (text: string): string =>
  stripControlChars(decodeBasicEntities(text))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const escapePango = (text: string): string =>
  stripControlChars(decodeBasicEntities(text))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const guardLeadingDash = (text: string): string => {
  const clean = stripControlChars(decodeBasicEntities(text)).trim();
  return clean.startsWith("-") ? `\u200B${clean}` : clean;
};

const findUnixBinary = (name: string): string | null => {
  const pathDirs = (process.env.PATH ?? "")
    .split(":")
    .map((p) => p.trim())
    .filter(Boolean);
  const candidates = new Set<string>([
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
    `/bin/${name}`,
    ...(process.env.HOME ? [`${process.env.HOME}/.local/bin/${name}`] : []),
    ...pathDirs.map((dir) => `${dir}/${name}`),
  ]);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
};

const resolveTerminalNotifierPath = (): string =>
  findUnixBinary("terminal-notifier") ?? "terminal-notifier";

const activeNotificationChildren = new Set<ChildProcess>();

export const disposeNotifications = (): void => {
  for (const child of activeNotificationChildren) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  activeNotificationChildren.clear();
};

export interface PlatformNotificationInfo {
  platform: NodeJS.Platform;
  supported: boolean;
  label: string;
  helperInstalled: boolean;
  buttonsReady: boolean;
  canAutoInstall: boolean;
  installHint: string | null;
  permissionIssue: string | null;
  permissionFixSteps: string | null;
  canOpenOsSettings: boolean;
}

export interface MacNcPrefApp {
  "bundle-id"?: string;
  flags?: number;
  auth?: number;
}

/**
 * Parses `plutil -convert xml1 -o - ~/Library/Preferences/com.apple.ncprefs.plist`
 * without failing on `<data>` / `<date>` blobs (unlike `plutil -convert json`).
 */
export const parseMacNcPrefsXml = (xml: string): MacNcPrefApp[] => {
  const appsKeyIdx = xml.indexOf("<key>apps</key>");
  if (appsKeyIdx === -1) return [];
  const arrStart = xml.indexOf("<array>", appsKeyIdx);
  if (arrStart === -1) return [];

  const apps: MacNcPrefApp[] = [];
  const tokenRe =
    /<(dict|\/dict|array|\/array|key|string|integer)\b[^>]*>([^<]*)<\/(?:key|string|integer)>|<(dict|\/dict|array|\/array)\b[^>]*\/?>/gi;
  tokenRe.lastIndex = arrStart + "<array>".length;

  let arrayDepth = 1;
  let dictDepth = 0;
  let current: MacNcPrefApp | null = null;
  let pendingKey: string | null = null;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(xml)) !== null) {
    const tagWithVal = m[1]?.toLowerCase();
    const val = m[2] ?? "";
    const bareTag = m[3]?.toLowerCase();

    if (bareTag === "array") {
      if (!m[0].endsWith("/>")) arrayDepth += 1;
      pendingKey = null;
      continue;
    }
    if (bareTag === "/array") {
      arrayDepth -= 1;
      pendingKey = null;
      if (arrayDepth <= 0) break;
      continue;
    }
    if (bareTag === "dict") {
      if (!m[0].endsWith("/>")) {
        dictDepth += 1;
        if (arrayDepth === 1 && dictDepth === 1) {
          current = {};
        }
      }
      pendingKey = null;
      continue;
    }
    if (bareTag === "/dict") {
      if (arrayDepth === 1 && dictDepth === 1 && current) {
        if (current["bundle-id"]) apps.push(current);
        current = null;
      }
      dictDepth = Math.max(0, dictDepth - 1);
      pendingKey = null;
      continue;
    }

    if (arrayDepth === 1 && dictDepth === 1 && current) {
      if (tagWithVal === "key") {
        pendingKey = val.trim();
      } else if (pendingKey === "bundle-id" && tagWithVal === "string") {
        current["bundle-id"] = val.trim();
        pendingKey = null;
      } else if (pendingKey === "flags" && tagWithVal === "integer") {
        const n = Number(val.trim());
        if (Number.isFinite(n)) current.flags = n;
        pendingKey = null;
      } else if (pendingKey === "auth" && tagWithVal === "integer") {
        const n = Number(val.trim());
        if (Number.isFinite(n)) current.auth = n;
        pendingKey = null;
      } else {
        pendingKey = null;
      }
    }
  }
  return apps;
};

export const evaluateMacNcPrefs = (
  apps: MacNcPrefApp[],
): { issue: string | null; steps: string | null } => {
  if (!Array.isArray(apps) || apps.length === 0) {
    return { issue: null, steps: null };
  }
  const terminal = apps.find((a) => a["bundle-id"] === "com.apple.Terminal");
  const alerterApp = apps.find((a) =>
    (a["bundle-id"] ?? "").toLowerCase().includes("alerter"),
  );

  const isAppDisabled = (entry: MacNcPrefApp): "off" | "none_style" | "ok" => {
    if (typeof entry.auth === "number" && entry.auth === 1) return "off";
    if (typeof entry.flags === "number" && (entry.flags & 0x18) === 0) {
      return "none_style";
    }
    return "ok";
  };

  // Modern alerter delivers under com.apple.Terminal on macOS Sonoma/Sequoia
  const target = terminal ?? alerterApp;
  const appLabel = terminal ? "Terminal" : "alerter";
  if (!target) {
    return { issue: null, steps: null };
  }

  // If either Terminal OR a dedicated alerter entry is explicitly enabled, notifications will display
  if (
    (terminal && isAppDisabled(terminal) === "ok") ||
    (alerterApp && isAppDisabled(alerterApp) === "ok")
  ) {
    return { issue: null, steps: null };
  }

  const status = isAppDisabled(target);
  if (status === "off") {
    return {
      issue: `macOS notifications are turned OFF for ${appLabel} (used by alerter), so popups are hidden.`,
      steps: `Click Open Notification Settings → select ${appLabel} → turn ON Allow Notifications and set style to Alerts.`,
    };
  }
  if (status === "none_style") {
    return {
      issue: `macOS alert style for ${appLabel} is set to None, so popups won't appear on screen.`,
      steps: `Click Open Notification Settings → select ${appLabel} → set style to Alerts.`,
    };
  }
  return { issue: null, steps: null };
};

export const getPlatformNotificationInfo = (): PlatformNotificationInfo => {
  if (process.platform === "win32") {
    return {
      platform: "win32",
      supported: true,
      label: "Windows Toast with action buttons (Delete / Ignore / Spam)",
      helperInstalled: true,
      buttonsReady: true,
      canAutoInstall: false,
      installHint: null,
      permissionIssue: null,
      permissionFixSteps: null,
      canOpenOsSettings: true,
    };
  }
  if (process.platform === "darwin") {
    if (findUnixBinary("alerter")) {
      return {
        platform: "darwin",
        supported: true,
        label:
          "macOS Notification Center with action buttons (alerter: Delete / Ignore / Spam)",
        helperInstalled: true,
        buttonsReady: true,
        canAutoInstall: false,
        installHint: null,
        permissionIssue: null,
        permissionFixSteps: null,
        canOpenOsSettings: true,
      };
    }
    return {
      platform: "darwin",
      supported: true,
      label:
        "macOS Notification Center — install 'alerter' to enable Delete / Ignore / Spam buttons",
      helperInstalled: false,
      buttonsReady: false,
      canAutoInstall: Boolean(findUnixBinary("brew")),
      installHint: "brew install vjeantet/tap/alerter",
      permissionIssue: null,
      permissionFixSteps: null,
      canOpenOsSettings: true,
    };
  }
  if (process.platform === "linux") {
    if (findUnixBinary("notify-send") || findUnixBinary("python3")) {
      return {
        platform: "linux",
        supported: true,
        label:
          "Ubuntu / Linux desktop notifications with action buttons (Delete / Ignore / Spam)",
        helperInstalled: true,
        buttonsReady: true,
        canAutoInstall: false,
        installHint: null,
        permissionIssue: null,
        permissionFixSteps: null,
        canOpenOsSettings: Boolean(
          findUnixBinary("gnome-control-center") ||
            findUnixBinary("systemsettings"),
        ),
      };
    }
    return {
      platform: "linux",
      supported: true,
      label:
        "Ubuntu / Linux notifications — install 'libnotify-bin' or 'python3-gi' for action buttons",
      helperInstalled: false,
      buttonsReady: false,
      canAutoInstall: false,
      installHint: "sudo apt install libnotify-bin python3-gi",
      permissionIssue: null,
      permissionFixSteps: null,
      canOpenOsSettings: Boolean(
        findUnixBinary("gnome-control-center") ||
          findUnixBinary("systemsettings"),
      ),
    };
  }
  return {
    platform: process.platform,
    supported: false,
    label: "Not supported on this OS",
    helperInstalled: false,
    buttonsReady: false,
    canAutoInstall: false,
    installHint: null,
    permissionIssue: null,
    permissionFixSteps: null,
    canOpenOsSettings: false,
  };
};

let cachedDiag: { info: PlatformNotificationInfo; at: number } | null = null;

const checkOsPermissionBlocker = async (): Promise<{
  issue: string | null;
  steps: string | null;
}> => {
  if (process.platform === "darwin") {
    try {
      const home = process.env.HOME;
      if (home) {
        const plistPath = join(home, "Library", "Preferences", "com.apple.ncprefs.plist");
        if (existsSync(plistPath)) {
          // Use xml1 (NOT json!) because com.apple.ncprefs.plist contains <data> blobs that break `plutil -convert json`
          const { stdout } = await execFileAsync(
            "plutil",
            ["-convert", "xml1", "-o", "-", plistPath],
            { timeout: 3_000, maxBuffer: 8 * 1024 * 1024 },
          );
          const apps = parseMacNcPrefsXml(stdout);
          const res = evaluateMacNcPrefs(apps);
          if (res.issue) return res;
        }
        const dndPath = join(home, "Library", "DoNotDisturb", "DB", "Assertions.json");
        if (existsSync(dndPath)) {
          const dnd = JSON.parse(readFileSync(dndPath, "utf8")) as {
            data?: Array<{ storeAssertionRecords?: unknown[] }>;
          };
          const activeDnd = dnd.data?.some(
            (d) => Array.isArray(d.storeAssertionRecords) && d.storeAssertionRecords.length > 0,
          );
          if (activeDnd) {
            return {
              issue: "macOS Focus / Do Not Disturb is currently ON — popups may be silenced.",
              steps: "Turn OFF Focus / Do Not Disturb in Control Center (top-right menu bar) to see email popups.",
            };
          }
        }
      }
    } catch {
      // Best-effort read-only check; never block notifications on plist parse errors
    }
    return { issue: null, steps: null };
  }

  if (process.platform === "linux") {
    try {
      const gsettingsBin = findUnixBinary("gsettings");
      if (gsettingsBin) {
        const { stdout } = await execFileAsync(
          gsettingsBin,
          ["get", "org.gnome.desktop.notifications", "show-banners"],
          { timeout: 2_000 },
        );
        if (stdout.trim() === "false") {
          return {
            issue: "Ubuntu Do Not Disturb is ON — notification banners are hidden.",
            steps: "Click Open Notification Settings (or top clock panel) and turn OFF Do Not Disturb.",
          };
        }
      }
    } catch {
      // Non-GNOME desktop or gsettings unavailable
    }
    return { issue: null, steps: null };
  }

  if (process.platform === "win32") {
    try {
      const ps =
        "$v = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings' -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -ErrorAction SilentlyContinue).NOC_GLOBAL_SETTING_TOASTS_ENABLED; if ($null -ne $v) { Write-Output $v }";
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { windowsHide: true, timeout: 3_000 },
      );
      if (stdout.trim() === "0") {
        return {
          issue: "Windows Notifications are turned OFF in System Settings.",
          steps: "Click Open Notification Settings → toggle Notifications ON (and turn off Do not disturb).",
        };
      }
    } catch {
      // Best-effort registry read
    }
  }
  return { issue: null, steps: null };
};

export const diagnosePlatformNotifications = async (
  forceRefresh = false,
): Promise<PlatformNotificationInfo> => {
  const now = Date.now();
  if (!forceRefresh && cachedDiag && now - cachedDiag.at < 4_000) {
    return cachedDiag.info;
  }
  const base = getPlatformNotificationInfo();
  if (!base.supported || !base.helperInstalled) {
    cachedDiag = { info: base, at: now };
    return base;
  }
  const perm = await checkOsPermissionBlocker();
  const info: PlatformNotificationInfo = {
    ...base,
    buttonsReady: base.helperInstalled && !perm.issue,
    permissionIssue: perm.issue,
    permissionFixSteps: perm.steps,
  };
  cachedDiag = { info, at: now };
  return info;
};

export const openOsNotificationSettings = async (): Promise<{
  ok: boolean;
  detail: string;
}> => {
  try {
    if (process.platform === "darwin") {
      await execFileAsync(
        "open",
        ["x-apple.systempreferences:com.apple.Notifications-Settings.extension"],
        { timeout: 5_000 },
      );
      return {
        ok: true,
        detail:
          "Opened macOS System Settings → Notifications. Select Terminal → turn ON Allow Notifications & choose Alerts.",
      };
    }
    if (process.platform === "win32") {
      const child = spawn("explorer.exe", ["ms-settings:notifications"], {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", () => {});
      child.unref();
      return {
        ok: true,
        detail: "Opened Windows Settings → System → Notifications.",
      };
    }
    if (process.platform === "linux") {
      const gnome = findUnixBinary("gnome-control-center");
      if (gnome) {
        const child = spawn(gnome, ["notifications"], {
          detached: true,
          stdio: "ignore",
        });
        child.on("error", () => {});
        child.unref();
        return { ok: true, detail: "Opened Ubuntu Settings → Notifications." };
      }
      const kde = findUnixBinary("systemsettings");
      if (kde) {
        const child = spawn(kde, ["kcm_notifications"], {
          detached: true,
          stdio: "ignore",
        });
        child.on("error", () => {});
        child.unref();
        return { ok: true, detail: "Opened KDE System Settings → Notifications." };
      }
    }
    return {
      ok: false,
      detail: "Could not open OS Notification Settings automatically on this desktop.",
    };
  } catch (e) {
    return {
      ok: false,
      detail: `Failed to open OS Notification Settings: ${String(e)}`,
    };
  }
};

export const installNotificationHelper = async (): Promise<{
  ok: boolean;
  alreadyInstalled: boolean;
  detail: string;
}> => {
  if (process.platform !== "darwin") {
    const info = getPlatformNotificationInfo();
    return {
      ok: info.buttonsReady,
      alreadyInstalled: info.buttonsReady,
      detail: info.buttonsReady
        ? "Interactive notification buttons are already ready on this OS."
        : info.installHint
          ? `Install manually: ${info.installHint}`
          : "Automatic installation is only supported on macOS via Homebrew.",
    };
  }

  if (findUnixBinary("alerter")) {
    return {
      ok: true,
      alreadyInstalled: true,
      detail: "alerter is already installed.",
    };
  }

  const brewBin = findUnixBinary("brew");
  if (!brewBin) {
    return {
      ok: false,
      alreadyInstalled: false,
      detail:
        "Homebrew was not found in /opt/homebrew/bin or /usr/local/bin. Install Homebrew (https://brew.sh) or click AI Assist.",
    };
  }

  try {
    await execFileAsync(brewBin, ["install", "vjeantet/tap/alerter"], {
      timeout: 180_000,
      env: {
        ...process.env,
        HOMEBREW_NO_AUTO_UPDATE: "1",
        HOMEBREW_NO_ENV_HINTS: "1",
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      alreadyInstalled: false,
      detail: `brew install vjeantet/tap/alerter failed: ${msg.slice(0, 300)}`,
    };
  }

  if (findUnixBinary("alerter")) {
    // Refresh macOS usernoted cache so newly installed alerter / Terminal notification permissions take effect immediately
    await execFileAsync("killall", ["usernoted"], { timeout: 3_000 }).catch(
      () => {},
    );
    return {
      ok: true,
      alreadyInstalled: false,
      detail:
        "Installed alerter via Homebrew! In System Settings → Notifications → Terminal (or alerter), enable Allow Notifications and choose Alerts so action buttons stay on screen.",
    };
  }

  return {
    ok: false,
    alreadyInstalled: false,
    detail:
      "Homebrew finished, but the 'alerter' binary was not found in PATH. Try restarting BB or running: brew install vjeantet/tap/alerter",
  };
};

/**
 * Windows: Registers HKCU:\Software\Classes\bb-email protocol handler without admin rights.
 * macOS / Linux: no registry setup required.
 */
export const ensureNotificationSetup = async (
  stateDir: string,
  loopbackBaseUrl: string,
): Promise<boolean> => {
  if (process.platform === "darwin" || process.platform === "linux") {
    return true;
  }
  if (process.platform !== "win32") return false;

  try {
    const helperDir = join(stateDir, "win-toast");
    mkdirSync(helperDir, { recursive: true });

    const vbsPath = join(helperDir, "handle-toast.vbs");
    const base = loopbackBaseUrl.replace(/\/+$/, "");
    if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
      return false;
    }
    const endpoint = `${base}/api/v1/plugins/email/http/toast-action`;
    const emailPanelUrl = `${base}/plugins/email/email`;
    const candidateExes = [
      process.execPath.toLowerCase().endsWith("\\bb.exe") ? process.execPath : "",
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "Programs", "bb", "bb.exe")
        : "",
      process.env.ProgramFiles ? join(process.env.ProgramFiles, "bb", "bb.exe") : "",
    ].filter(Boolean);
    const detectedBbExe = candidateExes.find((p) => existsSync(p)) ?? "";
    const vbsContent = [
      "On Error Resume Next",
      "If WScript.Arguments.Count = 0 Then WScript.Quit 0",
      "Dim rawUri, pos, token, url, http, isOpen, sh, fso, bbExe, re, verified",
      "rawUri = WScript.Arguments(0)",
      'isOpen = (InStr(1, rawUri, "bb-email://open", 1) = 1)',
      'pos = InStr(rawUri, "token=")',
      "If pos = 0 Then WScript.Quit 0",
      "token = Mid(rawUri, pos + 6)",
      'If InStr(token, "&") > 0 Then token = Left(token, InStr(token, "&") - 1)',
      'Set re = New RegExp',
      're.Pattern = "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$"',
      "If Not re.Test(token) Then WScript.Quit 0",
      "verified = False",
      `url = "${endpoint}?token=" & token`,
      'Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")',
      "http.setTimeouts 3000, 3000, 5000, 15000",
      'http.Open "GET", url, False',
      "http.Send",
      "If Err.Number = 0 And http.Status = 200 Then verified = True",
      "If isOpen And verified Then",
      '  Set sh = CreateObject("WScript.Shell")',
      '  Set fso = CreateObject("Scripting.FileSystemObject")',
      `  bbExe = "${detectedBbExe.replace(/"/g, '""')}"`,
      '  If bbExe = "" Then bbExe = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\\Programs\\bb\\bb.exe")',
      "  If fso.FileExists(bbExe) Then",
      '    sh.Run Chr(34) & bbExe & Chr(34), 1, False',
      "  Else",
      `    sh.Run "${emailPanelUrl}", 1, False`,
      "  End If",
      "End If",
      "WScript.Quit 0",
    ].join("\r\n");

    // Write UTF-16LE with BOM so wscript.exe handles non-ASCII Windows usernames properly
    writeFileSync(vbsPath, Buffer.from(`\uFEFF${vbsContent}`, "utf16le"));

    const commandVal = `wscript.exe //B //NoLogo "${vbsPath}" "%1"`;
    const psScript = [
      `$reg = "HKCU:\\Software\\Classes\\bb-email"`,
      `New-Item -Path $reg -Force | Out-Null`,
      `Set-ItemProperty -Path $reg -Name "(Default)" -Value "URL:BB Email Action Protocol"`,
      `Set-ItemProperty -Path $reg -Name "URL Protocol" -Value ""`,
      `New-Item -Path "$reg\\shell\\open\\command" -Force | Out-Null`,
      `Set-ItemProperty -Path "$reg\\shell\\open\\command" -Name "(Default)" -Value '${commandVal.replace(/'/g, "''")}'`,
    ].join("; ");

    await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 10_000 },
    );
    return true;
  } catch {
    return false;
  }
};

export const focusBbWindow = async (): Promise<void> => {
  try {
    if (process.platform === "win32") {
      const psScript = [
        'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public class WinFocus { [DllImport(\\"user32.dll\\")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport(\\"user32.dll\\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); }"',
        '$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -eq "bb" } | Select-Object -First 1',
        'if ($p) { [WinFocus]::ShowWindow($p.MainWindowHandle, 9) | Out-Null; [WinFocus]::SetForegroundWindow($p.MainWindowHandle) | Out-Null }',
      ].join("; ");
      await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", psScript],
        { windowsHide: true, timeout: 5_000 },
      );
    } else if (process.platform === "darwin") {
      // `open -a` fails silently with non-zero exit if BB isn't installed as BB.app (no "Where is BB?" dialog)
      await execFileAsync("open", ["-a", "BB"], { timeout: 5_000 }).catch(
        () => {},
      );
    } else if (
      process.platform === "linux" &&
      process.env.XDG_SESSION_TYPE !== "wayland"
    ) {
      await execFileAsync("wmctrl", ["-a", "BB"], { timeout: 3_000 }).catch(
        () => {},
      );
    }
  } catch {
    // Best-effort focus
  }
};

const showRawWindowsToast = async (toastXml: string): Promise<void> => {
  // Pass base64 XML via stdin (never CLI argv) so email content & signed tokens never appear in process/PowerShell logs
  const b64Xml = Buffer.from(toastXml, "utf8").toString("base64");
  const psScript = [
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
    "$b64 = [Console]::In.ReadToEnd().Trim()",
    "$xmlText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))",
    "$xml = [Windows.Data.Xml.Dom.XmlDocument]::New()",
    "$xml.LoadXml($xmlText)",
    "$toast = [Windows.UI.Notifications.ToastNotification]::New($xml)",
    "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)",
  ].join("; ");

  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 10_000 },
      (err) => {
        if (err) reject(err);
        else resolve();
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(b64Xml, "utf8");
  });
};

const sendMacBasicFallback = async (
  safeTitle: string,
  safeSubtitle: string,
  safeBody: string,
  viewEndpointUrl: string,
): Promise<void> => {
  if (LOOPBACK_ACTION_URL_RE.test(viewEndpointUrl)) {
    try {
      const notifierBin = resolveTerminalNotifierPath();
      await execFileAsync(
        notifierBin,
        [
          "-title",
          safeTitle,
          "-subtitle",
          safeSubtitle,
          "-message",
          safeBody,
          "-sound",
          "default",
          "-execute",
          `curl -s "${viewEndpointUrl}"`,
        ],
        { timeout: 5_000 },
      );
      return;
    } catch {
      // Fall back to built-in macOS Notification Center via osascript
    }
  }

  // Pass untrusted text via argv (never string interpolation!) to eliminate AppleScript injection
  const script = [
    "on run argv",
    '  display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv) sound name "default"',
    "end run",
  ].join("\n");
  await execFileAsync(
    "osascript",
    ["-e", script, "--", safeBody, safeTitle, safeSubtitle],
    { timeout: 5_000 },
  );
};

export const mapMacAlerterOutputToAction = (
  rawOutput: string,
): ToastActionKind | null => {
  const val = rawOutput.trim();
  if (!val || val === "@CLOSED" || val === "@TIMEOUT") return null;
  if (val === "@CONTENTCLICKED" || val === "Open") return "view";
  if (val === "Delete") return "trash";
  if (val === "Ignore") return "unimportant";
  if (val === "Spam") return "spam";
  if (val.startsWith("{")) {
    try {
      const parsed = JSON.parse(val) as {
        activationType?: string;
        activationValue?: string;
      };
      if (parsed.activationType === "contentsClicked") return "view";
      if (typeof parsed.activationValue === "string") {
        return mapMacAlerterOutputToAction(parsed.activationValue);
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return null;
};

const buildMacAlerterArgs = (
  safeTitle: string,
  safeSubtitle: string,
  safeBody: string,
  withActions: boolean,
  legacySingleDash: boolean,
): string[] => {
  if (legacySingleDash) {
    return [
      "-title",
      safeTitle,
      "-subtitle",
      safeSubtitle,
      "-message",
      safeBody,
      "-sound",
      "default",
      "-closeLabel",
      "Close",
      "-timeout",
      "300",
      ...(withActions
        ? ["-dropdownLabel", "Actions", "-actions", "Delete,Ignore,Spam"]
        : ["-actions", "Open"]),
    ];
  }
  return [
    "--title",
    safeTitle,
    "--subtitle",
    safeSubtitle,
    "--message",
    safeBody,
    "--sound",
    "default",
    "--close-label",
    "Close",
    "--timeout",
    "300",
    ...(withActions
      ? ["--dropdown-label", "Actions", "--actions", "Delete,Ignore,Spam"]
      : ["--actions", "Open"]),
  ];
};

const spawnMacAlerter = (
  alerterBin: string,
  safeTitle: string,
  safeSubtitle: string,
  safeBody: string,
  viewEndpointUrl: string,
  messageId: string,
  withActions: boolean,
  legacySingleDash: boolean,
  onAction?: DirectActionCallback,
): void => {
  const args = buildMacAlerterArgs(
    safeTitle,
    safeSubtitle,
    safeBody,
    withActions,
    legacySingleDash,
  );
  const child = spawn(alerterBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeNotificationChildren.add(child);

  const maxLifetime = setTimeout(() => {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }, 15 * 60 * 1000);
  maxLifetime.unref();

  let out = "";
  let errOut = "";
  let fellBack = false;
  child.on("error", () => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    if (!fellBack) {
      fellBack = true;
      void sendMacBasicFallback(
        safeTitle,
        safeSubtitle,
        safeBody,
        viewEndpointUrl,
      ).catch(() => {});
    }
  });
  child.stdout?.on("data", (d: Buffer) => {
    out += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    errOut += d.toString("utf8");
  });
  child.on("close", (code) => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    const act = mapMacAlerterOutputToAction(out);
    if (act && onAction) {
      void Promise.resolve(onAction(act, messageId)).catch(() => {
        // Prevent unhandledRejection when macOS action runs offline
      });
      return;
    }
    if (code !== 0 && !out.trim() && !fellBack) {
      fellBack = true;
      if (
        !legacySingleDash &&
        /unknown option|unrecognized|invalid option|usage:/i.test(errOut)
      ) {
        spawnMacAlerter(
          alerterBin,
          safeTitle,
          safeSubtitle,
          safeBody,
          viewEndpointUrl,
          messageId,
          withActions,
          true,
          onAction,
        );
        return;
      }
      void sendMacBasicFallback(
        safeTitle,
        safeSubtitle,
        safeBody,
        viewEndpointUrl,
      ).catch(() => {});
    }
  });
};

const sendMacNotification = async (
  title: string,
  subtitle: string,
  body: string,
  viewEndpointUrl: string,
  messageId: string,
  withActions: boolean,
  onAction?: DirectActionCallback,
): Promise<void> => {
  const safeTitle = guardLeadingDash(title);
  const safeSubtitle = guardLeadingDash(subtitle);
  const safeBody = guardLeadingDash(body);

  // Prefer `alerter` on macOS: provides true native Notification Center action buttons (Delete / Ignore / Spam) + click-to-open
  const alerterBin = findUnixBinary("alerter");
  if (alerterBin) {
    spawnMacAlerter(
      alerterBin,
      safeTitle,
      safeSubtitle,
      safeBody,
      viewEndpointUrl,
      messageId,
      withActions,
      false,
      onAction,
    );
    return;
  }

  await sendMacBasicFallback(safeTitle, safeSubtitle, safeBody, viewEndpointUrl);
};

export const mapLinuxNotificationAction = (
  rawOutput: string,
): ToastActionKind | null => {
  const key = rawOutput.trim();
  if (key === "default" || key === "view") return "view";
  if (key === "trash" || key === "unimportant" || key === "spam") return key;
  return null;
};

const LINUX_DBUS_NOTIFY_PY = [
  "import json, sys",
  "from gi.repository import Gio, GLib",
  "cfg = json.loads(sys.stdin.read())",
  "conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)",
  "proxy = Gio.DBusProxy.new_sync(conn, Gio.DBusProxyFlags.NONE, None, 'org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', None)",
  "loop = GLib.MainLoop()",
  "state = {'id': None}",
  "def on_action(_c, _s, _p, _i, _sig, params, _u):",
  "    nid, key = params.unpack()",
  "    if state['id'] is not None and nid == state['id']:",
  "        sys.stdout.write(str(key) + '\\n')",
  "        sys.stdout.flush()",
  "        loop.quit()",
  "def on_closed(_c, _s, _p, _i, _sig, params, _u):",
  "    nid, _reason = params.unpack()",
  "    if state['id'] is not None and nid == state['id']:",
  "        loop.quit()",
  "conn.signal_subscribe('org.freedesktop.Notifications', 'org.freedesktop.Notifications', 'ActionInvoked', '/org/freedesktop/Notifications', None, Gio.DBusSignalFlags.NONE, on_action, None)",
  "conn.signal_subscribe('org.freedesktop.Notifications', 'org.freedesktop.Notifications', 'NotificationClosed', '/org/freedesktop/Notifications', None, Gio.DBusSignalFlags.NONE, on_closed, None)",
  "actions = ['default', 'Open', 'trash', 'Delete', 'unimportant', 'Ignore', 'spam', 'Spam'] if cfg.get('withActions') else ['default', 'Open']",
  "reply = proxy.call_sync('Notify', GLib.Variant('(susssasa{sv}i)', ('BB Email', 0, 'mail-unread', cfg['title'], cfg['body'], actions, {}, 15000)), Gio.DBusCallFlags.NONE, 5000, None)",
  "state['id'] = reply.unpack()[0]",
  "GLib.timeout_add_seconds(900, lambda: (loop.quit(), False)[1])",
  "loop.run()",
].join("\n");

const sendLinuxPlainFallback = (safeTitle: string, safeBody: string): void => {
  const notifyBin = findUnixBinary("notify-send") ?? "notify-send";
  const fb = spawn(
    notifyBin,
    ["--app-name=BB Email", "--icon=mail-unread", "--", safeTitle, safeBody],
    { detached: true, stdio: "ignore" },
  );
  fb.on("error", () => {});
  fb.unref();
};

const sendLinuxDbusInteractiveNotification = (
  safeTitle: string,
  safeBody: string,
  messageId: string,
  withActions: boolean,
  onAction?: DirectActionCallback,
  allowPlainFallback = true,
): void => {
  const pythonBin = findUnixBinary("python3") ?? "python3";
  const child = spawn(pythonBin, ["-c", LINUX_DBUS_NOTIFY_PY], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  activeNotificationChildren.add(child);

  const maxLifetime = setTimeout(() => {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }, 15 * 60 * 1000);
  maxLifetime.unref();

  let out = "";
  let fellBack = false;
  child.on("error", () => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    if (allowPlainFallback && !fellBack) {
      fellBack = true;
      sendLinuxPlainFallback(safeTitle, safeBody);
    }
  });
  child.stdout?.on("data", (d: Buffer) => {
    out += d.toString("utf8");
  });
  child.on("close", (code) => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    const act = mapLinuxNotificationAction(out);
    if (code === 0 && act && onAction) {
      void Promise.resolve(onAction(act, messageId)).catch(() => {
        // Prevent unhandledRejection crash when Linux action fails offline
      });
      return;
    }
    if (code !== 0 && allowPlainFallback && !fellBack) {
      fellBack = true;
      sendLinuxPlainFallback(safeTitle, safeBody);
    }
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end(
    JSON.stringify({ title: safeTitle, body: safeBody, withActions }),
    "utf8",
  );
};

const sendLinuxInteractiveNotification = (
  title: string,
  body: string,
  messageId: string,
  withActions: boolean,
  onAction?: DirectActionCallback,
): void => {
  const safeTitle = stripControlChars(decodeBasicEntities(title));
  const safeBody = escapePango(body);
  const notifyBin = findUnixBinary("notify-send");

  if (!notifyBin) {
    sendLinuxDbusInteractiveNotification(
      safeTitle,
      safeBody,
      messageId,
      withActions,
      onAction,
      false,
    );
    return;
  }

  const args = [
    "--app-name=BB Email",
    "--icon=mail-unread",
    "--expire-time=15000",
    "--action=default=Open",
    ...(withActions
      ? [
          "--action=trash=Delete",
          "--action=unimportant=Ignore",
          "--action=spam=Spam",
        ]
      : []),
    "--wait",
    "--",
    safeTitle,
    safeBody,
  ];
  // Use LC_MESSAGES=C (never LC_ALL=C) so UTF-8 / Cyrillic email text is preserved while CLI errors stay English
  const child = spawn(notifyBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, LC_MESSAGES: "C" },
  });
  activeNotificationChildren.add(child);

  // Prevent infinite orphaned wait processes if notification is never dismissed
  const maxLifetime = setTimeout(() => {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }, 15 * 60 * 1000);
  maxLifetime.unref();

  let out = "";
  let errOut = "";
  let fellBack = false;
  child.on("error", () => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    if (!fellBack) {
      fellBack = true;
      sendLinuxDbusInteractiveNotification(
        safeTitle,
        safeBody,
        messageId,
        withActions,
        onAction,
        true,
      );
    }
  });
  child.stdout?.on("data", (d: Buffer) => {
    out += d.toString("utf8");
  });
  child.stderr?.on("data", (d: Buffer) => {
    errOut += d.toString("utf8");
  });
  child.on("close", (code) => {
    clearTimeout(maxLifetime);
    activeNotificationChildren.delete(child);
    const act = mapLinuxNotificationAction(out);
    if (code === 0 && act && onAction) {
      void Promise.resolve(onAction(act, messageId)).catch(() => {
        // Prevent unhandledRejection crash when Linux action fails offline
      });
      return;
    }
    // On Ubuntu 22.04 (libnotify 0.7.9) `notify-send` lacks `--action`/`--wait`; fall back to interactive D-Bus via python3-gi
    if (
      code !== 0 &&
      !fellBack &&
      /action|unknown option|wait|unrecognized/i.test(errOut)
    ) {
      fellBack = true;
      sendLinuxDbusInteractiveNotification(
        safeTitle,
        safeBody,
        messageId,
        withActions,
        onAction,
        true,
      );
    }
  });
};

export const sendEmailNotification = async (
  msg: MessageRow,
  accountEmail: string,
  tokens: ToastTokenStore,
  loopbackBaseUrl: string,
  onDirectAction?: DirectActionCallback,
): Promise<void> => {
  const sender = (msg.from_name || msg.from_email).slice(0, 80);
  const subject = (msg.subject || "(no subject)").slice(0, 120);
  const snippet = (msg.snippet || "").slice(0, 160);

  if (process.platform === "win32") {
    const viewTok = tokens.sign("view", msg.id);
    const trashTok = tokens.sign("trash", msg.id);
    const muteTok = tokens.sign("unimportant", msg.id);
    const spamTok = tokens.sign("spam", msg.id);

    const toastXml = `<toast duration="long" launch="bb-email://open?token=${viewTok}" activationType="protocol">
  <visual>
    <binding template="ToastGeneric">
      <text>${escapeXml(sender)}</text>
      <text>${escapeXml(subject)}</text>
      <text>${escapeXml(snippet)}</text>
      <text placement="attribution">${escapeXml(accountEmail)}</text>
    </binding>
  </visual>
  <actions>
    <action content="Delete" arguments="bb-email://act?token=${trashTok}" activationType="protocol" />
    <action content="Ignore" arguments="bb-email://act?token=${muteTok}" activationType="protocol" />
    <action content="Spam" arguments="bb-email://act?token=${spamTok}" activationType="protocol" />
  </actions>
</toast>`;
    await showRawWindowsToast(toastXml);
    return;
  }

  if (process.platform === "darwin") {
    const viewTok = tokens.sign("view", msg.id);
    const base = loopbackBaseUrl.replace(/\/$/, "");
    const viewUrl = `${base}/api/v1/plugins/email/http/toast-action?token=${viewTok}`;
    await sendMacNotification(
      `${sender} (${accountEmail})`,
      subject,
      snippet || "New email",
      viewUrl,
      msg.id,
      true,
      onDirectAction,
    );
    return;
  }

  if (process.platform === "linux") {
    sendLinuxInteractiveNotification(
      `${sender} · ${accountEmail}`,
      `${subject}\n${snippet}`.trim(),
      msg.id,
      true,
      onDirectAction,
    );
  }
};

export const sendSummaryNotification = async (
  count: number,
  latestSubject: string,
  latestMessageId: string,
  tokens: ToastTokenStore,
  loopbackBaseUrl: string,
  onDirectAction?: DirectActionCallback,
): Promise<void> => {
  const title = `New emails: ${count}`;
  const body = `Latest: ${latestSubject.slice(0, 120)}`;

  if (process.platform === "win32") {
    const viewTok = tokens.sign("view", latestMessageId);
    const toastXml = `<toast duration="long" launch="bb-email://open?token=${viewTok}" activationType="protocol">
  <visual>
    <binding template="ToastGeneric">
      <text>${escapeXml(title)}</text>
      <text>${escapeXml(body)}</text>
    </binding>
  </visual>
</toast>`;
    await showRawWindowsToast(toastXml);
    return;
  }

  if (process.platform === "darwin") {
    const viewTok = tokens.sign("view", latestMessageId);
    const base = loopbackBaseUrl.replace(/\/$/, "");
    const viewUrl = `${base}/api/v1/plugins/email/http/toast-action?token=${viewTok}`;
    await sendMacNotification(
      "BB Email",
      title,
      body,
      viewUrl,
      latestMessageId,
      false,
      onDirectAction,
    );
    return;
  }

  if (process.platform === "linux") {
    sendLinuxInteractiveNotification(
      title,
      body,
      latestMessageId,
      false,
      onDirectAction,
    );
  }
};

export const AUTH_ACCOUNTS_SENTINEL = "__accounts__";

export const sendAuthExpiredNotification = async (
  emails: string[],
  tokens: ToastTokenStore,
  loopbackBaseUrl: string,
  onDirectAction?: DirectActionCallback,
): Promise<void> => {
  if (emails.length === 0) return;
  const first = emails[0]!;
  const extra = emails.length > 1 ? ` (+${emails.length - 1} more)` : "";
  const title = "BB Mail — Reconnect required";
  const body = `Gmail authorization expired for ${first}${extra}. Click to open Accounts and reconnect.`;

  if (process.platform === "win32") {
    const viewTok = tokens.sign("view", AUTH_ACCOUNTS_SENTINEL);
    const toastXml = `<toast duration="long" launch="bb-email://open?token=${viewTok}" activationType="protocol">
  <visual>
    <binding template="ToastGeneric">
      <text>${escapeXml(title)}</text>
      <text>${escapeXml(body)}</text>
    </binding>
  </visual>
</toast>`;
    await showRawWindowsToast(toastXml);
    return;
  }

  if (process.platform === "darwin") {
    const viewTok = tokens.sign("view", AUTH_ACCOUNTS_SENTINEL);
    const base = loopbackBaseUrl.replace(/\/$/, "");
    const viewUrl = `${base}/api/v1/plugins/email/http/toast-action?token=${viewTok}`;
    await sendMacNotification(
      "BB Mail",
      title,
      body,
      viewUrl,
      AUTH_ACCOUNTS_SENTINEL,
      false,
      onDirectAction,
    );
    return;
  }

  if (process.platform === "linux") {
    sendLinuxInteractiveNotification(
      title,
      body,
      AUTH_ACCOUNTS_SENTINEL,
      false,
      onDirectAction,
    );
  }
};
