import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { AccountDto, DetectedMailboxDto } from "../rpc-contract.js";
import { extractEmailAddresses, IMAP_PRESETS } from "./format.js";
import { SparklesGlyph } from "./glyphs.js";
import { useAutoGrowTextarea } from "./use-autogrow-textarea.js";
import {
  buildGmailAgentSetupPrompt,
  buildSmartOnboardingPrompt,
} from "./gmail-prompt.js";

interface ManualMailboxDraft {
  email: string;
  kind: "gmail_oauth" | "imap_smtp";
  providerId: string;
  providerLabel: string;
  detectedVia: DetectedMailboxDto["detectedVia"];
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  password: string;
  useSeparateUser: boolean;
  imapUser: string;
  smtpUser: string;
  hint: string | null;
}

interface ConnectMailboxesCardProps {
  accounts: AccountDto[];
  oauthConfigured: boolean;
  connecting: boolean;
  prefillEmail?: { email: string; seq: number } | null;
  onDetectMailboxes: (emails: string[]) => Promise<DetectedMailboxDto[]>;
  onConnectGmail: () => Promise<void>;
  onSaveOAuth: (clientId: string, clientSecret: string) => Promise<boolean>;
  onConnectImap: (payload: {
    email: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    imapUser: string;
    imapPassword: string;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUser: string;
    smtpPassword: string;
  }) => Promise<boolean>;
  onRequestAiGmailSetup: (emails: string[], startFresh: boolean) => void;
  onLaunchAiAssist: (prompt: string) => void;
  onToast: (text: string, error?: boolean) => void;
}

const toDraft = (m: DetectedMailboxDto): ManualMailboxDraft => ({
  email: m.email,
  kind: m.kind,
  providerId: m.providerId,
  providerLabel: m.providerLabel,
  detectedVia: m.detectedVia,
  imapHost: m.imapHost,
  imapPort: String(m.imapPort),
  imapSecure: m.imapSecure,
  smtpHost: m.smtpHost,
  smtpPort: String(m.smtpPort),
  smtpSecure: m.smtpSecure,
  password: "",
  useSeparateUser: false,
  imapUser: "",
  smtpUser: "",
  hint: m.hint,
});

const VIA_LABELS: Record<DetectedMailboxDto["detectedVia"], string> = {
  domain: "Domain",
  mx: "DNS MX",
  srv: "DNS SRV",
  fallback: "Custom",
};

export const ConnectMailboxesCard = ({
  accounts,
  oauthConfigured,
  connecting,
  prefillEmail,
  onDetectMailboxes,
  onConnectGmail,
  onSaveOAuth,
  onConnectImap,
  onRequestAiGmailSetup,
  onLaunchAiAssist,
  onToast,
}: ConnectMailboxesCardProps) => {
  const cardRef = useRef<HTMLElement | null>(null);
  const [emailsInput, setEmailsInput] = useState("");
  const emailsTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [stage, setStage] = useState<"input" | "detect" | "connect">("input");
  useAutoGrowTextarea(emailsTextareaRef, emailsInput, stage === "input", 60);
  const [detecting, setDetecting] = useState(false);
  const [drafts, setDrafts] = useState<ManualMailboxDraft[]>([]);

  // Step 2 tabs: AI Assistant (default) vs Manual Setup (per-mailbox stepper)
  const [connectTab, setConnectTab] = useState<"ai" | "manual">("ai");
  const [manualIdx, setManualIdx] = useState(0);
  const [gmailStartFresh, setGmailStartFresh] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [savingImap, setSavingImap] = useState(false);
  const [connectedInSession, setConnectedInSession] = useState<
    Record<string, boolean>
  >({});

  // Manual Gmail OAuth credentials state
  const [showOAuthCredsForm, setShowOAuthCredsForm] = useState(false);
  const [showGmailGuide, setShowGmailGuide] = useState(false);
  const [jsonPaste, setJsonPaste] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [clientIdInput, setClientIdInput] = useState("");
  const [clientSecretInput, setClientSecretInput] = useState("");

  const parsedEmails = extractEmailAddresses(emailsInput);

  useEffect(() => {
    if (!prefillEmail?.email) return;
    setEmailsInput(prefillEmail.email);
    setStage("input");
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [prefillEmail]);
  const connectedEmailSet = new Set(
    accounts.map((a) => a.email.trim().toLowerCase()),
  );
  const isMailboxConnected = (email: string) =>
    connectedEmailSet.has(email.toLowerCase()) ||
    Boolean(connectedInSession[email.toLowerCase()]);

  const handleStartDetection = async () => {
    if (parsedEmails.length === 0 || detecting) return;
    setStage("detect");
    setDetecting(true);
    try {
      const detected = await onDetectMailboxes(parsedEmails);
      setDrafts(detected.map(toDraft));
      setManualIdx(0);
    } catch (e) {
      onToast(`Detection error: ${String(e)}`, true);
      setStage("input");
    } finally {
      setDetecting(false);
    }
  };

  const updateDraft = (
    idx: number,
    updater: (prev: ManualMailboxDraft) => ManualMailboxDraft,
  ) => {
    setDrafts((prev) => prev.map((d, i) => (i === idx ? updater(d) : d)));
  };

  const applySystemSelection = (idx: number, value: string) => {
    if (value === "gmail_oauth") {
      updateDraft(idx, (d) => ({
        ...d,
        kind: "gmail_oauth",
        providerId: "gmail_oauth",
        providerLabel: "Gmail / Google Workspace (OAuth2)",
        imapHost: "imap.gmail.com",
        imapPort: "993",
        imapSecure: true,
        smtpHost: "smtp.gmail.com",
        smtpPort: "465",
        smtpSecure: true,
        hint: "Google OAuth2 gives server-side filters (recommended for Gmail / Workspace).",
      }));
      return;
    }
    const preset = IMAP_PRESETS.find((p) => p.id === value);
    if (preset) {
      updateDraft(idx, (d) => ({
        ...d,
        kind: "imap_smtp",
        providerId: preset.id,
        providerLabel: preset.label,
        imapHost: preset.imapHost,
        imapPort: String(preset.imapPort),
        imapSecure: preset.imapSecure,
        smtpHost: preset.smtpHost,
        smtpPort: String(preset.smtpPort),
        smtpSecure: preset.smtpSecure,
        hint: preset.hint ?? null,
      }));
      return;
    }
    updateDraft(idx, (d) => ({
      ...d,
      kind: "imap_smtp",
      providerId: "custom",
      providerLabel: "Custom IMAP / SMTP Server",
      hint: "Enter your provider's IMAP and SMTP server details.",
    }));
  };

  const buildCombinedAiPrompt = (): string => {
    const pending = drafts.filter((d) => !isMailboxConnected(d.email));
    const list = pending.length > 0 ? pending : drafts;
    const allGmail = list.length > 0 && list.every((d) => d.kind === "gmail_oauth");
    if (allGmail) {
      return buildGmailAgentSetupPrompt(
        list.map((d) => d.email),
        !oauthConfigured || gmailStartFresh,
      );
    }
    return buildSmartOnboardingPrompt(
      list.map((d) => d.email),
      oauthConfigured,
      list.map((d) => ({
        email: d.email,
        kind: d.kind,
        providerLabel: d.providerLabel,
        imapHost: d.imapHost,
        imapPort: Number(d.imapPort) || 993,
        imapSecure: d.imapSecure,
        smtpHost: d.smtpHost,
        smtpPort: Number(d.smtpPort) || 465,
        smtpSecure: d.smtpSecure,
      })),
      !oauthConfigured || gmailStartFresh,
    );
  };

  const handleLaunchAiConnect = () => {
    const pending = drafts.filter((d) => !isMailboxConnected(d.email));
    const list = pending.length > 0 ? pending : drafts;
    const allGmail = list.length > 0 && list.every((d) => d.kind === "gmail_oauth");
    if (allGmail) {
      onRequestAiGmailSetup(
        list.map((d) => d.email),
        !oauthConfigured || gmailStartFresh,
      );
      return;
    }
    onLaunchAiAssist(buildCombinedAiPrompt());
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildCombinedAiPrompt());
      setPromptCopied(true);
      onToast("AI agent setup prompt copied to clipboard.");
      setTimeout(() => setPromptCopied(false), 3_000);
    } catch {
      onToast("Could not access clipboard.", true);
    }
  };

  const handleParseJsonPaste = (raw: string) => {
    setJsonPaste(raw);
    setJsonError(null);
    if (!raw.trim()) return;
    try {
      const parsed = JSON.parse(raw) as {
        installed?: { client_id?: string; client_secret?: string };
        web?: { client_id?: string; client_secret?: string };
        client_id?: string;
        client_secret?: string;
      };
      if (parsed.web && !parsed.installed) {
        setJsonError(
          'This JSON is a "Web application" client. Create a "Desktop app" OAuth Client ID instead so loopback sign-in works.',
        );
        return;
      }
      const src = parsed.installed ?? parsed;
      if (src.client_id && src.client_secret) {
        setClientIdInput(src.client_id.trim());
        setClientSecretInput(src.client_secret.trim());
      } else {
        setJsonError("Could not find client_id / client_secret in this JSON.");
      }
    } catch {
      setJsonError("Invalid JSON format.");
    }
  };

  const handleJsonFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      handleParseJsonPaste(String(reader.result ?? ""));
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleSaveOAuthCreds = async () => {
    if (jsonError) return;
    const ok = await onSaveOAuth(
      clientIdInput.trim(),
      clientSecretInput.trim(),
    );
    if (ok) {
      setJsonPaste("");
      setClientSecretInput("");
      setShowOAuthCredsForm(false);
    }
  };

  const handleConnectManualImap = async (idx: number) => {
    const d = drafts[idx];
    if (!d) return;
    setSavingImap(true);
    try {
      const ok = await onConnectImap({
        email: d.email.trim(),
        imapHost: d.imapHost.trim(),
        imapPort: Number(d.imapPort) || 993,
        imapSecure: d.imapSecure,
        imapUser: (d.useSeparateUser ? d.imapUser : d.email).trim(),
        imapPassword: d.password,
        smtpHost: d.smtpHost.trim(),
        smtpPort: Number(d.smtpPort) || 465,
        smtpSecure: d.smtpSecure,
        smtpUser: (d.useSeparateUser ? d.smtpUser || d.imapUser : d.email).trim(),
        smtpPassword: d.password,
      });
      if (ok) {
        setConnectedInSession((prev) => ({
          ...prev,
          [d.email.toLowerCase()]: true,
        }));
        updateDraft(idx, (prev) => ({ ...prev, password: "" }));
        // Advance automatically to the next unconnected mailbox if any
        const nextIdx = drafts.findIndex(
          (item, i) => i > idx && !isMailboxConnected(item.email),
        );
        if (nextIdx >= 0) {
          setManualIdx(nextIdx);
        }
      }
    } finally {
      setSavingImap(false);
    }
  };

  const currentManual = drafts[Math.min(manualIdx, Math.max(0, drafts.length - 1))];
  const gmailCount = drafts.filter((d) => d.kind === "gmail_oauth").length;
  const imapCount = drafts.filter((d) => d.kind === "imap_smtp").length;

  return (
    <section
      ref={cardRef}
      className="order-2 rounded-lg border border-border bg-card p-3.5 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Add Mailboxes</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Enter one or more email addresses — we detect each provider (Gmail,
            Google Workspace, Proton Bridge, iCloud, Fastmail, or custom IMAP)
            and guide you step by step.
          </p>
        </div>
        {oauthConfigured && (
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            ✓ Google OAuth ready
          </span>
        )}
      </div>

      {/* STAGE 0: Simple email input field ONLY */}
      {stage === "input" && (
        <div className="mt-4 space-y-3">
          <textarea
            ref={emailsTextareaRef}
            value={emailsInput}
            onChange={(e) => setEmailsInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && parsedEmails.length > 0) {
                e.preventDefault();
                void handleStartDetection();
              }
            }}
            rows={2}
            placeholder="me@gmail.com, work@company.com personal@icloud.com"
            aria-label="Email addresses to add"
            className="w-full resize-none overflow-hidden rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:text-sm"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {parsedEmails.length > 0 ? (
                <>
                  <span className="font-medium text-foreground">
                    {parsedEmails.length}{" "}
                    {parsedEmails.length === 1 ? "address" : "addresses"}:
                  </span>
                  {parsedEmails.slice(0, 5).map((em) => (
                    <span
                      key={em}
                      className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-foreground"
                    >
                      {em}
                    </span>
                  ))}
                  {parsedEmails.length > 5 && (
                    <span className="text-[11px]">
                      +{parsedEmails.length - 5} more
                    </span>
                  )}
                </>
              ) : (
                <span>
                  Separate multiple addresses with spaces, commas, or new lines.
                </span>
              )}
            </div>
            <Button
              size="sm"
              disabled={parsedEmails.length === 0}
              onClick={() => void handleStartDetection()}
              className="h-8 gap-1.5 px-3.5 text-xs"
            >
              Continue
              <Icon name="ChevronRight" className="size-3.5" />
            </Button>
          </div>
        </div>
      )}

      {/* SLIDER ACTIVE: Step 1 (Detect Systems) -> Step 2 (AI Assistant | Manual Setup) */}
      {stage !== "input" && (
        <div className="mt-4 space-y-4">
          {/* Slider step indicator */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setStage("detect")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition-colors",
                stage === "detect"
                  ? "bg-primary text-primary-foreground"
                  : "bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300",
              )}
            >
              <span>{stage === "connect" ? "✓" : "1"}</span>
              <span>Detect Systems ({drafts.length || parsedEmails.length})</span>
            </button>
            <div className="h-px w-6 bg-border" />
            <button
              type="button"
              disabled={detecting || drafts.length === 0}
              onClick={() => setStage("connect")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition-colors",
                stage === "connect"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <span>2</span>
              <span>Connect</span>
            </button>
            <button
              type="button"
              onClick={() => setStage("input")}
              className="ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              Edit list
            </button>
          </div>

          {/* STEP 1: System detection */}
          {stage === "detect" && (
            <div className="space-y-3">
              {detecting ? (
                <div className="flex items-center gap-2.5 rounded-md border border-border bg-muted/30 px-4 py-6 text-xs text-muted-foreground">
                  <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                  <span>
                    Detecting mail providers via DNS MX / SRV and local mail
                    bridges…
                  </span>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-border rounded-md border border-border">
                    {drafts.map((d, idx) => {
                      const already = isMailboxConnected(d.email);
                      const selectVal =
                        d.kind === "gmail_oauth"
                          ? "gmail_oauth"
                          : IMAP_PRESETS.some((p) => p.id === d.providerId)
                            ? d.providerId
                            : "custom";
                      return (
                        <div
                          key={d.email}
                          className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground">
                                {d.email}
                              </span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {VIA_LABELS[d.detectedVia]}
                              </span>
                              {already && (
                                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                  ✓ Connected
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {d.kind === "gmail_oauth"
                                ? d.providerLabel
                                : `${d.providerLabel} · IMAP ${d.imapHost}:${d.imapPort} · SMTP ${d.smtpHost}:${d.smtpPort}`}
                            </div>
                          </div>

                          <select
                            aria-label={`Mail system for ${d.email}`}
                            value={selectVal}
                            onChange={(e) =>
                              applySystemSelection(idx, e.target.value)
                            }
                            className="h-10 w-full max-w-full rounded-md border border-border bg-background px-2.5 text-base text-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:h-8 sm:w-auto sm:px-2 sm:text-xs"
                          >
                            <option value="gmail_oauth">
                              Gmail / Workspace (OAuth2)
                            </option>
                            {IMAP_PRESETS.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label} (IMAP)
                              </option>
                            ))}
                            <option value="custom">Custom IMAP / SMTP</option>
                          </select>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setStage("input")}
                      className="h-8 text-xs text-muted-foreground"
                    >
                      ← Back
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setConnectTab("ai");
                        setManualIdx(0);
                        setStage("connect");
                      }}
                      className="h-8 gap-1.5 px-4 text-xs"
                    >
                      Next: Connect
                      <Icon name="ChevronRight" className="size-3.5" />
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* STEP 2: Connect — Tab 1: AI Assistant (default) | Tab 2: Manual Setup */}
          {stage === "connect" && (
            <div className="space-y-4">
              <div
                role="tablist"
                aria-label="Mailbox connection method"
                className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectTab === "ai"}
                  onClick={() => setConnectTab("ai")}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-medium transition-colors",
                    connectTab === "ai"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <SparklesGlyph className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                  AI Assistant
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectTab === "manual"}
                  onClick={() => setConnectTab("manual")}
                  className={cn(
                    "rounded px-3 py-1.5 font-medium transition-colors",
                    connectTab === "manual"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Manual Setup ({drafts.length})
                </button>
              </div>

              {/* TAB 1: AI ASSISTANT */}
              {connectTab === "ai" && (
                <div className="space-y-3 rounded-lg border border-sky-400/30 bg-sky-500/10 p-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-sky-700 dark:text-sky-300">
                      <SparklesGlyph className="size-4" />
                      Connect {drafts.length}{" "}
                      {drafts.length === 1 ? "Mailbox" : "Mailboxes"} with AI
                      Agent
                    </div>
                    <p className="text-xs leading-relaxed text-sky-900/85 dark:text-sky-100/85">
                      Ready to connect{" "}
                      {[
                        gmailCount > 0 ? `${gmailCount} Gmail OAuth` : "",
                        imapCount > 0 ? `${imapCount} IMAP/SMTP` : "",
                      ]
                        .filter(Boolean)
                        .join(" + ")}
                      . Starts in strict safe mode, uses the detected settings
                      from Step 1, asks your permission before accessing OS
                      Keychain (never asks for passwords in chat), and verifies
                      sync.
                    </p>
                  </div>

                  {gmailCount > 0 && oauthConfigured && (
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-sky-900/90 dark:text-sky-100/90">
                      <input
                        type="checkbox"
                        checked={gmailStartFresh}
                        onChange={(e) => setGmailStartFresh(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-sky-400/50 accent-sky-500"
                      />
                      <span>
                        Start Gmail OAuth from scratch (create a brand-new
                        Google Cloud project instead of reusing the existing one)
                      </span>
                    </label>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      onClick={handleLaunchAiConnect}
                      className="h-8 gap-1.5 px-3.5 text-xs"
                    >
                      <SparklesGlyph className="size-3.5" />
                      Launch AI Agent
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyPrompt()}
                      className="h-8 text-xs"
                    >
                      {promptCopied ? "Prompt Copied ✓" : "Copy Prompt"}
                    </Button>
                  </div>
                </div>
              )}

              {/* TAB 2: MANUAL STEP-BY-STEP PER-MAILBOX SLIDER */}
              {connectTab === "manual" && currentManual && (
                <div className="space-y-4 rounded-lg border border-border bg-muted/20 p-4">
                  {/* Per-mailbox stepper pills */}
                  {drafts.length > 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {drafts.map((d, i) => {
                          const done = isMailboxConnected(d.email);
                          const active = i === manualIdx;
                          return (
                            <button
                              key={d.email}
                              type="button"
                              onClick={() => setManualIdx(i)}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                                active
                                  ? "border-primary bg-primary text-primary-foreground font-medium"
                                  : done
                                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <span>{done ? "✓" : i + 1}</span>
                              <span className="max-w-[160px] truncate">
                                {d.email}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={manualIdx <= 0}
                          onClick={() => setManualIdx((i) => Math.max(0, i - 1))}
                          className="h-7 px-2 text-xs"
                        >
                          ← Prev
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={manualIdx >= drafts.length - 1}
                          onClick={() =>
                            setManualIdx((i) =>
                              Math.min(drafts.length - 1, i + 1),
                            )
                          }
                          className="h-7 px-2 text-xs"
                        >
                          Next →
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <span>{currentManual.email}</span>
                        {isMailboxConnected(currentManual.email) && (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            ✓ Connected
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {currentManual.providerLabel}
                      </p>
                    </div>
                    <select
                      aria-label="Switch protocol for this mailbox"
                      value={
                        currentManual.kind === "gmail_oauth"
                          ? "gmail_oauth"
                          : IMAP_PRESETS.some(
                                (p) => p.id === currentManual.providerId,
                              )
                            ? currentManual.providerId
                            : "custom"
                      }
                      onChange={(e) =>
                        applySystemSelection(manualIdx, e.target.value)
                      }
                      className="h-10 max-w-full rounded-md border border-border bg-background px-2 text-base text-foreground sm:h-8 sm:text-xs"
                    >
                      <option value="gmail_oauth">
                        Gmail / Workspace (OAuth2)
                      </option>
                      {IMAP_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} (IMAP)
                        </option>
                      ))}
                      <option value="custom">Custom IMAP / SMTP</option>
                    </select>
                  </div>

                  {/* Manual form for Gmail OAuth2 */}
                  {currentManual.kind === "gmail_oauth" ? (
                    <div className="space-y-3">
                      {oauthConfigured && !showOAuthCredsForm ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            onClick={() => void onConnectGmail()}
                            className="h-9 gap-1.5 px-4 text-xs"
                          >
                            <Icon name="Plus" className="size-3.5" />
                            {connecting
                              ? "Open Google Sign-In Again"
                              : `Connect ${currentManual.email} via Google`}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setShowOAuthCredsForm(true)}
                            className="h-9 text-xs text-muted-foreground"
                          >
                            Update OAuth credentials
                          </Button>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-muted-foreground">
                              Step 1: Save Google Cloud Desktop OAuth{" "}
                              <code>client_secret_*.json</code> (once for all
                              Gmail accounts):
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setShowGmailGuide((v) => !v)}
                              className="h-7 gap-1 text-xs text-muted-foreground"
                            >
                              {showGmailGuide ? "Hide Guide" : "Manual Guide"}
                            </Button>
                          </div>

                          {showGmailGuide && (
                            <ol className="list-decimal space-y-1.5 rounded-md border border-border bg-background p-3 pl-7 text-xs text-muted-foreground">
                              <li>
                                Create a Google Cloud project &amp; enable{" "}
                                <a
                                  href="https://console.cloud.google.com/apis/library/gmail.googleapis.com"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-primary underline"
                                >
                                  Gmail API ↗
                                </a>
                              </li>
                              <li>
                                Open{" "}
                                <a
                                  href="https://console.cloud.google.com/auth/audience"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-primary underline"
                                >
                                  Google Auth Platform → Audience ↗
                                </a>{" "}
                                → External → complete Branding links (e.g.
                                home page + privacy URL + authorized domain),
                                then click <strong>Publish app</strong> (In
                                production, no verification needed up to 100
                                users — prevents 7-day token expiry).
                              </li>
                              <li>
                                Add scopes <code>https://mail.google.com/</code>{" "}
                                &amp;{" "}
                                <code>
                                  https://www.googleapis.com/auth/gmail.settings.basic
                                </code>
                                .
                              </li>
                              <li>
                                Create a <strong>Desktop app</strong> OAuth
                                Client ID and paste/upload the JSON below.
                              </li>
                            </ol>
                          )}

                          <form
                            className="space-y-2.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleSaveOAuthCreds();
                            }}
                          >
                            <div className="flex justify-end">
                              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted">
                                <Icon name="Paperclip" className="size-3.5" />
                                Upload JSON file
                                <input
                                  type="file"
                                  accept=".json,application/json"
                                  className="hidden"
                                  onChange={handleJsonFileUpload}
                                />
                              </label>
                            </div>
                            <textarea
                              value={jsonPaste}
                              onChange={(e) =>
                                handleParseJsonPaste(e.target.value)
                              }
                              placeholder="Paste client_secret_*.json here (auto-fills Client ID & Secret)…"
                              rows={3}
                              className="w-full rounded-md border border-border bg-background p-2 font-mono text-base focus:outline-none focus:ring-1 focus:ring-ring sm:text-xs"
                            />
                            {jsonError && (
                              <div className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                                {jsonError}
                              </div>
                            )}
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <Input
                                value={clientIdInput}
                                onChange={(e) =>
                                  setClientIdInput(e.target.value)
                                }
                                placeholder="Client ID"
                                className="h-10 text-base sm:h-8 sm:text-xs"
                              />
                              <Input
                                type="password"
                                value={clientSecretInput}
                                onChange={(e) =>
                                  setClientSecretInput(e.target.value)
                                }
                                placeholder="Client Secret"
                                className="h-10 text-base sm:h-8 sm:text-xs"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                type="submit"
                                size="sm"
                                disabled={
                                  Boolean(jsonError) ||
                                  clientIdInput.trim().length < 10 ||
                                  clientSecretInput.trim().length < 6
                                }
                              >
                                Save OAuth Credentials
                              </Button>
                              {oauthConfigured && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setShowOAuthCredsForm(false)}
                                >
                                  Cancel
                                </Button>
                              )}
                            </div>
                          </form>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Manual form for IMAP + SMTP */
                    <form
                      className="space-y-3.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleConnectManualImap(manualIdx);
                      }}
                    >
                      {currentManual.hint && (
                        <p className="rounded-md border border-border/70 bg-background px-3 py-2 text-xs text-muted-foreground">
                          {currentManual.hint}
                        </p>
                      )}

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="block text-xs font-medium">
                            Email Address
                          </label>
                          <Input
                            value={currentManual.email}
                            onChange={(e) =>
                              updateDraft(manualIdx, (prev) => ({
                                ...prev,
                                email: e.target.value,
                              }))
                            }
                            className="h-10 text-base sm:h-9 sm:text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-xs font-medium">
                            Password or App Password
                          </label>
                          <Input
                            type="password"
                            value={currentManual.password}
                            onChange={(e) =>
                              updateDraft(manualIdx, (prev) => ({
                                ...prev,
                                password: e.target.value,
                              }))
                            }
                            placeholder="••••••••••••"
                            className="h-10 text-base sm:h-9 sm:text-xs"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="block text-xs font-medium">
                            IMAP Server (Incoming)
                          </label>
                          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                            <Input
                              value={currentManual.imapHost}
                              onChange={(e) =>
                                updateDraft(manualIdx, (prev) => ({
                                  ...prev,
                                  imapHost: e.target.value,
                                  providerId: "custom",
                                }))
                              }
                              className="h-10 min-w-[160px] flex-1 text-base sm:h-9 sm:min-w-0 sm:text-xs"
                            />
                            <Input
                              value={currentManual.imapPort}
                              onChange={(e) =>
                                updateDraft(manualIdx, (prev) => ({
                                  ...prev,
                                  imapPort: e.target.value,
                                }))
                              }
                              aria-label="IMAP port"
                              className="h-10 w-24 text-base tabular-nums sm:h-9 sm:w-20 sm:text-xs"
                            />
                            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                              <input
                                type="checkbox"
                                checked={currentManual.imapSecure}
                                onChange={(e) =>
                                  updateDraft(manualIdx, (prev) => ({
                                    ...prev,
                                    imapSecure: e.target.checked,
                                  }))
                                }
                              />
                              SSL
                            </label>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="block text-xs font-medium">
                            SMTP Server (Outgoing)
                          </label>
                          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                            <Input
                              value={currentManual.smtpHost}
                              onChange={(e) =>
                                updateDraft(manualIdx, (prev) => ({
                                  ...prev,
                                  smtpHost: e.target.value,
                                  providerId: "custom",
                                }))
                              }
                              className="h-10 min-w-[160px] flex-1 text-base sm:h-9 sm:min-w-0 sm:text-xs"
                            />
                            <Input
                              value={currentManual.smtpPort}
                              onChange={(e) =>
                                updateDraft(manualIdx, (prev) => ({
                                  ...prev,
                                  smtpPort: e.target.value,
                                }))
                              }
                              aria-label="SMTP port"
                              className="h-10 w-24 text-base tabular-nums sm:h-9 sm:w-20 sm:text-xs"
                            />
                            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                              <input
                                type="checkbox"
                                checked={currentManual.smtpSecure}
                                onChange={(e) =>
                                  updateDraft(manualIdx, (prev) => ({
                                    ...prev,
                                    smtpSecure: e.target.checked,
                                  }))
                                }
                              />
                              SSL
                            </label>
                          </div>
                        </div>
                      </div>

                      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={currentManual.useSeparateUser}
                          onChange={(e) =>
                            updateDraft(manualIdx, (prev) => ({
                              ...prev,
                              useSeparateUser: e.target.checked,
                            }))
                          }
                        />
                        <span>Use different IMAP / SMTP login username</span>
                      </label>

                      {currentManual.useSeparateUser && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Input
                            value={currentManual.imapUser}
                            onChange={(e) =>
                              updateDraft(manualIdx, (prev) => ({
                                ...prev,
                                imapUser: e.target.value,
                              }))
                            }
                            placeholder="IMAP username"
                            className="h-10 text-base sm:h-9 sm:text-xs"
                          />
                          <Input
                            value={currentManual.smtpUser}
                            onChange={(e) =>
                              updateDraft(manualIdx, (prev) => ({
                                ...prev,
                                smtpUser: e.target.value,
                              }))
                            }
                            placeholder="SMTP username"
                            className="h-10 text-base sm:h-9 sm:text-xs"
                          />
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <Button
                          type="submit"
                          size="sm"
                          className="h-9 px-4"
                          disabled={
                            savingImap ||
                            !currentManual.email.trim() ||
                            !currentManual.password ||
                            !currentManual.imapHost.trim()
                          }
                        >
                          {savingImap
                            ? "Testing connection…"
                            : "Test & Connect"}
                        </Button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setStage("detect")}
                  className="h-8 text-xs text-muted-foreground"
                >
                  ← Back to Detection
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
