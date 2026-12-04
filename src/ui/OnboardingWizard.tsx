import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { extractEmailAddresses } from "./format.js";
import { SparklesGlyph } from "./glyphs.js";
import {
  buildGmailAgentSetupPrompt,
  buildNotificationsAssistPrompt,
  buildSmartOnboardingPrompt,
} from "./gmail-prompt.js";

interface OnboardingWizardProps {
  oauthConfigured: boolean;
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
  onInstallNotificationHelper: () => Promise<void>;
  onOpenOsNotificationSettings: () => Promise<void>;
  onRecheckAndTestNotifications: () => Promise<void>;
  onLaunchAiAssist: (prompt: string) => void;
  onOpenManualSettings: () => void;
}

export const OnboardingWizard = ({
  oauthConfigured,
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
  onInstallNotificationHelper,
  onOpenOsNotificationSettings,
  onRecheckAndTestNotifications,
  onLaunchAiAssist,
  onOpenManualSettings,
}: OnboardingWizardProps) => {
  const [step1Skipped, setStep1Skipped] = useState(false);
  const [step2Skipped, setStep2Skipped] = useState(false);
  const [emailsInput, setEmailsInput] = useState("");
  const [aiLaunched, setAiLaunched] = useState(false);

  const step1Done =
    !osNotificationSupported || osNotificationHelperInstalled || step1Skipped;
  const step2Done =
    !osNotificationSupported ||
    !osNotificationHelperInstalled ||
    osNotificationButtonsReady ||
    !osNotificationPermissionIssue ||
    step2Skipped;

  const activeStep: 1 | 2 | 3 = !step1Done ? 1 : !step2Done ? 2 : 3;

  const parsedEmails = extractEmailAddresses(emailsInput);

  const handleLaunchMailboxAi = () => {
    setAiLaunched(true);
    const allGmail =
      parsedEmails.length > 0 &&
      parsedEmails.every((e) =>
        /@(gmail\.com|googlemail\.com)$/i.test(e),
      );
    const prompt = allGmail
      ? buildGmailAgentSetupPrompt(parsedEmails, !oauthConfigured)
      : buildSmartOnboardingPrompt(parsedEmails, oauthConfigured);
    onLaunchAiAssist(prompt);
  };

  const steps = [
    { num: 1 as const, label: "Install Helper", done: step1Done },
    { num: 2 as const, label: "System Setup", done: step2Done },
    { num: 3 as const, label: "Connect Mailboxes", done: false },
  ];

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-3 sm:p-6">
      <div className="my-auto mx-auto w-full max-w-lg rounded-xl border border-border bg-card p-4 shadow-sm sm:p-6">
        {/* Clean 3-step progress indicator */}
        <div className="mb-5 flex items-center justify-between gap-2 sm:mb-6">
          {steps.map((s, idx) => {
            const isActive = activeStep === s.num;
            const isCompleted = s.done && activeStep > s.num;
            return (
              <div
                key={s.num}
                className={cn(
                  "flex min-w-0 items-center gap-1.5 sm:gap-2",
                  idx < steps.length - 1 ? "flex-1" : "shrink-0",
                )}
              >
                <div
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors",
                    isCompleted
                      ? "bg-emerald-600 text-white"
                      : isActive
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  {isCompleted ? "✓" : s.num}
                </div>
                <span
                  className={cn(
                    "truncate text-xs",
                    isActive
                      ? "font-semibold text-foreground"
                      : isCompleted
                        ? "hidden text-emerald-700 sm:inline dark:text-emerald-400"
                        : "hidden text-muted-foreground sm:inline",
                  )}
                >
                  {s.label}
                </span>
                {idx < steps.length - 1 && (
                  <div className="h-px flex-1 bg-border" />
                )}
              </div>
            );
          })}
        </div>

        {/* STEP 1: Install required OS helper */}
        {activeStep === 1 && (
          <div className="space-y-4">
            {installingNotifyHelper ? (
              <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
                <span className="size-7 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                <div className="text-sm font-medium text-foreground">
                  Installing notification helper…
                </div>
                <p className="text-xs text-muted-foreground">
                  Running{" "}
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                    {osNotificationInstallHint || "brew install vjeantet/tap/alerter"}
                  </code>
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h2 className="text-lg font-semibold tracking-tight">
                    Step 1: Install Popup Buttons Helper
                  </h2>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Install the lightweight system helper once so incoming email
                    notifications show <strong>Delete / Ignore / Spam</strong>{" "}
                    action buttons.
                  </p>
                </div>

                {osNotificationInstallHint && (
                  <div className="rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
                    {osNotificationInstallHint}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {osNotificationCanAutoInstall ? (
                    <Button
                      size="sm"
                      onClick={() => void onInstallNotificationHelper()}
                      className="h-9 px-4"
                    >
                      Install in 1 Click
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() =>
                        onLaunchAiAssist(
                          buildNotificationsAssistPrompt(osNotificationLabel),
                        )
                      }
                      className="h-9 gap-1.5 px-4"
                    >
                      <SparklesGlyph className="size-3.5" />
                      Install with AI Agent
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setStep1Skipped(true)}
                    className="h-9 text-xs text-muted-foreground"
                  >
                    Skip for now
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* STEP 2: Enable OS notification permissions */}
        {activeStep === 2 && (
          <div className="space-y-4">
            {checkingNotifyStatus ? (
              <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
                <span className="size-7 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                <div className="text-sm font-medium text-foreground">
                  Checking system notification settings…
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h2 className="text-lg font-semibold tracking-tight">
                    Step 2: Enable System Notifications
                  </h2>
                  <p className="text-sm leading-relaxed text-amber-800 dark:text-amber-300">
                    {osNotificationPermissionIssue}
                  </p>
                  {osNotificationPermissionFixSteps && (
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {osNotificationPermissionFixSteps}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {osNotificationCanOpenSettings && (
                    <Button
                      size="sm"
                      onClick={() => void onOpenOsNotificationSettings()}
                      className="h-9 px-4"
                    >
                      Open Notification Settings
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void onRecheckAndTestNotifications()}
                    className="h-9 px-3.5"
                  >
                    I Enabled It — Verify
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setStep2Skipped(true)}
                    className="h-9 text-xs text-muted-foreground"
                  >
                    Skip
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* STEP 3: Connect mailboxes with AI */}
        {activeStep === 3 && (
          <div className="space-y-4">
            {aiLaunched ? (
              <div className="flex flex-col items-center justify-center gap-3 py-6 text-center">
                <span className="size-7 animate-spin rounded-full border-2 border-primary/25 border-t-primary" />
                <div className="text-sm font-medium text-foreground">
                  AI Agent is connecting your mailboxes…
                </div>
                <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                  Follow the AI chat prompt (starts in strict safe mode and asks
                  your permission before accessing passwords). Your inbox will
                  open automatically once connected.
                </p>
                <div className="flex items-center gap-2 pt-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setAiLaunched(false)}
                    className="h-8 text-xs"
                  >
                    Back
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={onOpenManualSettings}
                    className="h-8 text-xs text-muted-foreground"
                  >
                    Open Manual Settings
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <Icon name="Mail" className="size-5 text-primary" />
                    <h2 className="text-lg font-semibold tracking-tight">
                      Connect Your Mailboxes with AI
                    </h2>
                  </div>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Enter one or more email addresses (Gmail, iCloud, Proton
                    Bridge, Fastmail, or custom IMAP/SMTP). The AI agent detects
                    settings automatically in safe mode.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="onboarding-emails"
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    Email addresses (space, comma, or newline separated — optional)
                  </label>
                  <textarea
                    id="onboarding-emails"
                    rows={3}
                    value={emailsInput}
                    onChange={(e) => setEmailsInput(e.target.value)}
                    placeholder="you@gmail.com, work@company.com, personal@icloud.com"
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-base text-foreground shadow-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:text-sm"
                  />
                  {parsedEmails.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Detected {parsedEmails.length} mailbox
                      {parsedEmails.length === 1 ? "" : "es"}:{" "}
                      <span className="font-medium text-foreground">
                        {parsedEmails.join(", ")}
                      </span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={handleLaunchMailboxAi}
                    className="h-9 gap-1.5 px-4"
                  >
                    <SparklesGlyph className="size-3.5" />
                    {parsedEmails.length > 0
                      ? `Connect ${parsedEmails.length} Mailbox${parsedEmails.length === 1 ? "" : "es"} with AI`
                      : "Start Guided AI Setup"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={onOpenManualSettings}
                    className="h-9 text-xs text-muted-foreground"
                  >
                    Manual settings
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
