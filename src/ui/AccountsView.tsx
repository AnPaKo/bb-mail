import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { AI_LANGUAGE_OPTIONS } from "../ai-languages.js";
import type { AccountDto, DetectedMailboxDto } from "../rpc-contract.js";
import { ConnectMailboxesCard } from "./ConnectMailboxesCard.js";
import { formatShortDate } from "./format.js";
import { SparklesGlyph } from "./glyphs.js";
import { useAutoGrowTextarea } from "./use-autogrow-textarea.js";
import {
  buildAccountTroubleshootPrompt,
  buildNotificationsAssistPrompt,
} from "./gmail-prompt.js";

interface AccountsViewProps {
  accounts: AccountDto[];
  oauthConfigured: boolean;
  keyStorageBackend: "dpapi" | "keychain" | "secret-tool" | "plain";
  osNotifications: boolean;
  osNotificationSupported: boolean;
  osNotificationLabel: string;
  osNotificationHelperInstalled: boolean;
  osNotificationButtonsReady: boolean;
  osNotificationCanAutoInstall: boolean;
  osNotificationInstallHint: string | null;
  osNotificationPermissionIssue: string | null;
  osNotificationPermissionFixSteps: string | null;
  osNotificationCanOpenSettings: boolean;
  installingNotifyHelper: boolean;
  checkingNotifyStatus: boolean;
  aiLanguage: string;
  autoUpdate: boolean;
  pluginVersion: string;
  checkingUpdate: boolean;
  connecting: boolean;
  pendingAuthUrl: string | null;
  onDetectMailboxes: (emails: string[]) => Promise<DetectedMailboxDto[]>;
  onConnectGmail: () => Promise<void>;
  onCancelOAuth: () => Promise<void>;
  onOpenExternalUrl: (url: string) => void;
  onDisconnect: (acc: AccountDto) => void;
  onToggleAccountNotify: (acc: AccountDto) => Promise<void>;
  onChangeSyncInterval: (acc: AccountDto, minutes: number) => Promise<void>;
  onSaveSignature: (accId: string, signature: string) => Promise<boolean>;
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
  onToggleOsNotifications: () => Promise<void>;
  onInstallNotificationHelper: () => Promise<void>;
  onOpenOsNotificationSettings: () => Promise<void>;
  onChangeAiLanguage: (language: string) => Promise<void>;
  onToggleAutoUpdate: (enabled: boolean) => Promise<void>;
  onCheckUpdateNow: () => Promise<void>;
  onTestToast: () => Promise<void>;
  onRequestAiGmailSetup: (emails: string[], startFresh: boolean) => void;
  onLaunchAiAssist: (prompt: string) => void;
  onToast: (text: string, error?: boolean) => void;
}

export const AccountsView = ({
  accounts,
  oauthConfigured,
  keyStorageBackend,
  osNotifications,
  osNotificationSupported,
  osNotificationLabel,
  osNotificationHelperInstalled,
  osNotificationButtonsReady,
  osNotificationCanAutoInstall,
  osNotificationInstallHint,
  osNotificationPermissionIssue,
  osNotificationPermissionFixSteps,
  osNotificationCanOpenSettings,
  installingNotifyHelper,
  checkingNotifyStatus,
  aiLanguage,
  autoUpdate,
  pluginVersion,
  checkingUpdate,
  connecting,
  pendingAuthUrl,
  onDetectMailboxes,
  onConnectGmail,
  onCancelOAuth,
  onOpenExternalUrl,
  onDisconnect,
  onToggleAccountNotify,
  onChangeSyncInterval,
  onSaveSignature,
  onSaveOAuth,
  onConnectImap,
  onToggleOsNotifications,
  onInstallNotificationHelper,
  onOpenOsNotificationSettings,
  onChangeAiLanguage,
  onToggleAutoUpdate,
  onCheckUpdateNow,
  onTestToast,
  onRequestAiGmailSetup,
  onLaunchAiAssist,
  onToast,
}: AccountsViewProps) => {
  const [editingSigId, setEditingSigId] = useState<string | null>(null);
  const [sigDraft, setSigDraft] = useState("");
  const sigTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  useAutoGrowTextarea(sigTextareaRef, sigDraft, editingSigId !== null, 72);
  const [prefillEmail, setPrefillEmail] = useState<{
    email: string;
    seq: number;
  } | null>(null);

  const storageLabel =
    keyStorageBackend === "dpapi"
      ? "Windows DPAPI"
      : keyStorageBackend === "keychain"
        ? "macOS Keychain"
        : keyStorageBackend === "secret-tool"
          ? "Linux Secret Service"
          : "local fallback key";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 pb-16 sm:gap-6 sm:pb-6">
        {keyStorageBackend === "plain" && (
          <div className="order-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
            <strong>Notice:</strong> OS credential storage is unavailable on
            this machine — mailbox encryption keys are stored in local plugin
            storage. On Linux, install <code>libsecret-tools</code> and unlock
            your login keyring for hardware-backed protection.
          </div>
        )}

        {/* 1. Connected Mailboxes (always on top) */}
        <section className="order-1 rounded-lg border border-border bg-card p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Connected Mailboxes</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Tokens and passwords are encrypted locally ({storageLabel}).
              </p>
            </div>
            {oauthConfigured && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => void onConnectGmail()}
                  className="gap-1.5"
                >
                  <Icon name="Plus" className="size-4" />
                  {connecting ? "Open Google Sign-In Again" : "Connect Gmail"}
                </Button>
              </div>
            )}
          </div>

          {pendingAuthUrl && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
              <span>
                Waiting for Google sign-in… If your browser did not open:
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenExternalUrl(pendingAuthUrl)}
                  className="font-medium text-primary underline"
                >
                  Open Google Sign-In ↗
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-muted-foreground"
                  onClick={() => void onCancelOAuth()}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {accounts.length === 0 ? (
            <p className="mt-4 rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              Enter your email address(es) below to connect Gmail, Google
              Workspace, Proton Bridge, iCloud, or any IMAP/SMTP mailbox.
            </p>
          ) : (
            <div className="mt-3 divide-y divide-border rounded-md border border-border">
              {accounts.map((acc) => (
                <div key={acc.id} className="space-y-2 px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <span
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: acc.color }}
                        />
                        <span className="max-w-full break-all">{acc.email}</span>
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                          {acc.provider === "imap_smtp"
                            ? "IMAP / SMTP"
                            : "Gmail OAuth"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        Inbox: {acc.inboxCount} · Unread: {acc.unreadCount}
                        {acc.lastSyncAt
                          ? ` · Synced: ${formatShortDate(acc.lastSyncAt)}`
                          : ""}
                        {acc.signature ? " · Signature set" : ""}
                      </div>
                      {acc.lastError && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-destructive">
                          <span>Error: {acc.lastError}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => {
                              if (acc.provider === "gmail_oauth") {
                                void onConnectGmail();
                              } else {
                                setPrefillEmail({
                                  email: acc.email,
                                  seq: Date.now(),
                                });
                              }
                            }}
                          >
                            Reconnect
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-6 gap-1 px-2 text-[11px]"
                            onClick={() =>
                              onLaunchAiAssist(
                                buildAccountTroubleshootPrompt({
                                  email: acc.email,
                                  provider: acc.provider,
                                  lastError: acc.lastError ?? "Unknown error",
                                }),
                              )
                            }
                            title="Ask a BB AI Agent to diagnose and fix this mailbox error"
                          >
                            <SparklesGlyph className="size-3 text-indigo-600 dark:text-indigo-400" />
                            Fix with AI
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label={`Sync interval for ${acc.email}`}
                        value={String(acc.syncIntervalMin)}
                        onChange={(e) =>
                          void onChangeSyncInterval(acc, Number(e.target.value))
                        }
                        className="h-9 rounded-md border border-border bg-background px-2 text-base text-foreground sm:h-7 sm:px-1.5 sm:text-xs"
                        title="Background sync interval"
                      >
                        <option value="1">Every 1 min</option>
                        <option value="3">Every 3 min</option>
                        <option value="5">Every 5 min</option>
                        <option value="15">Every 15 min</option>
                        <option value="30">Every 30 min</option>
                        <option value="60">Every 1 hour</option>
                        <option value="0">Manual only</option>
                      </select>
                      <Button
                        size="sm"
                        variant={acc.notifyEnabled ? "secondary" : "outline"}
                        className="h-7 gap-1 px-2 text-xs"
                        title={
                          acc.notifyEnabled
                            ? "Notifications enabled for this mailbox"
                            : "Notifications muted for this mailbox"
                        }
                        onClick={() => void onToggleAccountNotify(acc)}
                      >
                        <Icon name="Zap" className="size-3" />
                        {acc.notifyEnabled ? "Alerts: On" : "Alerts: Off"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          if (editingSigId === acc.id) {
                            setEditingSigId(null);
                          } else {
                            setEditingSigId(acc.id);
                            setSigDraft(acc.signature ?? "");
                          }
                        }}
                      >
                        Signature
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs text-destructive hover:text-destructive"
                        onClick={() => onDisconnect(acc)}
                      >
                        Disconnect
                      </Button>
                    </div>
                  </div>
                  {editingSigId === acc.id && (
                    <div className="space-y-2 rounded-md border border-border bg-muted/30 p-2.5">
                      <div className="text-xs font-medium text-muted-foreground">
                        Email signature for {acc.email} (appended automatically
                        to replies &amp; new mail)
                      </div>
                      <textarea
                        ref={sigTextareaRef}
                        value={sigDraft}
                        onChange={(e) => setSigDraft(e.target.value)}
                        rows={3}
                        placeholder={"Best regards,\nYour Name\nCompany · Phone"}
                        className="w-full resize-none overflow-hidden rounded-md border border-border bg-background p-2 text-base focus:outline-none focus:ring-1 focus:ring-ring sm:text-xs"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => setEditingSigId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          className="h-7 text-xs"
                          onClick={async () => {
                            const ok = await onSaveSignature(acc.id, sigDraft);
                            if (ok) setEditingSigId(null);
                          }}
                        >
                          Save Signature
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. Unified Add Mailboxes Card (Input -> Step 1: Detect Systems -> Step 2: AI Assistant | Manual Slider) */}
        <ConnectMailboxesCard
          accounts={accounts}
          oauthConfigured={oauthConfigured}
          connecting={connecting}
          prefillEmail={prefillEmail}
          onDetectMailboxes={onDetectMailboxes}
          onConnectGmail={onConnectGmail}
          onSaveOAuth={onSaveOAuth}
          onConnectImap={onConnectImap}
          onRequestAiGmailSetup={onRequestAiGmailSetup}
          onLaunchAiAssist={onLaunchAiAssist}
          onToast={onToast}
        />

        {/* 3. OS System Notifications */}
        {osNotificationSupported && (
          <section
            className={cn(
              "order-3 rounded-lg border bg-card p-5",
              !osNotificationButtonsReady
                ? "border-amber-500/60"
                : "border-border",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">
                    OS System Notifications
                  </h2>
                  {osNotificationButtonsReady ? (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      Buttons ready
                    </span>
                  ) : !osNotificationHelperInstalled ? (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Step 1: Helper not installed
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Step 2: OS permission needed
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {osNotificationLabel || "Windows / macOS / Linux"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={osNotifications ? "secondary" : "outline"}
                  onClick={() => void onToggleOsNotifications()}
                >
                  {osNotifications ? "Enabled" : "Disabled"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void onTestToast()}
                >
                  Test Notification
                </Button>
                {osNotificationButtonsReady ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      onLaunchAiAssist(
                        buildNotificationsAssistPrompt(osNotificationLabel),
                      )
                    }
                    title="Not seeing popups? Run AI notification diagnostics"
                  >
                    <SparklesGlyph className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                    Troubleshoot
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="destructive"
                    className="gap-1.5 bg-rose-600 text-xs text-white hover:bg-rose-700"
                    onClick={() =>
                      onLaunchAiAssist(
                        buildNotificationsAssistPrompt(osNotificationLabel),
                      )
                    }
                    title="Diagnose and fix OS notification issues with AI"
                  >
                    <SparklesGlyph className="size-3.5" />
                    Fix notifications
                  </Button>
                )}
              </div>
            </div>

            {(installingNotifyHelper || checkingNotifyStatus) && (
              <div className="mt-3.5 flex items-center gap-2.5 rounded-md border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground">
                <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                <span>
                  {installingNotifyHelper
                    ? "Installing alerter via Homebrew and verifying OS notification permissions…"
                    : "Checking OS notification permissions…"}
                </span>
              </div>
            )}

            {!installingNotifyHelper &&
              !checkingNotifyStatus &&
              !osNotificationButtonsReady &&
              !osNotificationHelperInstalled && (
                <div className="mt-3.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="font-semibold text-amber-900 dark:text-amber-200">
                        Step 1: Install helper to enable Delete / Ignore / Spam
                        popup buttons
                      </div>
                      <p className="leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                        Without this helper, system popups appear without
                        interactive action buttons.
                        {osNotificationInstallHint && (
                          <>
                            {" "}
                            Command:{" "}
                            <code className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px]">
                              {osNotificationInstallHint}
                            </code>
                          </>
                        )}
                      </p>
                      {osNotificationInstallHint?.includes("alerter") && (
                        <p className="text-[11px] text-amber-900/80 dark:text-amber-200/80">
                          After installing, we will automatically check macOS
                          Notification permissions for <strong>Terminal</strong>{" "}
                          so popups show on screen right away.
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {osNotificationCanAutoInstall ? (
                        <Button
                          size="sm"
                          disabled={installingNotifyHelper}
                          onClick={() => void onInstallNotificationHelper()}
                          className="h-8 bg-amber-600 px-3 text-xs font-medium text-white hover:bg-amber-700"
                        >
                          {installingNotifyHelper
                            ? "Installing via Homebrew…"
                            : "Install alerter (1 click)"}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() =>
                            onLaunchAiAssist(
                              buildNotificationsAssistPrompt(
                                osNotificationLabel,
                              ),
                            )
                          }
                          className="h-8 gap-1.5 bg-amber-600 px-3 text-xs font-medium text-white hover:bg-amber-700"
                        >
                          <SparklesGlyph className="size-3.5" />
                          Install with AI Assist
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )}

            {!installingNotifyHelper &&
              !checkingNotifyStatus &&
              !osNotificationButtonsReady &&
              osNotificationHelperInstalled &&
              osNotificationPermissionIssue && (
                <div className="mt-3.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="font-semibold text-amber-900 dark:text-amber-200">
                        Step 2: {osNotificationPermissionIssue}
                      </div>
                      {osNotificationPermissionFixSteps && (
                        <p className="leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                          {osNotificationPermissionFixSteps}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {osNotificationCanOpenSettings && (
                        <Button
                          size="sm"
                          onClick={() => void onOpenOsNotificationSettings()}
                          className="h-8 bg-amber-600 px-3 text-xs font-medium text-white hover:bg-amber-700"
                        >
                          Open Notification Settings
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void onTestToast()}
                        className="h-8 border-amber-500/40 px-2.5 text-xs"
                      >
                        Re-check &amp; Test
                      </Button>
                    </div>
                  </div>
                </div>
              )}
          </section>
        )}

        {/* 4. AI Assistant Language */}
        <section className="order-4 rounded-lg border border-border bg-card p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">AI Assistant Language</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Language used for AI thread summaries (defaults to English
                regardless of email language).
              </p>
            </div>
            <select
              aria-label="AI Assistant Language"
              value={aiLanguage}
              onChange={(e) => void onChangeAiLanguage(e.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-base text-foreground shadow-xs focus:outline-none focus:ring-1 focus:ring-ring sm:h-9 sm:w-auto sm:min-w-[230px] sm:text-sm"
            >
              {AI_LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </section>

        {/* 5. Automatic Updates */}
        <section className="order-5 rounded-lg border border-border bg-card p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold">Automatic Updates</h2>
                {pluginVersion && pluginVersion !== "0.0.0" && (
                  <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                    v{pluginVersion}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Silently checks for new BB Mail releases in the background and
                updates automatically without prompts. Updates are recorded in
                the Activity Log.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={checkingUpdate}
                onClick={() => void onCheckUpdateNow()}
              >
                {checkingUpdate ? "Checking…" : "Check now"}
              </Button>
              <label className="flex cursor-pointer select-none items-center gap-2.5 rounded-md border border-border bg-background/60 px-3 py-1.5 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={autoUpdate}
                  onChange={(e) => void onToggleAutoUpdate(e.target.checked)}
                  className="size-4 cursor-pointer accent-primary"
                />
                <span>Auto-update</span>
              </label>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
