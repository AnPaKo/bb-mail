import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createTokenCrypto } from "../src/crypto.js";
import { initPragmas, MIGRATIONS } from "../src/db.js";
import {
  escapeXml,
  evaluateMacNcPrefs,
  mapLinuxNotificationAction,
  mapMacAlerterOutputToAction,
  parseMacNcPrefsXml,
  ToastTokenStore,
} from "../src/notifications.js";

const createMemoryKv = () => {
  const store = new Map<string, unknown>();
  return {
    async get<T>(key: string): Promise<T | undefined> {
      return store.get(key) as T | undefined;
    },
    async set(key: string, value: unknown): Promise<void> {
      store.set(key, value);
    },
  };
};

describe("crypto & ToastTokenStore", () => {
  it("encrypts/decrypts roundtrip and rejects tampered ciphertext or truncated auth tags", async () => {
    const kv = createMemoryKv();
    const rawKey = randomBytes(32).toString("base64");
    await kv.set("master_key_v1", `plain:${rawKey}`);

    const crypto = await createTokenCrypto(kv);
    expect(["dpapi", "keychain", "secret-tool", "plain"]).toContain(
      crypto.storageBackend,
    );

    const secret = "refresh-token-top-secret-12345";
    const enc = crypto.encrypt(secret);
    expect(enc).not.toContain(secret);
    expect(crypto.decrypt(enc)).toBe(secret);

    // Re-initializing from the same KV (after opportunistic keyring upgrade) decrypts identically
    const crypto2 = await createTokenCrypto(kv);
    expect(crypto2.decrypt(enc)).toBe(secret);

    // Tampered tag must throw
    const [ver, iv, tag, data] = enc.split(":");
    expect(ver).toBe("v1");
    const badTag = Buffer.from(tag!, "base64");
    badTag[0] = (badTag[0]! ^ 0xff) & 0xff;
    expect(() =>
      crypto.decrypt(`${ver}:${iv}:${badTag.toString("base64")}:${data}`),
    ).toThrow();

    // Truncated auth tag must throw
    expect(() =>
      crypto.decrypt(`${ver}:${iv}:${Buffer.alloc(4).toString("base64")}:${data}`),
    ).toThrow(/Invalid AES-GCM IV or auth tag length/);
  }, 20_000);

  it("strips invalid XML control chars and escapes entities in toast XML", () => {
    const raw = "Hi &amp; <script>\u0000\u0007</script>";
    const escaped = escapeXml(raw);
    expect(escaped).not.toContain("\u0000");
    expect(escaped).not.toContain("\u0007");
    expect(escaped).toContain("&amp;");
    expect(escaped).toContain("&lt;script&gt;");
  });

  it("maps macOS alerter and Linux notification action outputs cleanly", () => {
    expect(mapMacAlerterOutputToAction("@CONTENTCLICKED\n")).toBe("view");
    expect(mapMacAlerterOutputToAction("Open")).toBe("view");
    expect(mapMacAlerterOutputToAction("Delete\n")).toBe("trash");
    expect(mapMacAlerterOutputToAction("Ignore")).toBe("unimportant");
    expect(mapMacAlerterOutputToAction("Spam")).toBe("spam");
    expect(mapMacAlerterOutputToAction("@CLOSED")).toBeNull();
    expect(mapMacAlerterOutputToAction("@TIMEOUT")).toBeNull();
    expect(
      mapMacAlerterOutputToAction(
        JSON.stringify({ activationType: "contentsClicked" }),
      ),
    ).toBe("view");
    expect(
      mapMacAlerterOutputToAction(
        JSON.stringify({ activationType: "actionClicked", activationValue: "Spam" }),
      ),
    ).toBe("spam");

    expect(mapLinuxNotificationAction("default\n")).toBe("view");
    expect(mapLinuxNotificationAction("view")).toBe("view");
    expect(mapLinuxNotificationAction("trash")).toBe("trash");
    expect(mapLinuxNotificationAction("unimportant")).toBe("unimportant");
    expect(mapLinuxNotificationAction("spam")).toBe("spam");
    expect(mapLinuxNotificationAction("")).toBeNull();
    expect(mapLinuxNotificationAction("dismissed")).toBeNull();

    // macOS ncprefs.plist permission detection (real Sonoma/Sequoia values — never false-positive on 0x00802016!)
    expect(
      evaluateMacNcPrefs([
        { "bundle-id": "com.apple.mail", flags: 0x1080200e },
        { "bundle-id": "com.apple.Terminal", auth: 1, flags: 0x00802016 },
      ]).issue,
    ).toContain("Terminal");
    expect(
      evaluateMacNcPrefs([
        { "bundle-id": "com.apple.mail", flags: 0x1080200e },
        { "bundle-id": "com.apple.Terminal", flags: 0x00802016 },
      ]).issue,
    ).toBeNull();
    expect(
      evaluateMacNcPrefs([
        { "bundle-id": "com.apple.mail", flags: 0x1080200e },
        { "bundle-id": "com.apple.Terminal", flags: 0x10802000 },
      ]).issue,
    ).toContain("None");

    // XML plist parsing handles binary <data> blobs & nested <dict> cleanly
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>apps</key>
  <array>
    <dict>
      <key>app-info</key><data>AAAA</data>
      <key>nested</key><dict><key>bundle-id</key><string>ignore.me</string><key>flags</key><integer>0</integer></dict>
      <key>bundle-id</key><string>com.apple.mail</string>
      <key>flags</key><integer>276832270</integer>
    </dict>
    <dict>
      <key>auth</key><integer>1</integer>
      <key>bundle-id</key><string>com.apple.Terminal</string>
      <key>flags</key><integer>8396822</integer>
    </dict>
  </array>
</dict></plist>`;
    const parsedApps = parseMacNcPrefsXml(sampleXml);
    expect(parsedApps).toHaveLength(2);
    expect(parsedApps[1]?.["bundle-id"]).toBe("com.apple.Terminal");
    expect(parsedApps[1]?.flags).toBe(0x00802016);
    expect(evaluateMacNcPrefs(parsedApps).issue).toContain("Terminal");
  });

  it("signs, verifies, and persists single-use nonces in SQLite against replay", async () => {
    const db = new Database(":memory:");
    initPragmas(db);
    for (const sql of MIGRATIONS) db.exec(sql);

    const kv = createMemoryKv();
    await kv.set("master_key_v1", `plain:${randomBytes(32).toString("base64")}`);
    const crypto = await createTokenCrypto(kv);

    const store1 = await ToastTokenStore.create(kv, crypto, db);
    const trashToken = store1.sign("trash", "acc1:m42");
    const firstVerify = store1.verify(trashToken);
    expect(firstVerify?.action).toBe("trash");
    expect(firstVerify?.messageId).toBe("acc1:m42");

    // Replay on same instance is rejected
    expect(store1.verify(trashToken)).toBeNull();

    // Replay after simulated restart (new ToastTokenStore reading same KV + SQLite) is ALSO rejected!
    const store2 = await ToastTokenStore.create(kv, crypto, db);
    expect(store2.verify(trashToken)).toBeNull();

    // Expired token is rejected
    const expired = store2.sign("view", "acc1:m42", -1000);
    expect(store2.verify(expired)).toBeNull();

    // View tokens remain valid across restart when not expired
    const viewToken = store2.sign("view", "acc1:m42");
    expect(store2.verify(viewToken)?.messageId).toBe("acc1:m42");
    db.close();
  }, 20_000);
});
