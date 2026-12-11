import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
        if (parsed.name === "bb-plugin-email" && parsed.version && parseSemver(parsed.version)) {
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

const getBbCommandSpec = (
  args: string[],
): { file: string; args: string[] } => {
  if (process.platform === "win32") {
    return {
      file: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "bb", ...args],
    };
  }
  return { file: "bb", args };
};

const queryBbOutdatedForEmail = async (): Promise<BbOutdatedEntry | null> => {
  const spec = getBbCommandSpec(["plugin", "outdated", "--json"]);
  const { stdout } = await execFileAsync(spec.file, spec.args, {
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

const spawnDetachedBbPluginUpdate = (): boolean => {
  const spec = getBbCommandSpec([
    "plugin",
    "update",
    "email",
    "--yes",
    "--no-wait",
  ]);
  const child = spawn(spec.file, spec.args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return true;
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

export interface AutoUpdaterDeps {
  currentVersion?: string;
  now?: () => number;
  fetchLatest?: (
    currentVersion: string,
    etag: string | null,
  ) => Promise<GithubLatestResult>;
  queryOutdated?: () => Promise<BbOutdatedEntry | null>;
  spawnUpdate?: () => boolean;
}

export class PluginAutoUpdater {
  readonly currentVersion: string;
  private readonly now: () => number;
  private readonly fetchLatest: (
    currentVersion: string,
    etag: string | null,
  ) => Promise<GithubLatestResult>;
  private readonly queryOutdated: () => Promise<BbOutdatedEntry | null>;
  private readonly spawnUpdate: () => boolean;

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
    this.spawnUpdate = deps.spawnUpdate ?? spawnDetachedBbPluginUpdate;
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
  }): Promise<"skipped" | "up_to_date" | "pinned" | "updating" | "error"> {
    const { enabled, busy = false, force = false, logger } = options;
    if (!enabled && !force) return "skipped";
    if (busy || this.inFlight) return "skipped";
    if (!parseSemver(this.currentVersion) || this.currentVersion === "0.0.0") {
      return "skipped";
    }

    const nowMs = this.now();
    if (!force) {
      if (nowMs - this.startedAt < CHECK_INITIAL_DELAY_MS) return "skipped";
      if (this.lastCheckAt > 0 && nowMs - this.lastCheckAt < CHECK_INTERVAL_MS) {
        return "skipped";
      }
    }

    this.inFlight = true;
    this.lastCheckAt = nowMs;
    try {
      const latest = await this.fetchLatest(this.currentVersion, this.etag);
      this.etag = latest.etag;
      const remoteTag = latest.notModified
        ? this.lastKnownRemoteTag
        : latest.tag;
      if (remoteTag) this.lastKnownRemoteTag = remoteTag;

      if (!remoteTag || !parseSemver(remoteTag)) {
        return "up_to_date";
      }
      if (compareSemver(remoteTag, this.currentVersion) <= 0) {
        return "up_to_date";
      }

      if (
        !force &&
        this.lastAttemptedTag === remoteTag &&
        nowMs - this.lastAttemptAt < SAME_VERSION_RETRY_COOLDOWN_MS
      ) {
        return "skipped";
      }

      const bbEntry = await this.queryOutdated();
      if (!bbEntry) return "skipped";

      if (bbEntry.outcome !== "update-available") {
        if (bbEntry.outcome === "pinned" && !this.loggedPinnedNotice) {
          this.loggedPinnedNotice = true;
          logger.logInfo(
            `New release ${remoteTag} detected, but install is pinned (${bbEntry.installed?.display ?? "local"}) — auto-update skipped.`,
          );
        }
        return "pinned";
      }

      this.lastAttemptedTag = remoteTag;
      this.lastAttemptAt = nowMs;
      const candidateLabel = bbEntry.candidate?.label ?? remoteTag.replace(/^v/, "");
      logger.logInfo(
        `Auto-updating BB Mail from v${this.currentVersion} to v${candidateLabel} in background…`,
      );
      logger.activity(
        "info",
        `Updating BB Mail to v${candidateLabel} (from v${this.currentVersion})…`,
      );
      this.spawnUpdate();
      return "updating";
    } catch (e) {
      logger.logWarn(`Auto-update check failed: ${String(e)}`);
      return "error";
    } finally {
      this.inFlight = false;
    }
  }
}
