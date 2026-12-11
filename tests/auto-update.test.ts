import { describe, expect, it, vi } from "vitest";
import {
  compareSemver,
  parseSemver,
  PluginAutoUpdater,
  readInstalledPluginVersion,
  type AutoUpdateKv,
  type AutoUpdateLogger,
} from "../src/auto-update.js";

const createMemoryKv = (): AutoUpdateKv => {
  const store = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return store.get(key) as T | undefined;
    },
    async set(key: string, value: unknown) {
      store.set(key, value);
    },
  };
};

const createSpyLogger = (): AutoUpdateLogger & {
  infos: string[];
  warns: string[];
  activities: Array<{ level: string; msg: string }>;
} => {
  const infos: string[] = [];
  const warns: string[] = [];
  const activities: Array<{ level: string; msg: string }> = [];
  return {
    infos,
    warns,
    activities,
    logInfo: (msg) => infos.push(msg),
    logWarn: (msg) => warns.push(msg),
    activity: (level, msg) => activities.push({ level, msg }),
  };
};

describe("auto-update", () => {
  it("parses and compares stable semver strings cleanly", () => {
    expect(parseSemver("v1.0.4")).toEqual([1, 0, 4]);
    expect(parseSemver("1.2.10")).toEqual([1, 2, 10]);
    expect(parseSemver("v1.0.4-beta.1")).toBeNull();
    expect(parseSemver("invalid")).toBeNull();

    expect(compareSemver("v1.0.4", "1.0.3")).toBeGreaterThan(0);
    expect(compareSemver("1.1.0", "1.0.99")).toBeGreaterThan(0);
    expect(compareSemver("1.0.4", "v1.0.4")).toBe(0);
    expect(compareSemver("1.0.2", "1.0.4")).toBeLessThan(0);
  });

  it("reads the installed plugin version from package.json", () => {
    const v = readInstalledPluginVersion();
    expect(parseSemver(v)).not.toBeNull();
    expect(v).not.toBe("0.0.0");
  });

  it("logs 'Auto-updated BB Mail' in Activity Log on boot after an upgrade", async () => {
    const kv = createMemoryKv();
    const logger = createSpyLogger();

    const v103 = new PluginAutoUpdater({ currentVersion: "1.0.3" });
    expect(await v103.recordBootAndLogIfUpdated(kv, logger)).toBe(false);
    expect(logger.activities).toHaveLength(0);

    const v104 = new PluginAutoUpdater({ currentVersion: "1.0.4" });
    expect(await v104.recordBootAndLogIfUpdated(kv, logger)).toBe(true);
    expect(logger.activities).toHaveLength(1);
    expect(logger.activities[0]?.msg).toContain("v1.0.4");
    expect(logger.activities[0]?.msg).toContain("v1.0.3");
  });

  it("silently spawns bb plugin update when enabled and BB reports update-available", async () => {
    let clock = 1_000_000;
    const spawnUpdate = vi.fn(() => true);
    const logger = createSpyLogger();

    const updater = new PluginAutoUpdater({
      currentVersion: "1.0.4",
      now: () => clock,
      fetchLatest: async () => ({ tag: "v1.0.5", etag: '"abc"', notModified: false }),
      queryOutdated: async () => ({
        id: "email",
        outcome: "update-available",
        candidate: { label: "1.0.5" },
      }),
      spawnUpdate,
    });

    // Too early (within 2-minute startup grace window)
    expect(await updater.maybeCheckAndUpdate({ enabled: true, logger })).toBe("skipped");
    expect(spawnUpdate).not.toHaveBeenCalled();

    // Advance past startup delay, disabled -> skipped
    clock += 3 * 60_000;
    expect(await updater.maybeCheckAndUpdate({ enabled: false, logger })).toBe("skipped");
    expect(spawnUpdate).not.toHaveBeenCalled();

    // Enabled -> detects update and spawns detached update silently
    expect(await updater.maybeCheckAndUpdate({ enabled: true, logger })).toBe("updating");
    expect(spawnUpdate).toHaveBeenCalledTimes(1);
    expect(logger.activities.some((a) => a.msg.includes("1.0.5"))).toBe(true);
  });

  it("never updates pinned/local dev installs", async () => {
    let clock = 1_000_000;
    const spawnUpdate = vi.fn(() => true);
    const logger = createSpyLogger();

    const updater = new PluginAutoUpdater({
      currentVersion: "1.0.4",
      now: () => clock,
      fetchLatest: async () => ({ tag: "v1.0.9", etag: null, notModified: false }),
      queryOutdated: async () => ({
        id: "email",
        outcome: "pinned",
        installed: { display: "path:C:\\dev\\bb-plugin-email" },
      }),
      spawnUpdate,
    });

    clock += 5 * 60_000;
    expect(await updater.maybeCheckAndUpdate({ enabled: true, logger })).toBe("pinned");
    expect(spawnUpdate).not.toHaveBeenCalled();
  });
});
