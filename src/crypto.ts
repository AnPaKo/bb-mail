import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const KEYCHAIN_SERVICE = "bb-plugin-email-master-key";
const KEYCHAIN_ACCOUNT = "bb-email";
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;

type KeyStorageBackend = "dpapi" | "keychain" | "secret-tool" | "plain";

export interface TokenCrypto {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
  readonly storageBackend: KeyStorageBackend;
}

const execWithStdin = (
  cmd: string,
  args: string[],
  stdinData: string,
  timeoutMs = 10_000,
): Promise<{ stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) reject(err);
        else resolve({ stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {
      // Ignore EPIPE if child exits before reading stdin (e.g. ENOENT / locked keyring)
    });
    child.stdin?.end(stdinData, "utf8");
  });

const protectMasterKey = async (
  raw: Buffer,
  keychainAccount: string,
  onWarn?: (msg: string) => void,
): Promise<{ wrapped: string; backend: KeyStorageBackend }> => {
  const b64 = raw.toString("base64");

  if (process.platform === "win32") {
    // Pass raw key via stdin so it never appears in OS process command-line arguments
    const script = [
      "Add-Type -AssemblyName System.Security",
      "$b64 = [Console]::In.ReadToEnd().Trim()",
      "$bytes = [Convert]::FromBase64String($b64)",
      "$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[Console]::Out.Write([Convert]::ToBase64String($enc))",
    ].join("; ");
    const { stdout } = await execWithStdin(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      b64,
    );
    const trimmed = stdout.trim();
    if (!trimmed || !BASE64_RE.test(trimmed)) {
      throw new Error("Windows DPAPI returned empty or invalid base64 output");
    }
    return { wrapped: `dpapi:${trimmed}`, backend: "dpapi" };
  }

  if (process.platform === "darwin") {
    try {
      // Pass command via stdin (`security -i`) so the master key never appears in `ps` args.
      // Because `security -i` can exit 0 even when Keychain rejects the write (e.g. locked keychain),
      // immediately read back and verify exact equality before persisting the keychain marker.
      const line = `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${keychainAccount}" -w "${b64}"\n`;
      const { stderr } = await execWithStdin("security", ["-i"], line);
      if (/error|denied|not allowed|failed/i.test(stderr)) {
        throw new Error(stderr.trim());
      }
      const { stdout: verified } = await execFileAsync(
        "security",
        [
          "find-generic-password",
          "-s",
          KEYCHAIN_SERVICE,
          "-a",
          keychainAccount,
          "-w",
        ],
        { timeout: 10_000 },
      );
      if (verified.trim() !== b64) {
        throw new Error("macOS Keychain verification readback mismatch");
      }
      return { wrapped: `keychain:darwin:${keychainAccount}`, backend: "keychain" };
    } catch (e) {
      onWarn?.(
        `macOS Keychain unavailable (${String(e)}); falling back to local KV storage.`,
      );
      return { wrapped: `plain:${b64}`, backend: "plain" };
    }
  }

  if (process.platform === "linux") {
    try {
      await execWithStdin(
        "secret-tool",
        [
          "store",
          "--label=BB Email Master Key",
          "service",
          KEYCHAIN_SERVICE,
          "account",
          keychainAccount,
        ],
        b64,
      );
      return { wrapped: `secret-tool:linux:${keychainAccount}`, backend: "secret-tool" };
    } catch (e) {
      onWarn?.(
        `Linux secret-tool unavailable (${String(e)}); install libsecret-tools for OS keyring protection.`,
      );
      return { wrapped: `plain:${b64}`, backend: "plain" };
    }
  }

  onWarn?.("OS keyring unavailable on this platform; using local KV storage.");
  return { wrapped: `plain:${b64}`, backend: "plain" };
};

const unprotectMasterKey = async (
  wrapped: string,
): Promise<{ key: Buffer; backend: KeyStorageBackend }> => {
  if (wrapped.startsWith("plain:")) {
    const b64 = wrapped.slice(6).trim();
    if (!BASE64_RE.test(b64)) throw new Error("Invalid master key encoding");
    return { key: Buffer.from(b64, "base64"), backend: "plain" };
  }

  if (wrapped.startsWith("dpapi:")) {
    const b64 = wrapped.slice(6).trim();
    if (!BASE64_RE.test(b64)) {
      throw new Error("Invalid DPAPI master key encoding");
    }
    const script = [
      "Add-Type -AssemblyName System.Security",
      "$b64 = [Console]::In.ReadToEnd().Trim()",
      "$bytes = [Convert]::FromBase64String($b64)",
      "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
      "[Console]::Out.Write([Convert]::ToBase64String($dec))",
    ].join("; ");
    const { stdout } = await execWithStdin(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      b64,
    );
    return { key: Buffer.from(stdout.trim(), "base64"), backend: "dpapi" };
  }

  if (wrapped === "keychain:darwin" || wrapped.startsWith("keychain:darwin:")) {
    const acct = wrapped.startsWith("keychain:darwin:")
      ? wrapped.slice("keychain:darwin:".length)
      : KEYCHAIN_ACCOUNT;
    const { stdout } = await execFileAsync(
      "security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", acct, "-w"],
      { timeout: 10_000 },
    );
    return { key: Buffer.from(stdout.trim(), "base64"), backend: "keychain" };
  }

  if (
    wrapped === "secret-tool:linux" ||
    wrapped.startsWith("secret-tool:linux:")
  ) {
    const acct = wrapped.startsWith("secret-tool:linux:")
      ? wrapped.slice("secret-tool:linux:".length)
      : KEYCHAIN_ACCOUNT;
    const { stdout } = await execFileAsync(
      "secret-tool",
      ["lookup", "service", KEYCHAIN_SERVICE, "account", acct],
      { timeout: 10_000 },
    );
    return { key: Buffer.from(stdout.trim(), "base64"), backend: "secret-tool" };
  }

  throw new Error("Unsupported master key format");
};

export const createTokenCrypto = async (
  kv: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
  },
  onWarn?: (msg: string) => void,
): Promise<TokenCrypto> => {
  const kvKey = "master_key_v1";
  const installKey = "email_install_id_v1";
  let installId = await kv.get<string>(installKey);
  if (!installId || !/^[a-z0-9_-]{8,40}$/i.test(installId)) {
    installId = randomBytes(8).toString("hex");
    await kv.set(installKey, installId);
  }
  const keychainAccount = `${KEYCHAIN_ACCOUNT}-${installId}`;

  const existingWrapped = await kv.get<string>(kvKey);
  let masterKey: Buffer;
  let storageBackend: KeyStorageBackend;

  if (!existingWrapped) {
    masterKey = randomBytes(32);
    const res = await protectMasterKey(masterKey, keychainAccount, onWarn);
    storageBackend = res.backend;
    await kv.set(kvKey, res.wrapped);
  } else {
    const res = await unprotectMasterKey(existingWrapped);
    masterKey = res.key;
    storageBackend = res.backend;
    // Opportunistically upgrade plain fallback to OS keyring when keyring becomes available
    if (storageBackend === "plain") {
      try {
        const upgraded = await protectMasterKey(masterKey, keychainAccount);
        if (upgraded.backend !== "plain") {
          await kv.set(kvKey, upgraded.wrapped);
          storageBackend = upgraded.backend;
        }
      } catch {
        // Keep plain fallback and notify caller below
      }
    }
    if (storageBackend === "plain") {
      onWarn?.(
        "Email master key is stored without OS keyring wrapping (plain fallback). Install/unlock OS keyring for hardware-backed protection.",
      );
    }
  }
  if (masterKey.length !== 32) {
    throw new Error("Invalid master key length");
  }

  return {
    storageBackend,
    encrypt: (plaintext: string): string => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", masterKey, iv, {
        authTagLength: 16,
      });
      const enc = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
    },
    decrypt: (ciphertext: string): string => {
      const parts = ciphertext.split(":");
      if (parts.length !== 4 || parts[0] !== "v1") {
        throw new Error("Unsupported ciphertext format");
      }
      const iv = Buffer.from(parts[1]!, "base64");
      const tag = Buffer.from(parts[2]!, "base64");
      const data = Buffer.from(parts[3]!, "base64");
      if (iv.length !== 12 || tag.length !== 16) {
        throw new Error("Invalid AES-GCM IV or auth tag length");
      }
      const decipher = createDecipheriv("aes-256-gcm", masterKey, iv, {
        authTagLength: 16,
      });
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString(
        "utf8",
      );
    },
  };
};
