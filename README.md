# BB Mail — Light & Powerful AI Email Client

[![CI](https://github.com/AnPaKo/bb-mail/actions/workflows/ci.yml/badge.svg)](https://github.com/AnPaKo/bb-mail/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/Release-v1.0.0-10b981.svg)](https://github.com/AnPaKo/bb-mail/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![BB Plugin](https://img.shields.io/badge/BB-%3E%3D0.50-111827.svg)](https://github.com/AnPaKo/bb-mail)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First%20%7C%20Zero%20Cloud-6366f1.svg)](#local-first-security-architecture)

**Zero cloud relay. Zero lag. Only the emails that matter — the exact second they arrive.**

**BB Mail** is an open-source, local-first multi-account email client built directly into **BB**. Spend 5 minutes clicking **Ignore** and **Spam** on incoming noise and transform your inbox into a quiet, real-time VIP radar — while archived mail stays locally indexed for you and your AI agents, and BB's native AI handles everything from 6-step Google Cloud OAuth setup to multi-language thread summaries and guided replies.

[5-Minute VIP Radar (Ignore & Spam)](#-turn-inbox-chaos-into-a-real-time-vip-radar-in-5-minutes) · [AI Superpowers](#-what-we-do-with-ai) · [Engineering Know-How](#-engineering-know-how--built-for-speed--cleanliness) · [Install in 1 Command](#-quick-install) · [Setup Super-Guide](#-setup-super-guide) · [Shortcuts](#-keyboard-shortcuts) · [CLI & Agent Skill](#-cli--agent-integration) · [Security](#-local-first-security-architecture) · [Report a Bug](https://github.com/AnPaKo/bb-mail/issues)

![BB Mail unified inbox with per-mailbox counters, drag-and-drop folders, and live activity log](./screenshots/inbox.png)

---

## 🎯 Turn Inbox Chaos Into a Real-Time VIP Radar in 5 Minutes

If you get hundreds of emails a day — alerts, Jira updates, newsletters, cold outreach, receipts, and real client messages mixed together — **BB Mail's flagship `Ignore` & `Spam` workflow** is built to solve that permanently.

Spend **5 to 30 minutes** clicking **Ignore** or **Spam** (inside BB Mail, or **straight from your interactive OS popup notifications** without even switching windows). From that point on, your email behaves like a precision filter:

- **⚡ Only truly important emails interrupt you — the exact second they arrive.** Real people, urgent requests, direct replies, and security logins hit a razor-clean Inbox with instant native OS notifications.
- **🛡️ `Spam` eliminates junk permanently.** One click builds a smart auto-filter, sweeps every matching copy out of your Inbox, fires **DNS-pinned RFC 8058 one-click unsubscribe** (with automatic browser fallback on HTTP 405/3xx), and purges spam cleanly **without triggering Google Workspace spam-spike alerts** — so it never bothers you again.
- **📦 `Ignore` files noise into an AI-ready Archive (nothing is lost).** Automated alerts, Jira notifications, CI logs, receipts, and newsletters skip your Inbox and land cleanly in **Archive** — never deleted, fully indexed in local **SQLite FTS5**, so **you or your BB AI agents** can search, correlate, and analyze them anytime in the future.
- **🧠 Intelligent Core-Subject Filter Generation (with 2FA Protection).** No more hand-writing brittle filters or accidentally muting an entire sender. BB Mail analyzes the email and automatically extracts the semantic pattern that represents the whole class of noise:
  - **Monitoring alerts:** `[FIRING:1] ProbeLauncherPaused (probe page)` → auto-matches **`ProbeLauncherPaused`**
  - **Issue trackers:** `[JIRA] (PROJ-3886) Fix deployment pipeline...` → auto-matches **`JIRA PROJ-`**
  - **Code forges:** `[GitHub] [org/repo] Pull request #42...` → auto-matches **`org/repo`**
  - **Safe by default:** defaults to the tightest safe scope (**`Sender + Subject`** — or widen in one click via dropdown to **`List-Id`**, **`Sender`**, or **`Domain`**), actively **protects 2FA / OTP / verification codes** from overly broad rules, creates **real server-side Gmail filters** (and local IMAP rules) that keep working across all your devices, and sweeps matching copies already sitting in your Inbox immediately.
  - Review or edit all rules anytime in **Rules**, or hit **`Z` (Undo)** to revert instantly.

---

## ✨ What We Do With AI

Most "AI email clients" bolt a generic chat box onto a slow cloud wrapper and charge a monthly subscription. **BB Mail** uses BB's native local agent runtime everywhere AI genuinely eliminates manual work:

### 1. 1-Click AI Onboarding for Gmail OAuth2 & IMAP/SMTP
Setting up a private Google Cloud OAuth app manually means clicking through 6 separate Console screens, picking the right client type, adding Test Users, and configuring scopes.
- **Gmail / Google Workspace:** Paste all the Gmail addresses you want to connect in **Accounts** and click **Send Setup Task to AI Agent**. BB launches an agent with a battle-tested runbook that creates the Google Cloud project, enables the Gmail API, configures the OAuth Consent Screen, registers every address as a Test User, adds the required scopes, creates a **Desktop app** OAuth Client, injects credentials directly into the plugin via a self-deleting temporary file (`config_save_oauth`) without ever printing `client_secret`, and pauses **only** when Google requires your Sign-In, 2FA, or Allow click.
- **Any IMAP/SMTP Mailbox (Strict Safe Mode):** Enter your email addresses (iCloud, Fastmail, Zoho, Yandex, Mail.ru, Proton Mail Bridge, or custom domains) and launch the **Smart Onboarding Agent**. It auto-detects provider presets, local bridges (`127.0.0.1:1143/1025`), and public DNS (`MX`, `_imaps._tcp`, `_submissions._tcp`) without touching your secrets — then asks explicit permission before touching OS Keychain or lets you type passwords directly into the masked UI form.

### 2. 1-Click AI OS Notifications Doctor (macOS · Windows · Linux)
Interactive desktop notifications with **Delete / Ignore / Spam** buttons fail silently on modern OSes for obscure reasons (macOS Sequoia `usernoted` permission cache, Screen Sharing DND, missing `alerter`, Ubuntu 22.04 `notify-send` missing `--action`, Windows Focus Assist).
- Click **Fix with AI** in onboarding or Accounts and BB's agent inspects your real OS notification state, installs helpers with confirmation, opens the exact OS Settings pane, flushes stale caches, and verifies end-to-end delivery with a safe synthetic `bb email toast-test` that never touches real mail.

### 3. Instant AI Thread Summaries in 20+ Languages — With Prompt-Injection Defense
Turn sprawling 20-message conversation chains into a clean, highlighted summary card in one click.
- **20+ Languages:** Choose your preferred summary language in **Accounts → AI Assistant Language** — read foreign-language threads summarized cleanly into your native tongue.
- **Latest-Context Preservation:** On huge threads, truncation always keeps the **newest** messages so recent decisions are never cut off.
- **Built-In Prompt-Injection Defense:** Before an email ever touches the LLM, BB Mail strips HTML comments (`<!-- ... -->`), `<script>`/`<style>` blocks, and visually hidden elements (`display:none`, `visibility:hidden`, `font-size:0`, `opacity:0`), and prefers sanitized visible HTML over raw `text/plain` so invisible smuggled instructions cannot hijack summaries or replies.

### 4. Guided AI Reply Drafting (Human Always in Control)
Reply to complex threads in seconds without leaving the reader:
- Click a tone chip (**Polite yes**, **Polite decline**, **Ask clarifying questions**, **Short & direct**) or type a one-line instruction (*"propose Tuesday 3pm CET and ask for the updated invoice"*).
- The generated draft drops straight into the Reply composer for you to edit or send. **BB Mail never sends emails automatically behind your back.**

### 5. Agent-Ready Archive: Bundled Skill + `bb email --json` CLI
Everything you **Ignore** into Archive (or keep in Inbox/Sent) stays locally indexed in **SQLite FTS5** and accessible to any BB AI agent via the bundled skill ([`skills/email/SKILL.md`](skills/email/SKILL.md)) and `bb email` CLI. Ask your BB agents to find past invoices, summarize all alerts from last week, check unread status, or draft follow-ups — under mandatory safety guardrails (untrusted email content isolation, drafts preferred over direct sends, explicit confirmation before destructive actions).

<table>
  <tr>
    <td><img src="./screenshots/reader-ai.png" alt="Thread reader with AI Summary, clean single-row toolbar, and View menu" /></td>
    <td><img src="./screenshots/accounts.png" alt="Accounts management with 1-click AI Gmail OAuth setup and IMAP/SMTP presets" /></td>
  </tr>
</table>

---

## ⚡ Engineering Know-How — Built for Speed & Cleanliness

Every interaction in BB Mail is engineered to feel instant, rock-solid, and native — with zero spinners blocking triage, zero duplicate ghosts, and zero mobile jank.

### 0ms Optimistic UI + Tombstone Overlay
Archive, Trash, Restore, Move to Inbox, Snooze, Star, Mark Read/Unread, Bulk Triage, and Drag-and-Drop execute at **0 milliseconds** in the UI:
- Instant visual updates and live `total / unread` counter deltas across every folder and mailbox.
- A **tombstone & patch overlay** (`src/ui/optimistic.ts`) protects in-flight actions so a background sync tick can never "resurrect" an email you just archived or deleted.
- Synchronous ref-locks prevent accidental double-triggers or undo races; if the server request ever fails, the UI rolls back cleanly with a clear error message.

### 120fps Direct-DOM `rAF` Spring Physics
Mobile web apps usually feel sluggish because React re-renders on every touch frame or CSS transitions fight finger velocity. BB Mail bypasses React during gestures completely:
- **Card Swipe Triage (`src/ui/swipe-gesture.ts`):** Direct-DOM `requestAnimationFrame` springs, deliberate `50%` midpoint threshold with hysteresis (no accidental triggers while scrolling), OS left-edge back-swipe guard (`<24px`), smooth WAAPI badge pop & row collapse, and instant **Undo**.
- **Native-Feel Bottom Sheets (`src/ui/SwipeToDismissSheetContent.tsx`):** Native `{ passive: false }` touch tracking with pure `rAF` spring velocity glide-out and snap-back — zero CSS transition stutter, zero jump-disappear glitches on iOS Safari.

### Zero-Duplicate Thread Engine
Email clients notoriously break down into duplicated rows, split conversations, and mismatched unread counters. BB Mail enforces strict relational invariants in SQLite (`src/db.ts`):
- **Window-Function Thread Grouping:** All 6 folder lists and search results collapse conversations with `ROW_NUMBER() OVER (PARTITION BY account_id, thread_id)` and roll up thread-level `is_unread`, `is_starred`, and `has_attachments` flags — aligned 1:1 with `COUNT(DISTINCT thread_id)` folder counters.
- **Atomic Thread-Wide Moves:** Archiving, trashing, restoring, snoozing, or bulk-moving expands to the entire thread (`expandThreadMessagesForAction`) so conversations never split half-in-Inbox, half-in-Archive.
- **Protocol Hygiene:** Automatically filters Gmail `DRAFT` / `CHAT` pseudo-messages, deduplicates IMAP messages across folder moves, restores, and `UIDVALIDITY` resets via `(account_id, rfc_message_id)` and `(account_id, imap_uid)` indexes, and runs automatic startup dedup migrations.

### True Phone · Tablet · Desktop Adaptive UX + PhotoSwipe v5 Gallery
BB Mail adapts cleanly to the actual viewport width — whether docked inside BB Desktop or opened from your phone:
- **Phone (`<680px`):** Single-pane stack with native spring bottom sheets, unified scrolling Reader (subject + metadata + attachments + AI summary + full-height email scroll together smoothly), thumb-zone bottom action bar, Compose FAB, mobile bulk **Select All / Deselect All** + **Move to Inbox**, borderless auto-growing Compose & Reply fields with seamless iOS keyboard focus handoff, and smart **fit-to-width HTML scaling** for 600px newsletters.
- **Tablet (`680–959px`):** Balanced 2-pane split with slide-over navigation.
- **Desktop (`>=960px`):** Resizable 3-pane workspace with flicker-free pointer **Drag-and-Drop** triage onto **Inbox**, **Starred**, **Snoozed**, **Archive**, and **Trash**.
- **PhotoSwipe v5 Image Lightbox (`src/ImageLightbox.tsx`):** Full-screen 120fps pinch-to-zoom gallery (`2.5×` double-tap, up to `6×` relative zoom, viewport-fit on open, desktop arrow navigation, zero GPU memory blowups on 12MP photos) with cross-platform **Save / Download** (native iOS Share Sheet `navigator.share({ files })` + instant desktop Blob download).
- **Full Draft Persistence — Including Attachments:** Debounced + `Esc` auto-save persists recipients, subject, body, **and attached files / pasted clipboard images** directly to SQLite (`drafts.attachments_json`), backed by **7-second Undo Send** and automatic draft rescue on delivery failure.

### The Bat!-Style Live Activity Log
No more mystery spinning icons. A slim full-width bottom status bar streams live IMAP/Gmail sync progress, SMTP delivery, HTTP unsubscribe status codes, rule sweeps, and AI runs — click anytime to expand into a full-height searchable, filterable diagnostics console.

---

## 🚀 Quick Install

Install BB Mail in **one command**:

```bash
bb plugin install https://github.com/AnPaKo/bb-mail
```

Or pin the **`v1.0.0`** release tag:

```bash
bb plugin install git:https://github.com/AnPaKo/bb-mail.git@v1.0.0
```

Update anytime to the latest release:

```bash
bb plugin update email
```

Then click **BB Mail** (mail icon) in BB's left sidebar.

---

## 📖 Setup Super-Guide

When you open BB Mail for the first time, the built-in **3-Step Onboarding Wizard** walks you through OS notifications and connecting your first mailboxes. Full reference & troubleshooting also live in **[docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md)**.

### Step 1 — Connect Gmail / Google Workspace (Recommended)

You have two paths — **both use your own private Google Cloud OAuth client**, so your tokens never pass through any third-party server:

#### Path A: 1-Click Automatic Setup with BB AI Agent (Fastest — ~2 min)
1. Open **BB Mail → Accounts → Google OAuth2 Setup** (or Step 3 of the Onboarding Wizard).
2. Enter every Gmail / Google Workspace address you want to connect (e.g. `you@gmail.com, work@company.com`).
3. Click **Send Setup Task to AI Agent**.
4. Follow along as the agent creates your Google Cloud project, enables Gmail API, configures the OAuth Consent Screen, adds all your addresses to **Test Users**, adds scopes, creates the **Desktop app** OAuth Client, saves the credentials straight into BB Mail, and opens the Google approval tab for each account.
5. On *"Google hasn't verified this app"*, click **Advanced → Go to BB Email (unsafe)** (standard for your own private Testing-mode OAuth app) and click **Allow**. Done!

#### Path B: Manual Step-by-Step Setup (~5 min)
1. Follow the built-in **Step-by-Step Manual Guide** inside **Accounts** or **[docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md)**:
   - Create a Google Cloud Project → Enable **Gmail API** → Configure **OAuth Consent Screen** (**External**) → Fill **Branding** links + Authorized domain (`github.com`) → Click **Publish app** (**In production** — no Google verification needed under 100 users, permanently disables 7-day token expiry!) → Add scopes `https://mail.google.com/` and `https://www.googleapis.com/auth/gmail.settings.basic` → Create a **Desktop app** OAuth Client → Download JSON.
2. Upload or paste `client_secret_*.json` in **Accounts → Google OAuth2 Setup** and click **Save OAuth Credentials**.
3. Click **Connect Gmail** and repeat for as many Gmail / Workspace mailboxes as you want.

> **Never deal with 7-day expiry:** Publishing your personal OAuth app to **In production** (up to 100 users, no verification review required) disables Google's 7-day Testing-mode refresh token expiration permanently. If a token is ever revoked, BB Mail immediately alerts you with an in-app banner and OS notification.

### Step 2 — Connect Any IMAP / SMTP Mailbox (No Google Cloud Needed)

Open **BB Mail → Accounts → Connect Any Mailbox (IMAP + SMTP)** (or use the **Safe-Mode AI Onboarding Agent**), pick a preset, and enter your email + App Password:

| Provider | IMAP Host / Port | SMTP Host / Port | App Password Location |
|---|---|---|---|
| **Gmail (App Password)** | `imap.gmail.com:993` (SSL) | `smtp.gmail.com:465` (SSL) | Google Account → Security → 2-Step Verification → App passwords |
| **iCloud Mail** | `imap.mail.me.com:993` (SSL) | `smtp.mail.me.com:587` (STARTTLS) | `appleid.apple.com` → Sign-In & Security → App-Specific Passwords |
| **Fastmail** | `imap.fastmail.com:993` (SSL) | `smtp.fastmail.com:465` (SSL) | Settings → Privacy & Security → App passwords |
| **Zoho Mail** | `imap.zoho.com:993` (SSL) | `smtp.zoho.com:465` (SSL) | Zoho Accounts → Security → App Passwords |
| **Yandex Mail** | `imap.yandex.ru:993` (SSL) | `smtp.yandex.ru:465` (SSL) | Yandex ID → Security → App passwords (enable IMAP in settings) |
| **Mail.ru** | `imap.mail.ru:993` (SSL) | `smtp.mail.ru:465` (SSL) | Mail.ru ID → Security → Passwords for external apps |
| **Proton Mail Bridge** | `127.0.0.1:1143` (STARTTLS) | `127.0.0.1:1025` (STARTTLS) | Copy password from local Proton Mail Bridge app |
| **Custom Server** | Any host / port (SSL or STARTTLS) | Any host / port (SSL or STARTTLS) | Your mail provider's IMAP/SMTP credentials |

*(Note: Microsoft retired basic password auth for modern Outlook.com / Microsoft 365 IMAP.)*

### Step 3 — Enable Interactive OS Notifications

Get instant native alerts with background **Delete / Ignore / Spam** buttons and click-to-open straight to the message:

- **Windows 10/11:** Works automatically via native **WinRT Toast** (`duration="long"`) and a user-level `HKCU` `bb-email://` protocol handler — no admin rights needed.
- **macOS (Sonoma / Sequoia):** Native Notification Center works out of the box; install `alerter` (`brew install vjeantet/tap/alerter`, or 1-click inside **BB Mail → Accounts**) for interactive **Delete / Ignore / Spam** buttons. In *System Settings → Notifications → Terminal (or alerter)*, enable **Allow Notifications + Alerts** (and if you use Screen Sharing, enable *Allow notifications when mirroring or sharing*).
- **Ubuntu / Linux:** Interactive buttons work out of the box on **Ubuntu 24.04+** (`notify-send --action`) and **Ubuntu 22.04** (automatic `org.freedesktop.Notifications` D-Bus fallback via `python3-gi`). On minimal distros: `sudo apt install libnotify-bin python3-gi libsecret-tools`.

Test your notifications safely anytime without touching real emails:

```bash
bb email toast-test
```

### Step 4 — Tune Your Workspace
- **AI Assistant Language:** Pick from 20+ languages in **Accounts** for thread summaries.
- **Per-Account Controls:** Independent sync intervals (`1m / 3m / 5m / 15m / 30m / 1h / Manual`), per-mailbox notification toggle, and per-mailbox email signatures.
- **Reader View Options (`View ▾`):** Toggle Dark/Light email canvas, switch to **Plain text view** (zero remote images), inspect/download **Raw source (.eml)**, trigger standalone **Unsubscribe**, or **Open in Gmail**.

---

## 🧭 Core Features & Workflow

- **Complete Folder System:** **Inbox**, **Starred**, **Snoozed** (quick presets + auto-wake reminders), **Sent**, **Drafts** (with attachment badges), **Archive**, and **Trash** (with Empty Trash) — with exact `total / unread` thread counters everywhere.
- **Instant Local + Server Search:** Sub-millisecond local **SQLite FTS5** full-text search across subject, sender, recipients, and body, plus full-history **Gmail server search** when you need older mail.
- **Fast Composing & Replying:** Inline **Reply / Reply All / Forward** (honoring `Reply-To`, quoted history, smart greeting + middle-line cursor placement) and full **Compose** pane with CC/BCC, file attachments, clipboard image paste, auto-saved drafts with attachments, and **7-second Undo Send**.
- **Bulk Triage Everywhere:** `Shift+Click` range selection on desktop, checkbox **Select All / Deselect All** on mobile, bulk Archive / Trash / Star / Snooze / Read / Unread / **Move to Inbox**, and pointer Drag-and-Drop onto sidebar folders.
- **Raw `.eml` Inspector:** Open **View → Raw source (.eml)** on any message to inspect headers, copy, or download the full RFC 2822 message source.

### ⌨️ Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `J` / `↓` and `K` / `↑` | Next / previous email |
| `S` | Toggle Starred |
| `E` | Archive thread |
| `U` | Ignore + create default auto-filter |
| `!` | Purge Spam + unsubscribe + create default auto-filter |
| `Delete` / `Backspace` / `#` | Move thread to Trash (automatically clears star) |
| `Z` | Undo last triage action |
| `R` | Sync all mailboxes now |
| `Ctrl+Enter` / `Cmd+Enter` | Send reply or new email |
| `Esc` | Close active overlay / menu, or save open reply/compose to Drafts |
| `Shift+Click` | Range-select emails for bulk actions or drag-and-drop |

---

## 🤖 CLI & Agent Integration

BB Mail exposes a full CLI (`bb email`) and bundled agent skill (`skills/email/SKILL.md`):

```bash
bb email status [--json]                                               # Connected mailboxes, sync state, unread counts
bb email sync [--json]                                                 # Immediate incremental sync across all mailboxes
bb email list [--folder inbox|important|snoozed|sent|archive|trash] [--limit 20] [--json]
bb email search <query> [--limit 20] [--json]                          # Search local SQLite FTS5 index
bb email read <messageId> [--json]                                     # Read a message without marking it read
bb email toast-test                                                    # Send a safe demo interactive OS notification
```

---

## 🔒 Local-First Security Architecture

- **Zero Cloud Relay & Zero Telemetry:** BB Mail talks directly from your machine to Google's Gmail API and your IMAP/SMTP servers. No proxy servers, no analytics, no data leaving your device.
- **OS-Keyring-Wrapped AES-256-GCM Encryption:** A random 256-bit master key is wrapped by **macOS Keychain** (`security -i` with per-install namespace), **Windows DPAPI**, or **Linux `secret-tool`**, passed strictly via stdin (never CLI arguments). All OAuth tokens and IMAP/SMTP passwords live encrypted inside local SQLite. If an OS keyring is unavailable at first launch, the plugin opportunistically upgrades on next startup and displays a clear status banner in **Accounts**.
- **Sandboxed HTML Viewer (`DOMPurify` + CSP):** Every HTML email is sanitized with `DOMPurify` (stripping `<script>`, `<iframe>`, `<form>`, `<object>`, `<svg>`, `<video>`, `<audio>`, inline event handlers, and CSS `url(...)`/`@import` exfiltration) and rendered inside a script-free sandboxed `iframe` with `default-src 'none'` CSP, path-scoped attachment loading, and enforced `rel="noopener noreferrer"`. *(Switch to **View → Plain text view** anytime to inspect untrusted emails without loading external `https://` images.)*
- **AI Prompt-Injection Defense:** Strips hidden HTML comments, hidden CSS blocks (`display:none`, `visibility:hidden`, `font-size:0`, `opacity:0`), and multipart `text/plain` smuggling before threads reach the AI runtime.
- **Replay-Proof OS Notification Callbacks:** Interactive toast buttons (`Delete / Ignore / Spam`) are signed with HMAC-SHA256 tokens whose single-use nonces are persisted in SQLite (`used_nonces`) and validated on loopback-only HTTP endpoints.
- **DNS-Pinned SSRF Guard:** RFC 8058 one-click unsubscribe POSTs require `https://`, reject private/loopback/CGNAT/RFC 6890 IPv4 & IPv6 addresses, and pin the resolved public IP into the TLS socket (preserving SNI) to prevent DNS-rebinding TOCTOU attacks.

---

## 🧱 Architecture

```text
app.tsx (React 19 UI + BB NavPanel + Optimistic Overlay + Shortcuts)
├── src/ui/
│   ├── ReaderPane.tsx                 Single-row toolbar, AI summary/reply, threads & attachments
│   ├── ComposePane.tsx                Full-pane composer, CC/BCC, clipboard paste, draft attachments
│   ├── MessageCard.tsx                Memoized thread card with drag-and-drop & 120fps swipe triage
│   ├── OnboardingWizard.tsx           3-step first-run wizard (OS notifications + AI mailbox setup)
│   ├── AccountsView.tsx               Account management, AI language, signatures, sync intervals
│   ├── ConnectMailboxesCard.tsx       Gmail OAuth2 (AI + JSON upload) & IMAP/SMTP presets
│   ├── DraftsView.tsx                 Saved drafts list with attachment indicators
│   ├── RulesView.tsx                  Server-side Gmail & local IMAP auto-filter manager
│   ├── SidebarNav.tsx                 Unified folders, per-mailbox counters & drop targets
│   ├── SwipeToDismissSheetContent.tsx Native rAF spring-physics mobile bottom sheet
│   ├── optimistic.ts                  0ms optimistic tombstone/patch state overlay & rollback
│   ├── swipe-gesture.ts               Direct-DOM spring physics & midpoint hysteresis engine
│   ├── gmail-prompt.ts                AI agent runbooks (Gmail OAuth, Safe-Mode IMAP, Notifications)
│   └── Modals.tsx                     Accessible Radix dialogs (Raw .eml, Snooze, Confirm)
├── src/EmailHtmlViewer.tsx            DOMPurify sanitizer + sandboxed iframe + fit-to-width scaling
├── src/ImageLightbox.tsx              PhotoSwipe v5 full-screen zoom gallery + native Save/Share
├── src/ActivityLogBar.tsx             Slim live status bar + full-height searchable telemetry viewer
└── src/rpc-contract.ts                Shared Zod RPC schema contract

server.ts (BB Plugin Host Daemon — RPC, HTTP, CLI, Background Sync)
├── src/db.ts                          SQLite (WAL + FTS5 + thread grouping + draft attachments)
├── src/crypto.ts                      AES-256-GCM + OS keyring wrapping (DPAPI / Keychain / secret-tool)
├── src/gmail.ts                       Gmail REST API, PKCE OAuth loopback, History sync, RFC 2047/2231
├── src/imap-smtp.ts                   ImapFlow + Nodemailer chunked sync, RFC Message-ID dedup, STARTTLS
├── src/rules.ts                       Ignore/Spam automation, undo log, DNS-pinned RFC 8058 unsubscribe
├── src/rule-matcher.ts                Core-subject extractor, 2FA guard, Gmail query sanitizer, SSRF guard
├── src/notifications.ts               Windows WinRT / macOS / Linux notifications + SQLite HMAC nonces
├── src/ai-helper.ts                   Isolated BB agent runner with prompt-injection HTML sanitization
├── src/provider-detect.ts             Email provider & DNS MX/SRV auto-detection
├── src/cli.ts                         `bb email` CLI commands (`--json` ready)
└── src/activity-log.ts                Ring-buffered real-time activity telemetry stream
```

---

## 🛠️ Development & Verification

```bash
git clone https://github.com/AnPaKo/bb-mail.git
cd bb-mail
npm install --legacy-peer-deps
npm run check          # runs typecheck, eslint, dependency-cruiser, knip, and vitest (52+ tests)
bb plugin install .
```

Reload after source changes:

```bash
bb plugin reload email
```

---

## 🐛 Bugs, Ideas & Contributing

Found a bug, edge case with your mail provider, or want to suggest a feature?
👉 **[Open an Issue on GitHub](https://github.com/AnPaKo/bb-mail/issues)** — we actively monitor issues and ship fixes quickly!

Pull requests are welcome too. Before opening a PR, please ensure `npm run check` passes cleanly (`typecheck`, `lint`, `depcruise`, `knip`, and `test`) and never commit real email addresses, private data, or credentials in fixtures or screenshots.

---

## License

MIT © 2026 [Anton Kochetkov](https://github.com/AnPaKo)
