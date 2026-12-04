**BB Mail** — a light, powerful, local-first AI email client built directly into BB for all your Gmail / Google Workspace and IMAP/SMTP mailboxes.

## Turn inbox chaos into a real-time VIP radar in 5 minutes

- **One-Click `Ignore` & `Spam` Auto-Filtering** — spend 5–30 minutes clicking **Ignore** or **Spam** (in the app or straight from interactive OS notifications) and from then on **only truly important emails interrupt you the exact second they arrive**.
  - **`Spam`** creates a smart auto-filter, runs DNS-pinned RFC 8058 one-click unsubscribe, sweeps matching copies, and purges spam cleanly (without triggering Google Workspace spam-spike alerts) so it never returns.
  - **`Ignore`** automatically routes recurring alerts, Jira tickets, GitHub notifications, receipts, and newsletters straight into your **local SQLite Archive** — never lost, ready for **you or your BB AI agents** to search and analyze anytime later.
  - Extracts the core semantic pattern of automated subjects (`[FIRING:1]`, `[JIRA]`, `[GitHub]`), protects 2FA/OTP codes from broad rules, and installs real server-side Gmail filters & local IMAP rules.

## Unique AI superpowers

- **1-Click AI Onboarding (Gmail OAuth2 & IMAP/SMTP)** — hand off the entire 6-step Google Cloud OAuth setup (or safe-mode IMAP/SMTP auto-detection) to a BB AI agent, pausing only for your sign-in or Allow click.
- **1-Click AI OS Notifications Doctor** — diagnoses OS-level notification blockers across macOS (`alerter` / `usernoted`), Windows (WinRT Toast), and Ubuntu/Linux (`notify-send` / D-Bus), installs helpers, and verifies delivery safely.
- **AI Thread Summaries (20+ Languages) & Guided AI Replies** — distill long threads into highlighted summary cards with built-in prompt-injection defense, or draft contextual replies with tone chips and custom prompts (always reviewed by you before sending).
- **Agent-Ready Archive + `bb email --json` CLI** — bundled skill lets any BB AI agent inspect status, sync, search your local SQLite FTS5 archive, or read threads safely on demand.

## Engineered for speed & cleanliness

- **0ms Optimistic UI + 120fps Spring Physics** — instant Archive, Trash, Restore, Snooze, Star, Bulk Move-to-Inbox, and Drag-and-Drop with tombstone reconciliation, rollback on error, and silky native-feel mobile card swipes and spring bottom sheets.
- **Zero-Duplicate Thread Engine** — SQLite window-function thread collapsing across all 6 folders & search, atomic thread-wide moves, Gmail `DRAFT`/`CHAT` filtering, and IMAP `rfc_message_id` deduplication.
- **Adaptive Phone / Tablet / Desktop UX + PhotoSwipe v5 Gallery** — full-screen pinch-to-zoom image viewer with native iOS Share/Save & desktop Blob download, fit-to-width newsletter scaling, raw `.eml` inspector, The Bat!-style Live Activity Log, and full Draft persistence including attachments + 7s Undo Send.
- **Local-First Security** — zero cloud relay; OS-keyring-wrapped AES-256-GCM encryption (Keychain / DPAPI / `secret-tool`), `DOMPurify` + sandboxed `iframe` HTML viewer, HMAC-SHA256 replay-proof notification callbacks, and RFC 6890 DNS-pinned SSRF protection.
