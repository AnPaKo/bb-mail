export const buildGmailAgentSetupPrompt = (
  emails: string[],
  startFresh: boolean,
): string => {
  const hasList = emails.length > 0;
  const emailSection = hasList
    ? [
        "Gmail / Google Workspace mailboxes to connect:",
        ...emails.map((e, i) => `${i + 1}. ${e}`),
      ].join("\n")
    : "Step 0: First ask me which Gmail / Google Workspace email addresses I want to connect (one or more). Wait for my list before touching Google Cloud Console.";

  const supportEmailHint = hasList
    ? emails[0]!
    : "my primary Gmail address from Step 0";

  const modeHint = startFresh
    ? [
        "MODE: START FROM SCRATCH — CREATE A BRAND-NEW GOOGLE CLOUD PROJECT.",
        "- IGNORE any previously saved OAuth client, project number, or existing Google Cloud project in BB config (`bb plugin config` / `state_get`). Do NOT open or reuse any old project number.",
        "- Go STRAIGHT to `https://console.cloud.google.com/projectcreate` (with NO `?project=` query parameter!) under the Google account currently signed into the browser (or ask me which Google account should own the new project).",
        "- Only after you create the brand-new project and see its new `<NEW_PROJECT_ID>` in the top project switcher / URL, use `?project=<NEW_PROJECT_ID>` for Steps 2–6.",
        "- Do NOT skip Steps 1–7 even if `oauthConfigured` is currently `true` — we are intentionally replacing it with a fresh project from scratch.",
      ].join("\n")
    : [
        "MODE: ADD MAILBOXES TO EXISTING OAUTH SETUP (`oauthConfigured: true`).",
        "- First check `bb plugin rpc call email state_get --json` to see which accounts are already connected.",
        "- Ask me which Google account owns my existing Google Cloud project, switch the top-right Google avatar in the browser to that owner account if needed, select the project in the top-left `Select a project` switcher, and open `https://console.cloud.google.com/auth/audience`.",
        '- If Google Cloud shows **"You need additional access"** (missing `oauthconfig.testusers.get` / `resourcemanager.projects.get`), DO NOT click *Request access* — it means the browser is signed into a different Google account than the project owner. Switch the top-right Google account avatar to the project owner, OR ask me if I want to create a fresh project at `https://console.cloud.google.com/projectcreate` instead.',
        "- Add the new email(s) to **Test users**, save, and jump straight to Step 8 (Connect Each Mailbox).",
      ].join("\n");

  return [
    "Set up Google OAuth2 for the BB Email plugin (`email`) and connect my Gmail mailbox(es) with minimal manual work from me.",
    "",
    emailSection,
    "",
    modeHint,
    "",
    "Rules for you (the AI agent):",
    "- Automate every step you can using browser automation (e.g. `bb browser`) and/or `gcloud` CLI + `bb plugin rpc`.",
    "- Pause and ask me ONLY when human input is required (Google Sign-In, 2FA, CAPTCHA, or clicking Allow on the OAuth consent popup). Never bypass CAPTCHAs or logins.",
    "- NEVER print or echo `client_secret` in chat logs or commit it to git. Pass it only via a temporary file and delete that file right after saving.",
    '- MULTI-ACCOUNT BROWSER RULE: If Google Cloud ever shows **"You need additional access"** or an empty `Select a project` bar, NEVER click *Request access* — check the top-right Google account avatar and make sure you are creating/editing inside a project owned by that active Google account.',
    "",
    "Exact steps to execute:",
    "1. **Create Brand-New Google Cloud Project**: Open `https://console.cloud.google.com/projectcreate` (no `?project=` param), name it `BB Email`, click **Create**, wait for creation to finish, select it in the top-left project switcher, and record its `<NEW_PROJECT_ID>`.",
    "2. **Enable Gmail API**: Open `https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=<NEW_PROJECT_ID>` and click **Enable**.",
    "3. **OAuth Consent Screen & Branding (Google Auth Platform)**: Open `https://console.cloud.google.com/auth/overview?project=<NEW_PROJECT_ID>` (click *Get Started* if first time):",
    `   - App name: \`BB Email\`, User support email & Developer contact: \`${supportEmailHint}\`.`,
    "   - Audience / User type: **External**.",
    "   - Open **Branding** (`https://console.cloud.google.com/auth/branding?project=<NEW_PROJECT_ID>`), fill **Application home page** (`https://github.com/AnPaKo/bb-mail`), **Application privacy policy link** (`https://github.com/AnPaKo/bb-mail#local-first-security-architecture`), add `github.com` under **Authorized domains**, and click **Save** (do NOT upload a logo).",
    "4. **Publish App to In Production (CRITICAL — Prevents 7-Day Token Expiry)**: Open `https://console.cloud.google.com/auth/audience?project=<NEW_PROJECT_ID>`:",
    "   - Click **Publish app → Confirm** so Publishing status becomes **In production**. (Do **NOT** submit for Google app verification — an unverified personal app in Production works for up to 100 users and permanently disables Google's 7-day Testing-mode refresh token expiration!)",
    "   - If the user prefers to stay in Testing mode instead, add EVERY email address from the list to **Test users** and warn them that Google expires Testing-mode tokens every 7 days.",
    "5. **Add Required Scopes**: Open `https://console.cloud.google.com/auth/scopes?project=<NEW_PROJECT_ID>` → **Add or remove scopes** → add both scopes and click **Update / Save**:",
    "   - `https://mail.google.com/`",
    "   - `https://www.googleapis.com/auth/gmail.settings.basic`",
    "6. **Create Desktop OAuth Client**: Open `https://console.cloud.google.com/auth/clients?project=<NEW_PROJECT_ID>` → **+ Create Client**:",
    "   - Application type: **Desktop app** (MUST be Desktop app, NOT Web application — loopback `127.0.0.1` redirect works automatically with Desktop app).",
    "   - Name: `BB Email Desktop` → click **Create**.",
    "   - Copy `Client ID` and `Client Secret` (or download the JSON).",
    '7. **Save Credentials into BB Email Plugin**: Write a temporary JSON file `{"clientId":"...","clientSecret":"..."}` (UTF-8 without BOM), run:',
    "   `bb plugin rpc call email config_save_oauth --input-file <tmp.json>`",
    "   and immediately delete `<tmp.json>`.",
    "8. **Connect Each Mailbox One by One**: For each email in my list:",
    '   - Run `bb plugin rpc call email account_connect --json` to get `{ "authUrl": "..." }`.',
    '   - Open `authUrl` for me and ask me to pick that Google account and approve access. Remind me that on the *"Google hasn\'t verified this app"* screen I should click **Advanced → Go to BB Email (unsafe)** (this is expected for my own private Testing-mode OAuth app).',
    "   - Wait until the callback succeeds before starting the next mailbox.",
    "9. **Verify**: Run `bb email status` and `bb email sync` and confirm all requested mailboxes are connected with zero errors.",
  ].join("\n");
};

export interface DetectedMailboxPromptSpec {
  email: string;
  kind: "gmail_oauth" | "imap_smtp";
  providerLabel: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
}

export const buildSmartOnboardingPrompt = (
  emails: string[],
  oauthConfigured: boolean,
  detectedSpecs?: DetectedMailboxPromptSpec[],
  startFreshGmail = false,
): string => {
  const hasSpecs = Boolean(detectedSpecs && detectedSpecs.length > 0);
  const emailSection = hasSpecs
    ? [
        "Mailboxes I want to connect (pre-detected by the Email plugin):",
        ...detectedSpecs!.map((m, i) =>
          m.kind === "gmail_oauth"
            ? `${i + 1}. ${m.email} — ${m.providerLabel} (Gmail OAuth2)`
            : `${i + 1}. ${m.email} — ${m.providerLabel} (IMAP ${m.imapHost}:${m.imapPort} ${m.imapSecure ? "SSL" : "STARTTLS"}, SMTP ${m.smtpHost}:${m.smtpPort} ${m.smtpSecure ? "SSL" : "STARTTLS"})`,
        ),
      ].join("\n")
    : emails.length > 0
      ? [
          "Mailboxes I want to connect:",
          ...emails.map((e, i) => `${i + 1}. ${e}`),
        ].join("\n")
      : "1. First ask me to enter the email address(es) I want to connect — separated by space, comma, comma+space, or newline (e.g. `me@gmail.com, work@company.com`). Wait for my list.";

  const gmailModeNote = startFreshGmail
    ? "create a brand-new Google Cloud project at `https://console.cloud.google.com/projectcreate` (no `?project=` param), enable Gmail API, add all Gmail addresses to Test Users, save Desktop OAuth credentials, and connect each Gmail mailbox"
    : oauthConfigured
      ? "Google OAuth client is already configured — add any missing Gmail addresses to Test Users if needed and run `account_connect`"
      : "automate Google Cloud Project + Gmail API + Test Users + Desktop OAuth Client setup and pause only for Google Sign-In / Allow";

  return [
    "Guide me through connecting my email mailbox(es) to the BB Email plugin (`email`) step by step, starting in strict safe mode.",
    "",
    emailSection,
    "",
    "Strict safe-mode & privacy rules (MANDATORY):",
    "- Start in **safe mode**: do NOT read, dump, or inspect OS Keychain, Credential Manager, or any password store until I explicitly grant permission.",
    "- NEVER ask me to paste any password, app password, or OAuth `client_secret` into chat.",
    "- If I grant permission to retrieve saved IMAP/SMTP passwords from OS Keychain / Credential Manager, NEVER print or echo any password to stdout or chat — read it ONLY inside a self-contained script that writes directly to a `0600` temp JSON file, runs `bb plugin rpc call email account_connect_imap --input-file <tmp.json>`, and deletes `<tmp.json>` in a `finally` block.",
    "",
    "Step-by-step execution:",
    "1. **Verify detected settings (NO secret reads)**:",
    "   - Silently check `bb plugin rpc call email state_get --json` to inspect already-connected accounts and `oauthConfigured`.",
    "   - Confirm the detected providers/hosts above (or for any custom/unknown server, check public DNS `MX`, `_imaps._tcp`, `_submissions._tcp` and local Proton Bridge on `127.0.0.1:1143`/`1025`). Ask me manually ONLY if a custom host cannot be determined.",
    `2. **For Gmail OAuth mailboxes**: ${gmailModeNote}.`,
    "3. **For IMAP / SMTP mailboxes**: explicitly ask me:",
    '   **"Do you mind if I take the saved password(s) for these mailbox(es) from your OS Keychain / Credential Manager, or would you prefer to enter the password(s) yourself in the masked Email → Accounts form?"**',
    "   Wait for my explicit answer, then connect all mailboxes (or one by one if any needs an App Password).",
    "4. **Verify**: Run `bb email status` and `bb email sync`, and confirm all connected mailboxes and Inbox counts.",
  ].join("\n");
};

export const buildNotificationsAssistPrompt = (osLabel: string): string =>
  [
    "Diagnose, set up, and verify native interactive OS notifications (with Delete / Ignore / Spam buttons) for the BB Email plugin (`email`) on this machine.",
    osLabel ? `Detected notification backend label: ${osLabel}` : "",
    "",
    "IMPORTANT: Before claiming notifications work, PROACTIVELY inspect ALL OS-level blockers (missing helper binary, disabled app notification permissions, Do Not Disturb / Focus mode, alert style) and report every issue with exact click-by-click paths and direct settings links!",
    "",
    "Steps to execute:",
    "1. **Check plugin state & OS**: Detect the OS (`macOS`, `Windows`, or `Linux`) and run `bb plugin rpc call email state_get --json` to check `osNotifications`, `osNotificationButtonsReady`, `osNotificationInstallHint`, and `keyStorageBackend`.",
    "2. **On macOS (full proactive diagnostic)**:",
    "   - Check `which alerter` (and `alerter --version` if supported). If missing, ask for my confirmation before running `brew install vjeantet/tap/alerter`.",
    "   - **CRITICAL on macOS Sonoma / Sequoia**: Modern `alerter` sends notifications under **`com.apple.Terminal` (Terminal)** (never pass `--sender dev.bb.desktop`, because macOS rejects mixing legacy and modern notification clients!).",
    "   - Check `~/Library/Preferences/com.apple.ncprefs.plist` (using `plutil -convert xml1 -o -`, NOT `json`!) for `com.apple.Terminal` (`auth`, `flags`), check **Focus / Do Not Disturb** (`~/Library/DoNotDisturb/DB/Assertions.json`), and remind me to also check **System Settings → Notifications → Allow notifications when mirroring or sharing the display = ON** if using Screen Sharing / external display drivers.",
    "   - **CRITICAL macOS 15 fix**: After toggling **Allow Notifications = ON** / **Alerts** for **Terminal** in System Settings, macOS `usernoted` often caches the old state until restarted — ask my confirmation to run `killall usernoted NotificationCenter` and wait 2 seconds before testing!",
    "   - If ANY blocker is found, explain the exact cause clearly, give me the exact click path (**System Settings → Notifications → Terminal → Allow Notifications = ON + Alerts**), and offer `open \"x-apple.systempreferences:com.apple.Notifications-Settings.extension\"`.",
    "3. **On Ubuntu / Linux (full proactive diagnostic)**:",
    "   - Check `notify-send --version` (`libnotify-bin` >= 0.8 on Ubuntu 24.04+) AND `python3 -c 'from gi.repository import Gio, GLib'` (`python3-gi`, used as automatic interactive D-Bus fallback on Ubuntu 22.04 so `Delete / Ignore / Spam` buttons work out of the box), plus `secret-tool` (`libsecret-tools`) for OS keyring encryption.",
    "   - Proactively check GNOME **Do Not Disturb** (`gsettings get org.gnome.desktop.notifications show-banners`). If `false`, warn me immediately, give the exact path (**Settings → Notifications → Do Not Disturb = OFF**, or `gnome-control-center notifications`), and offer to enable banners via `gsettings set org.gnome.desktop.notifications show-banners true`.",
    "4. **On Windows 10/11 (full proactive diagnostic)**:",
    "   - Proactively check WinRT Toast settings in `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings` (`NOC_GLOBAL_SETTING_TOASTS_ENABLED`), Focus Assist / Do Not Disturb status, and the `HKCU:\\Software\\Classes\\bb-email` protocol handler.",
    "   - If disabled, explain the exact fix with the direct Windows Settings link (`ms-settings:notifications` → **Settings → System → Notifications → ON**, and turn off **Do not disturb**).",
    "5. **Live test & verification**: Once prerequisites look good (or after I confirm fixing any OS toggle), run `bb email toast-test` to send a safe demo notification (never touches real emails) and ask me to confirm I actually saw the popup with **Delete / Ignore / Spam** buttons on screen.",
  ]
    .filter(Boolean)
    .join("\n");

export const buildAccountTroubleshootPrompt = (acc: {
  email: string;
  provider: string;
  lastError: string;
}): string =>
  [
    `Diagnose and help me fix the sync/connection error for my mailbox \`${acc.email}\` (provider: \`${acc.provider}\`) in the BB Email plugin (\`email\`).`,
    "",
    `Reported error: ${acc.lastError}`,
    "",
    "Strict security rules:",
    "- NEVER read OS Keychain / Credential Manager passwords or ask me to paste passwords/tokens into chat.",
    "",
    "Steps:",
    "1. Run `bb email status --json` and inspect recent activity logs via `bb plugin rpc call email activity_logs_list --json` to pinpoint the exact failure.",
    "2. Explain the root cause clearly in plain language (e.g. 7-day Testing-mode Gmail refresh token expiry, revoked App Password, wrong port/TLS mode, or temporary server limit).",
    "3. Give me the exact one-click fix (e.g. clicking **Reconnect** in **Email → Accounts** for Gmail OAuth, or updating the App Password / port in the masked IMAP form).",
    "4. Once I confirm the change, run `bb email sync` and verify the error is cleared.",
  ].join("\n");
