import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type TouchEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import type { LightboxImage } from "../ImageLightbox.js";
import type { AccountDto } from "../rpc-contract.js";
import { AttachmentStrip } from "./AttachmentStrip.js";
import {
  isMacPlatform,
  readFilesAsAttachments,
  type AttachmentPreviewTarget,
  type LocalAttachment,
  type PendingSendPayload,
} from "./format.js";
import { ArrowLeftGlyph, ComposeGlyph, SendGlyph } from "./glyphs.js";
import { useAutoGrowTextarea } from "./use-autogrow-textarea.js";

export interface ComposeInitialState {
  key: number;
  draftId: string | null;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  attachments: LocalAttachment[];
  replyToMessageId: string | null;
}

export interface ComposePaneHandle {
  saveAndClose: () => Promise<void>;
}

interface ComposePaneProps {
  isCompact?: boolean;
  initial: ComposeInitialState;
  accounts: AccountDto[];
  getSignatureBlock: (accountId: string) => string;
  onAutoSaveDraft: (draft: {
    id?: string;
    accountId: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    text: string;
    attachments: LocalAttachment[];
    replyToMessageId: string | null;
  }) => Promise<string | null>;
  onCloseSaved: (saved: boolean) => void;
  onDiscard: () => void;
  onConfirmDiscard: (onConfirmed: () => void) => void;
  onQueueSend: (payload: Omit<PendingSendPayload, "id" | "secondsLeft">) => void;
  onOpenLightbox?: (images: LightboxImage[], index: number) => void;
  onPreviewAttachment?: (target: AttachmentPreviewTarget) => void;
  onError: (msg: string) => void;
}

export const ComposePane = forwardRef<ComposePaneHandle, ComposePaneProps>(
  (
    {
      isCompact = false,
      initial,
      accounts,
      getSignatureBlock,
      onAutoSaveDraft,
      onCloseSaved,
      onDiscard,
      onConfirmDiscard,
      onQueueSend,
      onOpenLightbox,
      onPreviewAttachment,
      onError,
    },
    ref,
  ) => {
    const [draftId, setDraftId] = useState<string | null>(initial.draftId);
    const [accountId, setAccountId] = useState(initial.accountId);
    const [to, setTo] = useState(initial.to);
    const [cc, setCc] = useState(initial.cc);
    const [bcc, setBcc] = useState(initial.bcc);
    const [showCcBccMobile, setShowCcBccMobile] = useState(
      Boolean(initial.cc || initial.bcc),
    );
    const [showBcc, setShowBcc] = useState(Boolean(initial.bcc));
    const effectiveShowCcBccMobile =
      showCcBccMobile || cc.trim() !== "" || bcc.trim() !== "";
    const effectiveShowBcc = showBcc || bcc.trim() !== "";
    const [subject, setSubject] = useState(initial.subject);
    const [text, setText] = useState(initial.text);
    const [attachments, setAttachments] = useState<LocalAttachment[]>(
      initial.attachments,
    );
    const [replyToId] = useState<string | null>(initial.replyToMessageId);
    const [autoSaveStatus, setAutoSaveStatus] = useState<
      "idle" | "saving" | "saved"
    >("idle");
    const compactTextareaRef = useRef<HTMLTextAreaElement | null>(null);
    const touchTapStartRef = useRef<{ x: number; y: number } | null>(null);

    // Seamless iOS focus handoff: when transitioning directly from another input/textarea
    // (e.g. Subject -> Write your message), focus synchronously on touchend with
    // preventDefault() so focusout receives relatedTarget = nextEl instead of null,
    // preventing BB's mobile shell from dropping keyboard height for 1 frame.
    const handleSeamlessTouchStart = (
      e: TouchEvent<HTMLElement>,
    ) => {
      if (e.touches.length !== 1) {
        touchTapStartRef.current = null;
        return;
      }
      const t = e.touches[0]!;
      touchTapStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleSeamlessTouchEnd = (
      e: TouchEvent<HTMLElement>,
      targetEl: HTMLElement | null,
    ) => {
      const start = touchTapStartRef.current;
      touchTapStartRef.current = null;
      if (!start || !targetEl || e.changedTouches.length !== 1) return;
      const t = e.changedTouches[0]!;
      if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) return;
      const active = document.activeElement;
      if (active === targetEl) return;
      const activeIsEditable =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement;
      if (!activeIsEditable) return;
      e.preventDefault();
      targetEl.focus({ preventScroll: true });
    };

    useAutoGrowTextarea(compactTextareaRef, text, isCompact, 96);

    const closingRef = useRef(false);
    const inFlightSaveRef = useRef<Promise<string | null> | null>(null);
    const fingerprintAttachments = (list: LocalAttachment[]): string =>
      list
        .map((a) => `${a.filename}:${a.size}:${a.contentBase64.slice(0, 32)}`)
        .join(",");
    const initialFingerprint = `${initial.accountId}|${initial.to}|${initial.cc}|${initial.bcc}|${initial.subject}|${initial.text}|${fingerprintAttachments(initial.attachments)}`;
    const lastSavedSigRef = useRef<string>(
      initial.draftId ? initialFingerprint : "",
    );
    const sendShortcut = useMemo(
      () => (isMacPlatform() ? "⌘+Enter" : "Ctrl+Enter"),
      [],
    );

    const sendableAccounts = useMemo(
      () => accounts.filter((a) => a.canSend),
      [accounts],
    );

    const hasMeaningfulContent = useCallback((): boolean => {
      const accId = accountId || sendableAccounts[0]?.id || "";
      const sigOnly = getSignatureBlock(accId).trim();
      return (
        to.trim() !== "" ||
        cc.trim() !== "" ||
        bcc.trim() !== "" ||
        subject.trim() !== "" ||
        (text.trim() !== "" && text.trim() !== sigOnly) ||
        attachments.length > 0
      );
    }, [
      accountId,
      sendableAccounts,
      getSignatureBlock,
      to,
      cc,
      bcc,
      subject,
      text,
      attachments.length,
    ]);

    const draftFingerprint = `${accountId}|${to}|${cc}|${bcc}|${subject}|${text}|${fingerprintAttachments(attachments)}`;

    // 2-second debounced auto-save draft while typing
    useEffect(() => {
      if (closingRef.current) return;
      if (!hasMeaningfulContent()) return;
      const accId = accountId || sendableAccounts[0]?.id || "";
      if (!accId) return;
      if (draftFingerprint === lastSavedSigRef.current) return;

      const timer = window.setTimeout(() => {
        if (closingRef.current) return;
        setAutoSaveStatus("saving");
        const p = onAutoSaveDraft({
          ...(draftId ? { id: draftId } : {}),
          accountId: accId,
          to: to.trim(),
          cc: cc.trim(),
          bcc: bcc.trim(),
          subject: subject.trim(),
          text,
          attachments,
          replyToMessageId: replyToId,
        })
          .then((savedId) => {
            if (!closingRef.current) {
              if (savedId) setDraftId(savedId);
              lastSavedSigRef.current = draftFingerprint;
              setAutoSaveStatus("saved");
            }
            return savedId;
          })
          .catch(() => {
            if (!closingRef.current) setAutoSaveStatus("idle");
            return null;
          })
          .finally(() => {
            if (inFlightSaveRef.current === p) inFlightSaveRef.current = null;
          });
        inFlightSaveRef.current = p;
      }, 2000);
      return () => window.clearTimeout(timer);
    }, [
      draftFingerprint,
      draftId,
      accountId,
      sendableAccounts,
      to,
      cc,
      bcc,
      subject,
      text,
      attachments,
      replyToId,
      hasMeaningfulContent,
      onAutoSaveDraft,
    ]);

    const saveAndClose = useCallback(async () => {
      if (closingRef.current) return;
      closingRef.current = true;
      const inFlightId = inFlightSaveRef.current
        ? await inFlightSaveRef.current
        : null;
      const effectiveDraftId = inFlightId ?? draftId;
      const accId = accountId || sendableAccounts[0]?.id || "";
      const shouldSave = hasMeaningfulContent() && Boolean(accId);
      const changedSinceSave = draftFingerprint !== lastSavedSigRef.current;
      if (shouldSave && changedSinceSave) {
        try {
          await onAutoSaveDraft({
            ...(effectiveDraftId ? { id: effectiveDraftId } : {}),
            accountId: accId,
            to: to.trim(),
            cc: cc.trim(),
            bcc: bcc.trim(),
            subject: subject.trim(),
            text,
            attachments,
            replyToMessageId: replyToId,
          });
        } catch (e) {
          onError(`Failed to save draft: ${String(e)}`);
        }
      }
      onCloseSaved(shouldSave && changedSinceSave);
    }, [
      accountId,
      sendableAccounts,
      hasMeaningfulContent,
      draftFingerprint,
      draftId,
      to,
      cc,
      bcc,
      subject,
      text,
      attachments,
      replyToId,
      onAutoSaveDraft,
      onError,
      onCloseSaved,
    ]);

    useImperativeHandle(ref, () => ({ saveAndClose }), [saveAndClose]);

    const handleSend = async () => {
      if (closingRef.current) return;
      if (!accountId || to.trim().length < 3 || !subject.trim() || !text.trim()) return;
      closingRef.current = true;
      const inFlightId = inFlightSaveRef.current
        ? await inFlightSaveRef.current
        : null;
      const effectiveDraftId = inFlightId ?? draftId;
      onQueueSend({
        accountId,
        to: to.trim(),
        cc: cc.trim(),
        bcc: bcc.trim(),
        subject: subject.trim(),
        text: text.trim(),
        ...(replyToId ? { replyToMessageId: replyToId } : {}),
        ...(effectiveDraftId ? { draftId: effectiveDraftId } : {}),
        attachments,
      });
    };

    const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(e.target.files ?? []);
      e.target.value = "";
      if (picked.length === 0) return;
      try {
        const added = await readFilesAsAttachments(picked);
        setAttachments((prev) => {
          if (prev.length + added.length > 10) {
            onError("Maximum 10 attachments per email.");
            return [...prev, ...added].slice(0, 10);
          }
          return [...prev, ...added];
        });
      } catch (err) {
        onError(String(err));
      }
    };

    const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length === 0) return;
      e.preventDefault();
      try {
        const added = await readFilesAsAttachments(imageFiles);
        setAttachments((prev) => [...prev, ...added]);
      } catch (err) {
        onError(String(err));
      }
    };

    const handleDiscardClick = () => {
      if (!hasMeaningfulContent()) {
        closingRef.current = true;
        onDiscard();
        return;
      }
      onConfirmDiscard(() => {
        closingRef.current = true;
        onDiscard();
      });
    };

    const canSubmit =
      Boolean(accountId) &&
      to.trim().length >= 3 &&
      Boolean(subject.trim()) &&
      Boolean(text.trim());

    if (isCompact) {
      return (
        <div
          data-compose-pane="true"
          data-compose-compact="true"
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
        >
          {/* Sticky top bar: Send is ALWAYS visible above the virtual keyboard */}
          <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-2 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void saveAndClose()}
                aria-label="Save draft and close"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
              >
                <ArrowLeftGlyph className="size-5" />
              </button>
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold leading-tight text-foreground">
                  {draftId ? "Edit Draft" : "New Message"}
                </h3>
                {autoSaveStatus === "saving" && (
                  <span className="block text-[11px] leading-tight text-muted-foreground">
                    Saving draft…
                  </span>
                )}
                {autoSaveStatus === "saved" && (
                  <span className="block text-[11px] leading-tight text-emerald-600 dark:text-emerald-400">
                    Draft saved
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <label
                aria-label="Attach file"
                className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Icon name="Paperclip" className="size-4.5" />
                {attachments.length > 0 && (
                  <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">
                    {attachments.length}
                  </span>
                )}
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFileChange(e)}
                />
              </label>
              <Button
                size="sm"
                disabled={!canSubmit}
                onClick={() => void handleSend()}
                className="h-9 gap-1.5 px-3.5 text-sm font-medium"
              >
                <SendGlyph className="size-3.5" />
                Send
              </Button>
            </div>
          </div>

          {/* Scrollable form body with 16px inputs (BB shell already owns bottom safe-area) */}
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 py-2.5 pb-12">
            <select
              value={accountId}
              aria-label="From account"
              onChange={(e) => {
                const prevSig = getSignatureBlock(accountId);
                const nextId = e.target.value;
                const nextSig = getSignatureBlock(nextId);
                setAccountId(nextId);
                if (!text.trim() || text.trim() === prevSig.trim()) {
                  setText(nextSig);
                } else if (prevSig && text.endsWith(prevSig)) {
                  setText(
                    text.slice(0, text.length - prevSig.length) + nextSig,
                  );
                }
              }}
              className="h-10 w-full shrink-0 rounded-md border border-border bg-card px-3 text-base text-foreground"
            >
              {sendableAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  From: {a.email}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1.5">
              <Input
                type="email"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                onTouchStart={handleSeamlessTouchStart}
                onTouchEnd={(e) => handleSeamlessTouchEnd(e, e.currentTarget)}
                placeholder="To (email)"
                className="h-10 min-w-0 flex-1 text-base"
                autoFocus={!to}
              />
              {!effectiveShowCcBccMobile && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-10 shrink-0 px-2.5 text-xs text-muted-foreground"
                  onClick={() => setShowCcBccMobile(true)}
                >
                  +CC/BCC
                </Button>
              )}
            </div>

            {effectiveShowCcBccMobile && (
              <>
                <Input
                  type="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                  onTouchStart={handleSeamlessTouchStart}
                  onTouchEnd={(e) => handleSeamlessTouchEnd(e, e.currentTarget)}
                  placeholder="CC (comma-separated, optional)"
                  className="h-10 shrink-0 text-base"
                />
                <Input
                  type="email"
                  inputMode="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={bcc}
                  onChange={(e) => setBcc(e.target.value)}
                  onTouchStart={handleSeamlessTouchStart}
                  onTouchEnd={(e) => handleSeamlessTouchEnd(e, e.currentTarget)}
                  placeholder="BCC (comma-separated, optional)"
                  className="h-10 shrink-0 text-base"
                />
              </>
            )}

            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onTouchStart={handleSeamlessTouchStart}
              onTouchEnd={(e) => handleSeamlessTouchEnd(e, e.currentTarget)}
              placeholder="Subject"
              className="h-10 shrink-0 text-base"
            />

            <AttachmentStrip
              attachments={attachments}
              compact
              onRemove={(idx) =>
                setAttachments((p) => p.filter((_, i) => i !== idx))
              }
              onPreviewImages={onOpenLightbox}
              onPreviewAttachment={onPreviewAttachment}
            />

            <div
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  e.preventDefault();
                }
              }}
              onTouchStart={handleSeamlessTouchStart}
              onTouchEnd={(e) => {
                if (e.target === e.currentTarget) {
                  handleSeamlessTouchEnd(e, compactTextareaRef.current);
                }
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  compactTextareaRef.current?.focus({ preventScroll: true });
                }
              }}
              className="flex min-h-[160px] grow shrink-0 flex-col"
            >
              <textarea
                ref={compactTextareaRef}
                rows={3}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onTouchStart={handleSeamlessTouchStart}
                onTouchEnd={(e) => handleSeamlessTouchEnd(e, e.currentTarget)}
                onPaste={(e) => void handlePaste(e)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Write your message…"
                autoFocus={Boolean(to)}
                className="min-h-[96px] w-full shrink-0 resize-none overflow-hidden border-0 bg-transparent px-0.5 py-2 text-base leading-relaxed text-foreground focus:outline-none focus:ring-0"
              />
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border pt-2.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-10 px-3 text-xs text-destructive hover:text-destructive"
                onClick={handleDiscardClick}
              >
                Discard Draft
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-10 px-3 text-xs"
                onClick={() => void saveAndClose()}
              >
                Save &amp; Close
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        data-compose-pane="true"
        className="flex min-h-0 flex-1 flex-col bg-background"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/50 px-5 py-3">
          <div className="flex items-center gap-2">
            <ComposeGlyph className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {draftId ? "Edit Draft" : "New Message"}
            </h3>
            {autoSaveStatus === "saving" && (
              <span className="text-[11px] text-muted-foreground">
                Saving…
              </span>
            )}
            {autoSaveStatus === "saved" && (
              <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                Draft saved
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-muted-foreground">
              {sendShortcut} to send · Esc to save draft
            </span>
            <button
              type="button"
              onClick={() => void saveAndClose()}
              title="Save draft & close (Esc)"
              aria-label="Save draft and close"
              className="flex h-7 w-7 items-center justify-center rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-5">
          <div className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <select
              value={accountId}
              aria-label="From account"
              onChange={(e) => {
                const prevSig = getSignatureBlock(accountId);
                const nextId = e.target.value;
                const nextSig = getSignatureBlock(nextId);
                setAccountId(nextId);
                if (!text.trim() || text.trim() === prevSig.trim()) {
                  setText(nextSig);
                } else if (prevSig && text.endsWith(prevSig)) {
                  setText(text.slice(0, text.length - prevSig.length) + nextSig);
                }
              }}
              className="h-9 w-full rounded-md border border-border bg-card px-2.5 text-xs text-foreground"
            >
              {sendableAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  From: {a.email}
                </option>
              ))}
            </select>
            <Input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="To (email)"
              className="h-9 text-xs"
              autoFocus={!to}
            />
          </div>

          <div className="grid shrink-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center gap-1.5">
              <Input
                value={cc}
                onChange={(e) => setCc(e.target.value)}
                placeholder="CC (comma-separated, optional)"
                className="h-9 flex-1 text-xs"
              />
              {!effectiveShowBcc && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-9 shrink-0 px-2 text-xs text-muted-foreground"
                  onClick={() => setShowBcc(true)}
                >
                  +BCC
                </Button>
              )}
            </div>
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              className="h-9 text-xs"
            />
          </div>

          {effectiveShowBcc && (
            <Input
              value={bcc}
              onChange={(e) => setBcc(e.target.value)}
              placeholder="BCC (comma-separated, optional)"
              className="h-9 shrink-0 text-xs"
            />
          )}

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => void handlePaste(e)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="Write your message… (you can also paste images from clipboard)"
            autoFocus={Boolean(to)}
            className="min-h-[220px] w-full flex-1 resize-none border-0 bg-transparent px-1 py-2 text-sm leading-relaxed text-foreground focus:outline-none focus:ring-0"
          />

          <AttachmentStrip
            attachments={attachments}
            onRemove={(idx) =>
              setAttachments((p) => p.filter((_, i) => i !== idx))
            }
            onPreviewImages={onOpenLightbox}
            onPreviewAttachment={onPreviewAttachment}
          />

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-muted">
                <Icon name="Paperclip" className="size-3.5" />
                Attach file
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFileChange(e)}
                />
              </label>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-xs text-muted-foreground hover:text-destructive"
                onClick={handleDiscardClick}
              >
                Discard
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => void saveAndClose()}
              >
                Save Draft (Esc)
              </Button>
              <Button
                size="sm"
                disabled={!canSubmit}
                title={
                  to.trim().length < 3
                    ? "Enter a recipient email address"
                    : !subject.trim()
                      ? "Enter a subject"
                      : !text.trim()
                        ? "Write a message body"
                        : `Send (${sendShortcut})`
                }
                onClick={() => void handleSend()}
                className="h-8 gap-1.5 px-4 text-xs"
              >
                <SendGlyph className="size-3.5" />
                Send
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  },
);
ComposePane.displayName = "ComposePane";
