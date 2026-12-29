import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PLUGIN_GITHUB_REPO = "AnPaKo/bb-mail";
const GITHUB_RELEASES_LATEST_URL = `https://api.github.com/repos/${PLUGIN_GITHUB_REPO}/releases/latest`;
const CHECK_INITIAL_DELAY_MS = 2 * 60_000;
const CHECK_INTERVAL_MS = 60 * 60_000;
const SAME_VERSION_RETRY_COOLDOWN_MS = 6 * 60 * 60_000;
const KV_LAST_BOOTED_VERSION = "auto_update_last_booted_version_v1";

/**
 * Parses stable semver strings ("1.0.4" or "v1.0.4").
 * Returns null for invalid or prerelease versions so auto-update only tracks stable releases.
 */
export const parseSemver = (
  raw: string | null | undefined,
): [number, number, number] | null => {
  if (!raw) return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return [major, minor, patch];
};

export const compareSemver = (a: string, b: string): number => {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  if (pa[1] !== pb[1]) return pa[1] - pb[1];
  return pa[2] - pb[2];
};

export const readInstalledPluginVersion = (): string => {
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 4; depth += 1) {
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (
          parsed.name === "bb-plugin-email" &&
          parsed.version &&
          parseSemver(parsed.version)
        ) {
          return parsed.version.trim();
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through
  }
  return "0.0.0";
};

export interface GithubLatestResult {
  tag: string | null;
  etag: string | null;
  notModified: boolean;
}

const fetchLatestGithubRelease = async (
  currentVersion: string,
  etag: string | null,
): Promise<GithubLatestResult> => {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `bb-mail/${currentVersion}`,
  };
  if (etag) headers["If-None-Match"] = etag;

  const res = await fetch(GITHUB_RELEASES_LATEST_URL, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 304) {
    return { tag: null, etag, notModified: true };
  }
  if (!res.ok) {
    throw new Error(`GitHub release check HTTP ${res.status}`);
  }
  const nextEtag = res.headers.get("etag") ?? etag;
  const json = (await res.json()) as {
    tag_name?: string;
    draft?: boolean;
    prerelease?: boolean;
  };
  if (json.draft || json.prerelease || !json.tag_name) {
    return { tag: null, etag: nextEtag, notModified: false };
  }
  return { tag: json.tag_name.trim(), etag: nextEtag, notModified: false };
};

export interface BbOutdatedEntry {
  id: string;
  outcome: string;
  installed?: { version?: string; label?: string; display?: string };
  candidate?: { version?: string; label?: string; display?: string };
}

/**
 * Builds an enriched PATH so GUI-launched BB processes (especially macOS BB.app,
 * which inherits only /usr/bin:/bin:/usr/sbin:/sbin) can find `bb`, `node`, `git`, and `npm`.
 */
export const buildBbChildEnv = (
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => {
  const home = homedir();
  const existing = (baseEnv.PATH || baseEnv.Path || "")
    .split(delimiter)
    .filter(Boolean);
  const extras: string[] = [];

  if (process.execPath) {
    extras.push(dirname(process.execPath));
  }
  if (platform === "darwin") {
    extras.push(
      "/Applications/BB.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/host-daemon/dist",
      join(
        home,
        "Applications",
        "BB.app",
        "Contents",
        "Resources",
        "app.asar.unpacked",
        "node_modules",
        "bb-app",
        "host-daemon",
        "dist",
      ),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      join(home, ".local", "bin"),
      "/usr/bin",
      "/bin",
    );
  } else if (platform === "win32") {
    const localApp = baseEnv.LOCALAPPDATA || join(home, "AppData", "Local");
    extras.push(
      join(
        localApp,
        "Programs",
        "bb",
        "resources",
        "app.asar.unpacked",
        "node_modules",
        "bb-app",
        "host-daemon",
        "dist",
      ),
    );
  } else {
    extras.push("/usr/local/bin", join(home, ".local", "bin"), "/usr/bin", "/bin");
  }

  const seen = new Set<string>();
  const merged: string[] = [];
  for (const entry of [...existing, ...extras]) {
    const key = platform === "win32" ? entry.toLowerCase() : entry;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(entry);
    }
  }
  const nextPath = merged.join(delimiter);
  return platform === "win32"
    ? { ...baseEnv, Path: nextPath, PATH: nextPath }
    : { ...baseEnv, PATH: nextPath };
};

/**
 * Resolves the exact `bb` CLI executable path across macOS BB.app, Windows, and Linux
 * so auto-update never fails with `spawn bb ENOENT` under GUI-launched environments.
 */
export const resolveBbExecutable = (
  platform: NodeJS.Platform = process.platform,
  checkExists: (p: string) => boolean = existsSync,
): string => {
  const envOverride = process.env.BB_CLI || process.env.BB_BIN;
  if (envOverride && checkExists(envOverride)) {
    return envOverride;
  }

  const home = homedir();
  const binName = platform === "win32" ? "bb.cmd" : "bb";
  const candidates: string[] = [];

  // Walk up from current host script / execPath to locate bundled host-daemon/dist/bb
  for (const anchor of [process.argv[1], process.execPath]) {
    if (!anchor) continue;
    let cur = dirname(anchor);
    for (let depth = 0; depth < 6; depth += 1) {
      candidates.push(join(cur, "host-daemon", "dist", binName));
      candidates.push(
        join(
          cur,
          "Resources",
          "app.asar.unpacked",
          "node_modules",
          "bb-app",
          "host-daemon",
          "dist",
          binName,
        ),
      );
      candidates.push(
        join(
          cur,
          "resources",
          "app.asar.unpacked",
          "node_modules",
          "bb-app",
          "host-daemon",
          "dist",
          binName,
        ),
      );
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  if (platform === "darwin") {
    candidates.push(
      "/Applications/BB.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/host-daemon/dist/bb",
      join(
        home,
        "Applications",
        "BB.app",
        "Contents",
        "Resources",
        "app.asar.unpacked",
        "node_modules",
        "bb-app",
        "host-daemon",
        "dist",
        "bb",
      ),
      "/opt/homebrew/bin/bb",
      "/usr/local/bin/bb",
      join(home, ".local", "bin", "bb"),
    );
  } else if (platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    candidates.push(
      join(
        localApp,
        "Programs",
        "bb",
        "resources",
        "app.asar.unpacked",
        "node_modules",
        "bb-app",
        "host-daemon",
        "dist",
        "bb.cmd",
      ),
    );
  } else {
    candidates.push("/usr/local/bin/bb", join(home, ".local", "bin", "bb"), "/usr/bin/bb");
  }

  for (const c of candidates) {
    if (checkExists(c)) return c;
  }
  return binName;
};

const getBbCommandSpec = (
  args: string[],
): { file: string; args: string[]; env: NodeJS.ProcessEnv } => {
  const bbBin = resolveBbExecutable();
  const env = buildBbChildEnv();
  if (process.platform === "win32") {
    return {
      file: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", bbBin, ...args],
      env,
    };
  }
  return { file: bbBin, args, env };
};

const queryBbOutdatedForEmail = async (): Promise<BbOutdatedEntry | null> => {
  const spec = getBbCommandSpec(["plugin", "outdated", "--json"]);
  const { stdout } = await execFileAsync(spec.file, spec.args, {
    env: spec.env,
    timeout: 25_000,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as unknown;
  if (!Array.isArray(parsed)) return null;
  for (const item of parsed) {
    if (
      item &&
      typeof item === "object" &&
      (item as { id?: unknown }).id === "email"
    ) {
      return item as BbOutdatedEntry;
    }
  }
  return null;
};

const dispatchBbPluginUpdate = async (): Promise<void> => {
  // `--no-wait` queues the server-side update job inside BB and returns immediately (~0.5s);
  // the job survives plugin reload/disposal cleanly and reports any CLI/exec error right away.
  const spec = getBbCommandSpec([
    "plugin",
    "update",
    "email",
    "--yes",
    "--no-wait",
  ]);
  await execFileAsync(spec.file, spec.args, {
    env: spec.env,
    timeout: 20_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
};

export interface AutoUpdateKv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export interface AutoUpdateLogger {
  logInfo: (msg: string) => void;
  logWarn: (msg: string) => void;
  activity: (level: "info" | "warn" | "error", msg: string) => void;
}

export interface AutoUpdateCheckResult {
  status: "skipped" | "up_to_date" | "pinned" | "updating" | "error";
  currentVersion: string;
  latestVersion: string | null;
  detail: string;
}

export interface AutoUpdaterDeps {
  currentVersion?: string;
  now?: () => number;
  fetchLatest?: (
    currentVersion: string,
    etag: string | null,
  ) => Promise<GithubLatestResult>;
  queryOutdated?: () => Promise<BbOutdatedEntry | null>;
  spawnUpdate?: () => Promise<void> | boolean;
}

export class PluginAutoUpdater {
  readonly currentVersion: string;
  private readonly now: () => number;
  private readonly fetchLatest: (
    currentVersion: string,
    etag: string | null,
  ) => Promise<GithubLatestResult>;
  private readonly queryOutdated: () => Promise<BbOutdatedEntry | null>;
  private readonly spawnUpdate: () => Promise<void> | boolean;

  private readonly startedAt: number;
  private lastCheckAt = 0;
  private inFlight = false;
  private etag: string | null = null;
  private lastKnownRemoteTag: string | null = null;
  private lastAttemptedTag: string | null = null;
  private lastAttemptAt = 0;
  private loggedPinnedNotice = false;

  constructor(deps: AutoUpdaterDeps = {}) {
    this.currentVersion = deps.currentVersion ?? readInstalledPluginVersion();
    this.now = deps.now ?? (() => Date.now());
    this.fetchLatest = deps.fetchLatest ?? fetchLatestGithubRelease;
    this.queryOutdated = deps.queryOutdated ?? queryBbOutdatedForEmail;
    this.spawnUpdate = deps.spawnUpdate ?? dispatchBbPluginUpdate;
    this.startedAt = this.now();
  }

  async recordBootAndLogIfUpdated(
    kv: AutoUpdateKv,
    logger: AutoUpdateLogger,
  ): Promise<boolean> {
    if (!parseSemver(this.currentVersion) || this.currentVersion === "0.0.0") {
      return false;
    }
    const prev = await kv.get<string>(KV_LAST_BOOTED_VERSION);
    await kv.set(KV_LAST_BOOTED_VERSION, this.currentVersion);
    if (prev && compareSemver(this.currentVersion, prev) > 0) {
      const msg = `Auto-updated BB Mail to v${this.currentVersion} (from v${prev})`;
      logger.logInfo(msg);
      logger.activity("info", msg);
      return true;
    }
    return false;
  }

  async maybeCheckAndUpdate(options: {
    enabled: boolean;
    busy?: boolean;
    force?: boolean;
    logger: AutoUpdateLogger;
  }): Promise<AutoUpdateCheckResult> {
    const { enabled, busy = false, force = false, logger } = options;
    const makeRes = (
      status: AutoUpdateCheckResult["status"],
      latestVersion: string | null,
      detail: string,
    ): AutoUpdateCheckResult => ({
      status,
      currentVersion: this.currentVersion,
      latestVersion,
      detail,
    });

    if (!enabled && !force) {
      return makeRes("skipped", this.lastKnownRemoteTag, "Auto-update disabled");
    }
    if (busy || this.inFlight) {
      return makeRes("skipped", this.lastKnownRemoteTag, "Check deferred (busy)");
    }
    if (!parseSemver(this.currentVersion) || this.currentVersion === "0.0.0") {
      return makeRes("skipped", null, "Version unavailable");
    }

    const nowMs = this.now();
    if (!force) {
      if (nowMs - this.startedAt < CHECK_INITIAL_DELAY_MS) {
        return makeRes("skipped", this.lastKnownRemoteTag, "Startup grace window");
      }
      if (this.lastCheckAt > 0 && nowMs - this.lastCheckAt < CHECK_INTERVAL_MS) {
        return makeRes("skipped", this.lastKnownRemoteTag, "Checked recently");
      }
    }

    this.inFlight = true;
    this.lastCheckAt = nowMs;
    try {
      const latest = await this.fetchLatest(
        this.currentVersion,
        force ? null : this.etag,
      );
      this.etag = latest.etag;
      const remoteTag = latest.notModified
        ? this.lastKnownRemoteTag
        : latest.tag;
      if (remoteTag) this.lastKnownRemoteTag = remoteTag;

      if (!remoteTag || !parseSemver(remoteTag)) {
        return makeRes(
          "up_to_date",
          null,
          `BB Mail v${this.currentVersion} is up to date.`,
        );
      }
      const cleanRemote = remoteTag.replace(/^v/, "");
      if (compareSemver(cleanRemote, this.currentVersion) <= 0) {
        return makeRes(
          "up_to_date",
          cleanRemote,
          `BB Mail v${this.currentVersion} is up to date.`,
        );
      }

      if (
        !force &&
        this.lastAttemptedTag === remoteTag &&
        nowMs - this.lastAttemptAt < SAME_VERSION_RETRY_COOLDOWN_MS
      ) {
        return makeRes(
          "skipped",
          cleanRemote,
          `Update to v${cleanRemote} was already attempted recently.`,
        );
      }

      const bbEntry = await this.queryOutdated();
      if (!bbEntry) {
        const msg = `Could not inspect BB plugin status for email (latest is v${cleanRemote}).`;
        logger.logWarn(msg);
        logger.activity("warn", msg);
        return makeRes("error", cleanRemote, msg);
      }

      if (bbEntry.outcome !== "update-available") {
        const detail =
          bbEntry.outcome === "pinned"
            ? `v${cleanRemote} is available, but this install is pinned (${bbEntry.installed?.display ?? "local path"}).`
            : `BB reported status "${bbEntry.outcome}" (latest v${cleanRemote}).`;
        if (bbEntry.outcome === "pinned" && !this.loggedPinnedNotice) {
          this.loggedPinnedNotice = true;
          logger.logInfo(detail);
        }
        return makeRes(
          bbEntry.outcome === "current" ? "up_to_date" : "pinned",
          cleanRemote,
          detail,
        );
      }

      this.lastAttemptedTag = remoteTag;
      this.lastAttemptAt = nowMs;
      const candidateLabel = bbEntry.candidate?.label ?? cleanRemote;
      logger.logInfo(
        `Auto-updating BB Mail from v${this.currentVersion} to v${candidateLabel} in background…`,
      );
      logger.activity(
        "info",
        `Updating BB Mail to v${candidateLabel} (from v${this.currentVersion})…`,
      );
      await this.spawnUpdate();
      return makeRes(
        "updating",
        candidateLabel,
        `Updating BB Mail from v${this.currentVersion} to v${candidateLabel} in the background…`,
      );
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      const summary = `Auto-update check failed: ${errMsg.slice(0, 180)}`;
      logger.logWarn(summary);
      logger.activity("warn", summary);
      return makeRes("error", this.lastKnownRemoteTag?.replace(/^v/, "") ?? null, summary);
    } finally {
      this.inFlight = false;
    }
  }
}
