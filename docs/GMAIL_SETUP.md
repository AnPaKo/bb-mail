# BB Mail — Gmail OAuth2 & IMAP/SMTP Setup Guide

This guide covers both the **automatic 1-click AI Agent setup** and the **complete manual walkthrough** for connecting Gmail, Google Workspace, and any IMAP/SMTP mailbox to **BB Mail** (`https://github.com/AnPaKo/bb-mail`).

---

## Method A: Automatic Setup with a BB AI Agent (Recommended)

Google Cloud OAuth setup involves 6 separate Console screens. Instead of clicking through them manually, let a BB AI agent do it for you:

1. Open **Email → Accounts** in BB.
2. Scroll to **Google OAuth2 Setup**.
3. Type all Gmail / Google Workspace addresses you plan to connect into the **Automatic Setup with BB AI Agent** box (comma- or newline-separated, e.g. `you@gmail.com, work@company.com`).
4. Click **Send Setup Task to AI Agent**.
5. BB opens a new agent chat pre-filled with the complete step-by-step runbook and your exact mailbox list.
6. The agent creates the Google Cloud project, enables the Gmail API, configures the OAuth Consent Screen, adds every address you listed to **Test Users**, creates a **Desktop app** OAuth Client, saves the credentials straight into the plugin (`bb plugin rpc call email config_save_oauth`), and walks you through approving each mailbox — pausing **only** when Google requires your sign-in, 2FA, or Allow click.

---

## Method B: Manual Step-by-Step Gmail OAuth2 Setup

You only need to do this **once**. A single personal OAuth Client supports unlimited Gmail and Google Workspace accounts.

### Step 1 — Create a Google Cloud Project

1. Open [Google Cloud Console — New Project](https://console.cloud.google.com/projectcreate).
2. Enter Project name: **`BB Email`** (or any name you like).
3. Click **Create**.
4. In the top-left project switcher, make sure **`BB Email`** is selected.

### Step 2 — Enable the Gmail API

1. Open [API Library — Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
2. Verify your **`BB Email`** project is selected at the top.
3. Click **Enable** and wait a few seconds for activation.

### Step 3 — Configure the OAuth Consent Screen

1. Open [Google Auth Platform — Overview](https://console.cloud.google.com/auth/overview) and click **Get Started** (or edit your existing branding).
2. **App information**:
   - App name: **`BB Email`**
   - User support email: pick your primary Google email.
3. **Audience**:
   - Select **External**.
   - **Important:** Keep Publishing status as **Testing**. You do **not** need to publish to Production or go through Google's security audit. Note that Google expires External Testing-mode refresh tokens after **7 days** — when an account asks to reconnect, click **Reconnect** in **Email → Accounts** (takes ~5 seconds). If all your accounts belong to one Google Workspace org, you can choose **Internal** instead to avoid the 7-day expiry.
4. **Contact Information**: enter your email address and click **Create / Save**.

### Step 4 — Add ALL Your Gmail Addresses to Test Users (Critical!)

1. Open [Google Auth Platform — Audience](https://console.cloud.google.com/auth/audience).
2. Under **Test users**, click **+ Add users**.
3. Enter **every** personal Gmail and Google Workspace email address you want to connect (up to 100 addresses).
4. Click **Save**.

> **Warning:** If you forget to add an email address here, Google will reject sign-in with **`Error 403: access_denied`**. You can come back and add more addresses anytime later.

### Step 5 — Add Required Gmail Scopes

1. Open [Google Auth Platform — Data Access](https://console.cloud.google.com/auth/scopes).
2. Click **Add or remove scopes**.
3. In the **Manually add scopes** box at the bottom, paste both scopes (one per line):

```text
https://mail.google.com/
https://www.googleapis.com/auth/gmail.settings.basic
```

- `https://mail.google.com/` — read, send, star, archive, trash, and permanently purge spam without reporting spam spikes to Google Workspace.
- `https://www.googleapis.com/auth/gmail.settings.basic` — create and delete real server-side Gmail auto-filters when you click **Ignore** or **Spam**.

4. Click **Add to table → Update → Save**.

### Step 6 — Create a Desktop App OAuth Client

1. Open [Google Auth Platform — Clients](https://console.cloud.google.com/auth/clients).
2. Click **+ Create Client**.
3. **Application type**: choose **Desktop app**.
   - **Do NOT choose Web application.** Desktop app clients automatically permit loopback `http://127.0.0.1:<port>` OAuth redirects with PKCE without manual URI configuration.
4. **Name**: `BB Email Desktop`.
5. Click **Create**.
6. Click **Download JSON** (or copy **Client ID** and **Client Secret**).

### Step 7 — Save Credentials & Connect Mailboxes in BB

1. In BB, open **Email → Accounts → Google OAuth2 Setup**.
2. Click **Upload JSON file** (or paste the contents of `client_secret_*.json` directly into the box — Client ID and Client Secret fill automatically) and click **Save OAuth Credentials**.
3. At the top of **Accounts**, click **Connect Gmail**.
4. In the browser window that opens:
   - Choose the Gmail / Google Workspace account to connect.
   - When Google displays **"Google hasn't verified this app"**, click **Advanced → Go to BB Email (unsafe)**. This warning always appears for your own private Testing-mode OAuth app; your tokens never leave your machine.
   - Check the permission boxes and click **Continue / Allow**.
5. The browser shows **Account connected** and BB starts syncing immediately. Repeat **Connect Gmail** for every additional mailbox.

---

## Troubleshooting Gmail OAuth

| Error | Cause | Fix |
|---|---|---|
| `"You need additional access"` (`oauthconfig.testusers.get` / `resourcemanager.projects.get` missing) | Your browser is signed into multiple Google accounts and opened Google Cloud Console under a different account than the project owner (`authuser=0`) | **Do NOT click Request access.** Click your profile avatar in the top-right corner of Google Cloud Console, switch to the Google account that created the project (or append `?authuser=owner@gmail.com` to the URL), then pick your project in **Select a project** at the top-left. |
| `Error 403: access_denied` | The Gmail address is not listed in **Test users** | Go to [Audience](https://console.cloud.google.com/auth/audience) → **Test users** → **+ Add users**, add that exact email, save, and retry **Connect Gmail**. |
| `Error 400: redirect_uri_mismatch` | Client was created as **Web application** instead of **Desktop app** | Create a new client with Application type = **Desktop app** and save its credentials. |
| `Error 403: Gmail API has not been used` | Gmail API is disabled in the selected project | Open [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and click **Enable**. |
| `"Google hasn't verified this app"` warning | Normal for personal OAuth apps in **Testing** mode | Click **Advanced → Go to BB Email (unsafe)**. |
| `invalid_grant` after 7 days | Google automatically expires External Testing-mode refresh tokens every 7 days | Click **Reconnect** next to the account in **Email → Accounts** (takes ~5 seconds), or if all accounts are in one Google Workspace org, switch Audience to **Internal**. |
| Browser did not pop open on Connect | OS background restriction | Click the **Open Google Sign-In ↗** link that appears right under **Connected Mailboxes**. |

---

## Connecting IMAP / SMTP Mailboxes (No Google Cloud Needed)

Open **Email → Accounts → Connect Any Mailbox (IMAP + SMTP)**, click a provider preset, and enter your email + App Password:

| Provider | IMAP Host / Port | SMTP Host / Port | Where to create an App Password |
|---|---|---|---|
| **Gmail (App Password)** | `imap.gmail.com:993` (SSL) | `smtp.gmail.com:465` (SSL) | Google Account → Security → 2-Step Verification → App passwords (note: IMAP mode uses local rules instead of Gmail server-side filters) |
| **Outlook / Microsoft 365** | `outlook.office365.com:993` (SSL) | `smtp.office365.com:587` (STARTTLS) | Note: Microsoft retired basic password auth for modern Outlook.com / Exchange Online IMAP (XOAUTH2 required) |
| **iCloud Mail** | `imap.mail.me.com:993` (SSL) | `smtp.mail.me.com:587` (STARTTLS) | [appleid.apple.com](https://appleid.apple.com) → Sign-In and Security → App-Specific Passwords |
| **Fastmail** | `imap.fastmail.com:993` (SSL) | `smtp.fastmail.com:465` (SSL) | Settings → Privacy & Security → App passwords |
| **Zoho Mail** | `imap.zoho.com:993` (SSL) | `smtp.zoho.com:465` (SSL) | Zoho Accounts → Security → App Passwords |
| **Yandex Mail** | `imap.yandex.ru:993` (SSL) | `smtp.yandex.ru:465` (SSL) | Yandex ID → Security → App passwords (enable IMAP in Yandex Mail settings) |
| **Mail.ru** | `imap.mail.ru:993` (SSL) | `smtp.mail.ru:465` (SSL) | Mail.ru ID → Security → Passwords for external apps |
| **Proton Mail Bridge** | `127.0.0.1:1143` (STARTTLS) | `127.0.0.1:1025` (STARTTLS) | Copy Bridge password from the local Proton Mail Bridge app |
