import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { formatFullDate, formatSize } from "./format.js";
import { CodeGlyph, SparklesGlyph } from "./glyphs.js";

interface GmailConfirmDialogProps {
  config: { emails: string[]; startFresh: boolean } | null;
  onClose: () => void;
  onConfirm: (config: { emails: string[]; startFresh: boolean }) => void;
}

export const GmailConfirmDialog = ({
  config,
  onClose,
  onConfirm,
}: GmailConfirmDialogProps) => (
  <Dialog open={Boolean(config)} onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="max-w-lg">
      {config && (
        <>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <SparklesGlyph className="size-4 text-sky-400" />
              Review what the AI Agent will set up for you
            </DialogTitle>
            <DialogDescription className="text-xs">
              Before handing this task to a BB AI agent, review the exact
              actions it will perform in your own Google Cloud account:
            </DialogDescription>
          </DialogHeader>

          <ul className="space-y-2 rounded-md border border-border bg-muted/25 p-3.5 text-xs leading-relaxed text-foreground">
            {config.startFresh ? (
              <>
                <li>
                  <strong>1. Create a free personal Google Cloud project</strong>{" "}
                  (<code>BB Email</code>) under your Google account (no billing
                  required).
                </li>
                <li>
                  <strong>2. Enable Gmail API</strong> inside that project.
                </li>
                <li>
                  <strong>3. Configure a private OAuth Consent Screen</strong>{" "}
                  (<code>External</code>, <code>Testing</code> mode) and add{" "}
                  {config.emails.length > 0 ? (
                    <strong>{config.emails.join(", ")}</strong>
                  ) : (
                    "your Gmail address(es)"
                  )}{" "}
                  to <strong>Test Users</strong>.
                </li>
                <li>
                  <strong>4. Add Gmail API scopes:</strong>{" "}
                  <code className="rounded bg-muted px-1">
                    https://mail.google.com/
                  </code>{" "}
                  and{" "}
                  <code className="rounded bg-muted px-1">
                    gmail.settings.basic
                  </code>
                  .
                </li>
                <li>
                  <strong>5. Create a Desktop OAuth Client</strong> and save its
                  credentials encrypted locally inside BB Email.
                </li>
              </>
            ) : (
              <li>
                <strong>1. Add new mailbox(es) to Test Users</strong> in your
                existing Google Cloud OAuth project:{" "}
                {config.emails.length > 0 ? (
                  <strong>{config.emails.join(", ")}</strong>
                ) : (
                  "the Gmail address(es) you provide"
                )}
                .
              </li>
            )}
            <li>
              <strong>
                {config.startFresh ? "6." : "2."} Open Google Sign-In for your
                approval:
              </strong>{" "}
              You personally pick your account and approve access. On{" "}
              <em>&ldquo;Google hasn&apos;t verified this app&rdquo;</em>, click{" "}
              <strong>Advanced → Go to BB Email (unsafe)</strong>.
            </li>
          </ul>

          <div className="rounded-md border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-[11px] leading-relaxed text-sky-900 dark:text-sky-200">
            All OAuth tokens stay strictly on your device. Note: Google expires
            External Testing-mode tokens every 7 days; reconnecting takes 5
            seconds.
          </div>

          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              onClick={onClose}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => onConfirm(config)}
            >
              <SparklesGlyph className="size-3.5" />
              I Understand — Start AI Setup
            </Button>
          </DialogFooter>
        </>
      )}
    </DialogContent>
  </Dialog>
);

interface SnoozeDropDialogProps {
  ids: string[] | null;
  presets: Array<{ label: string; untilMs: number }>;
  onClose: () => void;
  onConfirm: (untilMs: number) => void;
}

export const SnoozeDropDialog = ({
  ids,
  presets,
  onClose,
  onConfirm,
}: SnoozeDropDialogProps) => (
  <Dialog open={Boolean(ids)} onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="max-w-sm">
      {ids && (
        <>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5 text-sm">
              <Icon name="Clock" className="size-4 text-primary" />
              Snooze{" "}
              {ids.length === 1 ? "1 message" : `${ids.length} messages`}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Choose when to bring it back to Inbox:
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => onConfirm(p.untilMs)}
                className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
              >
                <span>{p.label}</span>
                <span className="text-[11px] font-normal text-muted-foreground">
                  {formatFullDate(p.untilMs)}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </DialogContent>
  </Dialog>
);

interface RawSourceDialogProps {
  modal: { filename: string; raw: string; size: number } | null;
  wrap: boolean;
  copied: boolean;
  onToggleWrap: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onClose: () => void;
}

export const RawSourceDialog = ({
  modal,
  wrap,
  copied,
  onToggleWrap,
  onCopy,
  onDownload,
  onClose,
}: RawSourceDialogProps) => (
  <Dialog open={Boolean(modal)} onOpenChange={(open) => !open && onClose()}>
    <DialogContent
      hideCloseButton
      className="flex h-[82dvh] w-full flex-col gap-0 overflow-hidden p-0 md:h-[88vh] md:w-[92vw] md:max-w-5xl"
    >
      {modal && (
        <>
          <div className="flex shrink-0 flex-col gap-2 border-b border-border bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <div className="flex min-w-0 items-center justify-between gap-2 sm:flex-1">
              <DialogTitle className="flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold">
                <CodeGlyph className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">Raw Source — {modal.filename}</span>
                <span className="shrink-0 font-normal text-muted-foreground">
                  ({formatSize(modal.size)})
                </span>
              </DialogTitle>
              <button
                type="button"
                onClick={onClose}
                title="Close (Esc)"
                aria-label="Close raw source"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:hidden"
              >
                ✕
              </button>
            </div>
            <DialogDescription className="sr-only">
              Raw RFC 2822 email message source
            </DialogDescription>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={wrap ? "secondary" : "ghost"}
                onClick={onToggleWrap}
                className="h-8 px-2.5 text-xs sm:h-7"
              >
                Wrap
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={onCopy}
                className="h-8 px-2.5 text-xs sm:h-7"
              >
                {copied ? "Copied ✓" : "Copy"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={onDownload}
                className="h-8 px-2.5 text-xs sm:h-7"
              >
                Download .eml
              </Button>
              <button
                type="button"
                onClick={onClose}
                title="Close (Esc)"
                aria-label="Close raw source"
                className="ml-1 hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:flex"
              >
                ✕
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto bg-background p-4">
            <pre
              className={cn(
                "select-text font-mono text-xs leading-relaxed text-foreground",
                wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre",
              )}
            >
              {modal.raw}
            </pre>
          </div>
        </>
      )}
    </DialogContent>
  </Dialog>
);

export interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
}

interface ConfirmActionDialogProps {
  state: ConfirmDialogState | null;
  onClose: () => void;
}

export const ConfirmActionDialog = ({
  state,
  onClose,
}: ConfirmActionDialogProps) => (
  <Dialog open={Boolean(state)} onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="max-w-md">
      {state && (
        <>
          <DialogHeader>
            <DialogTitle className="text-sm">{state.title}</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {state.description}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant={state.destructive ? "destructive" : "default"}
              className="text-xs"
              onClick={() => {
                const fn = state.onConfirm;
                onClose();
                fn();
              }}
            >
              {state.confirmLabel}
            </Button>
          </DialogFooter>
        </>
      )}
    </DialogContent>
  </Dialog>
);
