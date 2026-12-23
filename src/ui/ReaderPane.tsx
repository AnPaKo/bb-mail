import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type RefObject,
  type TouchEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ResponsiveDrawerShell } from "@/components/ui/responsive-overlay";
import { cn } from "@/lib/utils";
import { EmailHtmlViewer } from "../EmailHtmlViewer.js";
import type { LightboxImage } from "../ImageLightbox.js";
import type { MessageDetail } from "../rpc-contract.js";
import {
  buildAttachmentUrl,
  classifyAttachmentPreview,
  decodeHtmlEntities,
  formatFullDate,
  formatShortDate,
  formatSize,
  isImageAttachment,
  isMacPlatform,
  splitOtherRecipients,
  type AttachmentPreviewTarget,
  type LocalAttachment,
  type MatchType,
  type TabKey,
} from "./format.js";
import {
  ArrowLeftGlyph,
  BellOffGlyph,
  CodeGlyph,
  ForwardGlyph,
  MoonGlyph,
  MoreVerticalGlyph,
  renderInlineBold,
  ReplyAllGlyph,
  ReplyGlyph,
  SendGlyph,
  SparklesGlyph,
  StarGlyph,
  SunGlyph,
} from "./glyphs.js";
import { AttachmentStrip } from "./AttachmentStrip.js";
import { SwipeToDismissSheetContent } from "./SwipeToDismissSheetContent.js";
import { useAutoGrowTextarea } from "./use-autogrow-textarea.js";

const AI_REPLY_CHIPS = [
  "Polite yes",
  "Polite decline",
  "Ask clarifying questions",
  "Short & direct",
] as const;

interface ReaderPaneProps {
  isCompact?: boolean;
  onBack?: () => void;
  tab: TabKey;
  detail: MessageDetail;
  actionBusy: boolean;
  aiBusy: "summarize" | "draft_reply" | null;
  aiSummary: { messageId: string; text: string } | null;
  darkCanvas: boolean;
  plainOnly: boolean;
  rawLoading: boolean;
  unsubBusy: boolean;
  snoozeMenuOpen: boolean;
  snoozePresets: Array<{ label: string; untilMs: number }>;
  scopeMenuFor: "unimportant" | "spam" | null;
  matchTypeOptions: Array<{ type: MatchType; label: string; hint: string }>;
  expandedThreadIds: Record<string, boolean>;
  // Inline reply state
  replyOpen: boolean;
  replyModeLabel: string;
  replyTo: string;
  replyCc: string;
  replySubject: string;
  replyText: string;
  replyAttachments: LocalAttachment[];
  replyTextareaRef: RefObject<HTMLTextAreaElement | null>;
  // Callbacks
  onOpenInlineComposer: (mode: "reply" | "reply_all" | "forward") => void;
  onToggleStar: (id: string, currentStarred: boolean) => void;
  onToggleUnread: (id: string, nextUnread: boolean) => void;
  onToggleSnoozeMenu: () => void;
  onSnooze: (id: string, untilMs: number | null) => void;
  onRestoreToInbox: (id: string) => void;
  onAction: (
    id: string,
    action: "archive" | "trash" | "unimportant" | "spam",
    matchType?: MatchType,
  ) => void;
  onSetScopeMenuFor: (v: "unimportant" | "spam" | null) => void;
  onUnsubscribe: (id: string) => void;
  onAiAssist: (mode: "summarize" | "draft_reply", instruction?: string) => void;
  onDismissAiSummary: () => void;
  onToggleDarkCanvas: () => void;
  onTogglePlainOnly: () => void;
  onOpenRaw: (messageId: string) => void;
  onOpenLightbox: (images: LightboxImage[], index: number) => void;
  onPreviewAttachment: (target: AttachmentPreviewTarget) => void;
  onSetExpandedThreadIds: (
    updater:
      | Record<string, boolean>
      | ((prev: Record<string, boolean>) => Record<string, boolean>),
  ) => void;
  // Inline reply callbacks
  onChangeReplyTo: (v: string) => void;
  onChangeReplyCc: (v: string) => void;
  onChangeReplySubject: (v: string) => void;
  onChangeReplyText: (v: string) => void;
  onReplyFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onReplyPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onRemoveReplyAttachment: (idx: number) => void;
  onCloseReplySaveDraft: () => void;
  onQueueReplySend: () => void;
}

export const ReaderPane = ({
  isCompact = false,
  onBack,
  tab,
  detail,
  actionBusy,
  aiBusy,
  aiSummary,
  darkCanvas,
  plainOnly,
  rawLoading,
  unsubBusy,
  snoozeMenuOpen,
  snoozePresets,
  scopeMenuFor,
  matchTypeOptions,
  expandedThreadIds,
  replyOpen,
  replyModeLabel,
  replyTo,
  replyCc,
  replySubject,
  replyText,
  replyAttachments,
  replyTextareaRef,
  onOpenInlineComposer,
  onToggleStar,
  onToggleUnread,
  onToggleSnoozeMenu,
  onSnooze,
  onRestoreToInbox,
  onAction,
  onSetScopeMenuFor,
  onUnsubscribe,
  onAiAssist,
  onDismissAiSummary,
  onToggleDarkCanvas,
  onTogglePlainOnly,
  onOpenRaw,
  onOpenLightbox,
  onPreviewAttachment,
  onSetExpandedThreadIds,
  onChangeReplyTo,
  onChangeReplyCc,
  onChangeReplySubject,
  onChangeReplyText,
  onReplyFileChange,
  onReplyPaste,
  onRemoveReplyAttachment,
  onCloseReplySaveDraft,
  onQueueReplySend,
}: ReaderPaneProps) => {
  const [aiReplyPromptOpen, setAiReplyPromptOpen] = useState(false);
  const [aiReplyInstruction, setAiReplyInstruction] = useState("");
  const [replyMenuOpen, setReplyMenuOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobileMoreExpandedScope, setMobileMoreExpandedScope] = useState<
    "unimportant" | "spam" | null
  >(null);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
  const [fitToWidth, setFitToWidth] = useState(true);
  const [scaledById, setScaledById] = useState<Record<string, boolean>>({});
  const isEmailScaled = useMemo(() => {
    if (detail.threadMessages.length <= 1) {
      return Boolean(scaledById[detail.id]);
    }
    return detail.threadMessages.some(
      (tm) => Boolean(expandedThreadIds[tm.id]) && Boolean(scaledById[tm.id]),
    );
  }, [detail.id, detail.threadMessages, expandedThreadIds, scaledById]);
  const replyMenuRef = useRef<HTMLDivElement | null>(null);
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileScrollRef = useRef<HTMLDivElement | null>(null);
  const ignoreLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const ignoreLongPressTriggeredRef = useRef(false);
  const scopeSheetGuardUntilRef = useRef(0);
  const replyTapStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleReplySeamlessTouchStart = (e: TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) {
      replyTapStartRef.current = null;
      return;
    }
    const t = e.touches[0]!;
    replyTapStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleReplySeamlessTouchEnd = (
    e: TouchEvent<HTMLElement>,
    targetEl: HTMLElement | null,
  ) => {
    const start = replyTapStartRef.current;
    replyTapStartRef.current = null;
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

  useAutoGrowTextarea(replyTextareaRef, replyText, isCompact && replyOpen, 96);
  const sendShortcut = useMemo(
    () => (isMacPlatform() ? "⌘+Enter" : "Ctrl+Enter"),
    [],
  );

  // Close mobile-only More sheet if resized out of compact mode
  useEffect(() => {
    if (!isCompact) {
      setMobileMoreOpen(false);
      setMobileMoreExpandedScope(null);
    }
  }, [isCompact]);

  // Reset local drawers & menus whenever the active message changes
  useEffect(() => {
    setAiReplyPromptOpen(false);
    setAiReplyInstruction("");
    setReplyMenuOpen(false);
    setViewMenuOpen(false);
    setMobileMoreOpen(false);
    setMobileMoreExpandedScope(null);
    setMobileDetailsOpen(false);
    setFitToWidth(true);
    setScaledById({});
    if (mobileScrollRef.current) {
      mobileScrollRef.current.scrollTop = 0;
    }
  }, [detail.id]);

  useEffect(
    () => () => {
      if (ignoreLongPressTimerRef.current) {
        clearTimeout(ignoreLongPressTimerRef.current);
        ignoreLongPressTimerRef.current = null;
      }
    },
    [],
  );

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!replyMenuOpen && !viewMenuOpen && !aiReplyPromptOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (replyMenuOpen && replyMenuRef.current && !replyMenuRef.current.contains(target)) {
        setReplyMenuOpen(false);
      }
      if (viewMenuOpen && viewMenuRef.current && !viewMenuRef.current.contains(target)) {
        setViewMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (replyMenuOpen || viewMenuOpen || aiReplyPromptOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setReplyMenuOpen(false);
        setViewMenuOpen(false);
        setAiReplyPromptOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [replyMenuOpen, viewMenuOpen, aiReplyPromptOpen]);

  const closeLocalMenus = () => {
    setReplyMenuOpen(false);
    setViewMenuOpen(false);
    setAiReplyPromptOpen(false);
  };

  const runAiReply = (instruction?: string) => {
    setAiReplyPromptOpen(false);
    setAiReplyInstruction("");
    onAiAssist("draft_reply", instruction?.trim() || undefined);
  };

  const threadImageIndex = useMemo(() => {
    const items: Array<{ key: string; item: LightboxImage }> = [];
    for (const mItem of detail.threadMessages) {
      for (const a of mItem.attachments) {
        if (isImageAttachment(a)) {
          items.push({
            key: `${mItem.id}:${a.attachmentId}`,
            item: {
              url: buildAttachmentUrl(mItem.id, a, true),
              downloadUrl: buildAttachmentUrl(mItem.id, a, false),
              filename: a.filename,
              size: a.size,
            },
          });
        }
      }
    }
    return {
      items,
      gallery: items.map((x) => x.item),
    };
  }, [detail.threadMessages]);

  const isRestoreFolder =
    detail.inTrash || tab === "archive" || tab === "snoozed";

  const subjectAndMetaSection = (
    <>
      {/* Subject + thread badge */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-2",
          isCompact ? "mt-0" : "mt-2.5",
        )}
      >
        <h2
          className={cn(
            "font-semibold leading-tight tracking-tight break-words",
            isCompact ? "text-lg" : "text-2xl",
          )}
        >
          {detail.subject}
        </h2>
        {detail.threadMessages.length > 1 && (
          <>
            {!isCompact && (
              <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                Thread · {detail.threadMessages.length}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                const allOpen = detail.threadMessages.every(
                  (tm) => expandedThreadIds[tm.id],
                );
                if (allOpen) {
                  const last =
                    detail.threadMessages[detail.threadMessages.length - 1];
                  onSetExpandedThreadIds(last ? { [last.id]: true } : {});
                } else {
                  const next: Record<string, boolean> = {};
                  for (const tm of detail.threadMessages) next[tm.id] = true;
                  onSetExpandedThreadIds(next);
                }
              }}
              className="text-xs text-primary hover:underline"
            >
              {detail.threadMessages.every((tm) => expandedThreadIds[tm.id])
                ? "Collapse earlier"
                : "Expand all"}
            </button>
          </>
        )}
      </div>

      {/* Metadata header: Desktop single-line | Mobile 2-line with expandable Details */}
      {(() => {
        const otherTo = splitOtherRecipients(detail.toAddr, detail.accountEmail);
        const ccText = detail.ccAddr.trim();
        const replyToText = detail.replyTo.trim();
        const showReplyTo =
          Boolean(replyToText) &&
          replyToText.toLowerCase() !== detail.fromEmail.toLowerCase() &&
          !replyToText.toLowerCase().includes(`<${detail.fromEmail.toLowerCase()}>`);
        const showFromEmail =
          Boolean(detail.fromEmail) &&
          detail.fromName.trim().toLowerCase() !==
            detail.fromEmail.trim().toLowerCase();

        if (isCompact) {
          const hasExtraRecipients =
            otherTo.length > 0 || Boolean(ccText) || showReplyTo;
          return (
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate font-medium text-foreground">
                  {detail.fromName || detail.fromEmail}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums">
                  {formatShortDate(detail.dateMs)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-foreground">
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: detail.accountColor }}
                  />
                  <span className="truncate">{detail.accountEmail}</span>
                </span>
                {(hasExtraRecipients || showFromEmail) && (
                  <button
                    type="button"
                    onClick={() => setMobileDetailsOpen((v) => !v)}
                    className="rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-muted"
                  >
                    {mobileDetailsOpen ? "Hide details" : "Details"}
                  </button>
                )}
              </div>
              {mobileDetailsOpen && (
                <div className="mt-1.5 space-y-1 rounded-md border border-border bg-background/70 p-2.5 text-[11px] leading-relaxed">
                  <div className="break-all select-text">
                    <strong className="font-medium text-foreground">From:</strong>{" "}
                    {detail.fromName
                      ? `${detail.fromName} <${detail.fromEmail}>`
                      : detail.fromEmail}
                  </div>
                  {showReplyTo && (
                    <div className="break-all select-text">
                      <strong className="font-medium text-foreground">
                        Reply-To:
                      </strong>{" "}
                      {replyToText}
                    </div>
                  )}
                  <div className="break-all select-text">
                    <strong className="font-medium text-foreground">To:</strong>{" "}
                    {detail.accountEmail}
                    {otherTo.length > 0 ? `, ${otherTo.join(", ")}` : ""}
                  </div>
                  {ccText && (
                    <div className="break-all">
                      <strong className="font-medium text-foreground">Copy:</strong>{" "}
                      {ccText}
                    </div>
                  )}
                  <div>
                    <strong className="font-medium text-foreground">Date:</strong>{" "}
                    {formatFullDate(detail.dateMs)}
                  </div>
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex min-w-0 select-text items-center gap-1">
                <strong className="font-medium text-muted-foreground">From:</strong>
                <span className="font-medium text-foreground">
                  {detail.fromName || detail.fromEmail}
                </span>
                {showFromEmail && (
                  <span className="truncate">&lt;{detail.fromEmail}&gt;</span>
                )}
              </span>

              {showReplyTo && (
                <span className="inline-flex min-w-0 select-text items-center gap-1">
                  <strong className="font-medium text-muted-foreground">
                    Reply-To:
                  </strong>
                  <span className="font-medium text-foreground">
                    {replyToText}
                  </span>
                </span>
              )}

              <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
                <strong className="font-medium text-muted-foreground">To:</strong>
                <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-foreground">
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: detail.accountColor }}
                  />
                  {detail.accountEmail}
                </span>
                {otherTo.length > 0 && (
                  <span className="truncate">, {otherTo.join(", ")}</span>
                )}
              </span>

              {ccText && (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <strong className="font-medium text-muted-foreground">Copy:</strong>
                  <span className="truncate">{ccText}</span>
                </span>
              )}
            </div>
            <span className="shrink-0 tabular-nums">
              {formatFullDate(detail.dateMs)}
            </span>
          </div>
        );
      })()}

      {/* Single-message attachments */}
      {detail.attachments.length > 0 &&
        detail.threadMessages.length <= 1 &&
        (() => {
          const imageAtts = detail.attachments.filter(isImageAttachment);
          const gallery: LightboxImage[] = imageAtts.map((a) => ({
            url: buildAttachmentUrl(detail.id, a, true),
            downloadUrl: buildAttachmentUrl(detail.id, a, false),
            filename: a.filename,
            size: a.size,
          }));
          return (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {detail.attachments.map((att) => {
                const downloadUrl = buildAttachmentUrl(detail.id, att, false);
                if (isImageAttachment(att)) {
                  const inlineUrl = buildAttachmentUrl(detail.id, att, true);
                  const imgIdx = imageAtts.findIndex(
                    (a) => a.attachmentId === att.attachmentId,
                  );
                  return (
                    <div
                      key={att.attachmentId}
                      className="inline-flex items-center overflow-hidden rounded-md border border-border bg-background text-xs"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onOpenLightbox(gallery, Math.max(0, imgIdx))
                        }
                        title="Preview image"
                        className="inline-flex items-center gap-1.5 px-2 py-1 hover:bg-muted"
                      >
                        <img
                          src={inlineUrl}
                          alt=""
                          className="h-5 w-5 shrink-0 rounded-sm object-cover"
                        />
                        <span className="max-w-[180px] truncate">
                          {att.filename}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {formatSize(att.size)}
                        </span>
                      </button>
                      <a
                        href={downloadUrl}
                        download={att.filename}
                        title="Download file"
                        aria-label={`Download ${att.filename}`}
                        className="flex items-center self-stretch border-l border-border px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          className="h-3.5 w-3.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          aria-hidden="true"
                        >
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                          <polyline points="7 10 12 15 17 10" />
                          <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                      </a>
                    </div>
                  );
                }
                const inlineUrl = buildAttachmentUrl(detail.id, att, true);
                const previewKind = classifyAttachmentPreview(att);
                return (
                  <div
                    key={att.attachmentId}
                    className="inline-flex items-center overflow-hidden rounded-md border border-border bg-background text-xs"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onPreviewAttachment({
                          filename: att.filename,
                          mimeType: att.mimeType,
                          size: att.size,
                          inlineUrl,
                          downloadUrl,
                        })
                      }
                      title={`Preview ${att.filename}`}
                      className="inline-flex items-center gap-1.5 px-2 py-1 hover:bg-muted"
                    >
                      {previewKind === "pdf" ? (
                        <span className="rounded bg-rose-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold uppercase leading-none text-rose-600 dark:text-rose-400">
                          PDF
                        </span>
                      ) : (
                        <Icon name="Paperclip" className="size-3 shrink-0" />
                      )}
                      <span className="max-w-[200px] truncate">
                        {att.filename}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {formatSize(att.size)}
                      </span>
                    </button>
                    <a
                      href={downloadUrl}
                      download={att.filename}
                      title="Download file"
                      aria-label={`Download ${att.filename}`}
                      className="flex items-center self-stretch border-l border-border px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="h-3.5 w-3.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        aria-hidden="true"
                      >
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                    </a>
                  </div>
                );
              })}
            </div>
          );
        })()}
    </>
  );

  const aiSummarySection =
    aiBusy === "summarize" ? (
      <div className="flex shrink-0 items-center gap-2.5 border-b border-sky-400/30 bg-sky-500/10 px-5 py-3 text-sm text-sky-700 dark:text-sky-300">
        <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-sky-500/30 border-t-sky-500" />
        <span>Analyzing thread…</span>
      </div>
    ) : aiSummary && aiSummary.messageId === detail.id ? (
      <div
        className={cn(
          "shrink-0 border-b border-sky-400/30 bg-sky-500/12",
          isCompact ? "px-3.5 py-2.5 text-sm" : "px-5 py-3.5 text-[15px]",
        )}
      >
        <div className="flex items-center justify-between gap-2 text-sm font-semibold text-sky-600 dark:text-sky-300">
          <span className="flex items-center gap-2">
            <SparklesGlyph className="size-4" />
            Thread Summary
          </span>
          <button
            type="button"
            onClick={onDismissAiSummary}
            className="text-sky-500/70 hover:text-sky-700 dark:text-sky-300/70 dark:hover:text-sky-100"
            aria-label="Close summary"
          >
            ✕
          </button>
        </div>
        <div className="mt-2 space-y-1.5 leading-relaxed text-sky-900 dark:text-sky-200">
          {aiSummary.text
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line, i) => {
              const bulletMatch = line.match(/^[-*•]\s+(.*)$/);
              if (bulletMatch) {
                return (
                  <div key={i} className="flex items-start gap-2">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                    <span>{renderInlineBold(bulletMatch[1] ?? "")}</span>
                  </div>
                );
              }
              return <p key={i}>{renderInlineBold(line)}</p>;
            })}
        </div>
      </div>
    ) : null;

  const emailBodySection =
    detail.threadMessages.length <= 1 ? (
      <div
        className={cn(
          isCompact
            ? "flex-1"
            : "relative min-h-0 flex-1 overflow-hidden",
          darkCanvas ? "bg-[#14161a]" : "bg-white",
        )}
      >
        <EmailHtmlViewer
          key={detail.id}
          html={detail.bodyHtml}
          text={detail.bodyText}
          darkCanvas={darkCanvas}
          plainOnly={plainOnly}
          autoHeight={isCompact}
          fitToWidth={fitToWidth}
          onScaledChange={(scaled) =>
            setScaledById((prev) =>
              prev[detail.id] === scaled
                ? prev
                : { ...prev, [detail.id]: scaled },
            )
          }
          onImageClick={onOpenLightbox}
        />
      </div>
    ) : (
      <div
        className={cn(
          "space-y-2.5 p-3",
          !isCompact && "min-h-0 flex-1 overflow-y-auto",
        )}
      >
        {detail.threadMessages.map((tm, idx) => {
          const isExpanded = Boolean(expandedThreadIds[tm.id]);
          return (
            <div
              key={tm.id}
              className="overflow-hidden rounded-lg border border-border bg-card"
            >
              <button
                type="button"
                onClick={() =>
                  onSetExpandedThreadIds((prev) => ({
                    ...prev,
                    [tm.id]: !prev[tm.id],
                  }))
                }
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-muted/40"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {tm.fromName || tm.fromEmail}
                  </span>
                  {tm.isSent && (
                    <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      You
                    </span>
                  )}
                  {!isExpanded && (
                    <span className="truncate text-xs text-muted-foreground">
                      — {decodeHtmlEntities(tm.snippet)}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                    #{idx + 1}
                  </span>
                  <span className="tabular-nums">
                    {formatShortDate(tm.dateMs)}
                  </span>
                  <Icon
                    name={isExpanded ? "ChevronUp" : "ChevronDown"}
                    className="size-3.5"
                  />
                </div>
              </button>

              {isExpanded && (
                <div className="border-t border-border">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-3.5 py-1.5 text-[11px] text-muted-foreground">
                    <span>
                      From: {tm.fromEmail || tm.fromName}
                      {tm.toAddr ? ` → To: ${tm.toAddr}` : ""}
                      {tm.ccAddr ? ` · Cc: ${tm.ccAddr}` : ""}
                    </span>
                    <div className="flex items-center gap-2">
                      <span>{formatFullDate(tm.dateMs)}</span>
                      <button
                        type="button"
                        disabled={rawLoading}
                        onClick={() => onOpenRaw(tm.id)}
                        title="View raw source of this message"
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-muted hover:text-foreground"
                      >
                        <CodeGlyph className="size-3" />
                        Raw
                      </button>
                    </div>
                  </div>
                  {tm.attachments.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-3.5 py-1.5">
                      {tm.attachments.map((att) => {
                        const downloadUrl = buildAttachmentUrl(
                          tm.id,
                          att,
                          false,
                        );
                        if (isImageAttachment(att)) {
                          const inlineUrl = buildAttachmentUrl(
                            tm.id,
                            att,
                            true,
                          );
                          const imgIdx = threadImageIndex.items.findIndex(
                            (x) => x.key === `${tm.id}:${att.attachmentId}`,
                          );
                          return (
                            <div
                              key={att.attachmentId}
                              className="inline-flex items-center overflow-hidden rounded border border-border bg-background text-xs"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenLightbox(
                                    threadImageIndex.gallery,
                                    Math.max(0, imgIdx),
                                  )
                                }
                                title="Preview image"
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 hover:bg-muted"
                              >
                                <img
                                  src={inlineUrl}
                                  alt=""
                                  className="h-4 w-4 shrink-0 rounded-sm object-cover"
                                />
                                <span className="max-w-[160px] truncate">
                                  {att.filename}
                                </span>
                              </button>
                              <a
                                href={downloadUrl}
                                download={att.filename}
                                title="Download file"
                                aria-label={`Download ${att.filename}`}
                                className="flex items-center self-stretch border-l border-border px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                <svg
                                  viewBox="0 0 24 24"
                                  className="h-3 w-3"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  aria-hidden="true"
                                >
                                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                  <polyline points="7 10 12 15 17 10" />
                                  <line x1="12" y1="15" x2="12" y2="3" />
                                </svg>
                              </a>
                            </div>
                          );
                        }
                        const inlineUrl = buildAttachmentUrl(tm.id, att, true);
                        const previewKind = classifyAttachmentPreview(att);
                        return (
                          <div
                            key={att.attachmentId}
                            className="inline-flex items-center overflow-hidden rounded border border-border bg-background text-xs"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                onPreviewAttachment({
                                  filename: att.filename,
                                  mimeType: att.mimeType,
                                  size: att.size,
                                  inlineUrl,
                                  downloadUrl,
                                })
                              }
                              title={`Preview ${att.filename}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 hover:bg-muted"
                            >
                              {previewKind === "pdf" ? (
                                <span className="rounded bg-rose-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold uppercase leading-none text-rose-600 dark:text-rose-400">
                                  PDF
                                </span>
                              ) : (
                                <Icon name="Paperclip" className="size-3 shrink-0" />
                              )}
                              <span className="max-w-[180px] truncate">
                                {att.filename}
                              </span>
                            </button>
                            <a
                              href={downloadUrl}
                              download={att.filename}
                              title="Download file"
                              aria-label={`Download ${att.filename}`}
                              className="flex items-center self-stretch border-l border-border px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <svg
                                viewBox="0 0 24 24"
                                className="h-3 w-3"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                aria-hidden="true"
                              >
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <polyline points="7 10 12 15 17 10" />
                                <line x1="12" y1="15" x2="12" y2="3" />
                              </svg>
                            </a>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="w-full">
                    <EmailHtmlViewer
                      key={tm.id}
                      html={tm.bodyHtml}
                      text={tm.bodyText}
                      darkCanvas={darkCanvas}
                      plainOnly={plainOnly}
                      autoHeight
                      fitToWidth={fitToWidth}
                      onScaledChange={(scaled) =>
                        setScaledById((prev) =>
                          prev[tm.id] === scaled
                            ? prev
                            : { ...prev, [tm.id]: scaled },
                        )
                      }
                      onImageClick={onOpenLightbox}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* MOBILE TOP BAR (<768px): Back + Thread badge + Star + Read/Unread + More sheet */}
      {isCompact && (
        <div
          data-mobile-reader-header="true"
          className="flex min-h-12 shrink-0 items-center justify-between gap-1 border-b border-border bg-card/60 px-2 py-1"
        >
          <div className="flex min-w-0 items-center gap-1">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                aria-label="Back to message list"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
              >
                <ArrowLeftGlyph className="size-5" />
              </button>
            )}
            {detail.threadMessages.length > 1 && (
              <span className="rounded-full bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                Thread · {detail.threadMessages.length}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {isEmailScaled && !plainOnly && (
              <button
                type="button"
                onClick={() => setFitToWidth((v) => !v)}
                className="mr-1 rounded-full border border-border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                title="Toggle fit-to-screen scaling"
              >
                {fitToWidth ? "Fit" : "100%"}
              </button>
            )}
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => onToggleStar(detail.id, detail.isStarred)}
              aria-label={detail.isStarred ? "Unstar message" : "Star message"}
              className="flex h-10 w-10 items-center justify-center rounded-md text-amber-500 hover:bg-muted dark:text-amber-400"
            >
              <StarGlyph filled={detail.isStarred} className="size-5" />
            </button>
            <button
              type="button"
              onClick={() => onToggleUnread(detail.id, !detail.isUnread)}
              aria-label={detail.isUnread ? "Mark as read" : "Mark as unread"}
              className="flex h-10 w-10 items-center justify-center rounded-md text-sky-600 hover:bg-muted dark:text-sky-400"
            >
              <Icon
                name={detail.isUnread ? "MailOpen" : "Mail"}
                className="size-4.5"
              />
            </button>
            <button
              type="button"
              aria-label="More message actions"
              onClick={() => {
                closeLocalMenus();
                setMobileMoreOpen(true);
              }}
              className="flex h-10 w-10 items-center justify-center rounded-md text-foreground hover:bg-muted"
            >
              <MoreVerticalGlyph className="size-5" />
            </button>
          </div>
        </div>
      )}

      {/* Reader header & desktop action bar (desktop pinned; mobile scrolls inside unified reader below) */}
      {!isCompact && (
      <div className="shrink-0 border-b border-border bg-card/50 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Primary triage & reply controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            {detail.canReply && (
              <div ref={replyMenuRef} className="relative flex items-center">
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => {
                    closeLocalMenus();
                    onOpenInlineComposer("reply");
                  }}
                  className="h-7 gap-1 rounded-r-none px-2.5 text-xs"
                >
                  <ReplyGlyph className="size-3.5" />
                  Reply
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  aria-label="More reply options (Reply All, Forward)"
                  aria-expanded={replyMenuOpen}
                  title="Reply All or Forward"
                  onClick={() => {
                    const next = !replyMenuOpen;
                    closeLocalMenus();
                    if (next) {
                      if (snoozeMenuOpen) onToggleSnoozeMenu();
                      if (scopeMenuFor) onSetScopeMenuFor(null);
                    }
                    setReplyMenuOpen(next);
                  }}
                  className="h-7 rounded-l-none border-l border-primary-foreground/25 px-1.5"
                >
                  <Icon name="ChevronDown" className="size-3" />
                </Button>

                {replyMenuOpen && (
                  <div
                    role="menu"
                    className="absolute left-0 top-full z-40 mt-1 min-w-[155px] rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setReplyMenuOpen(false);
                        onOpenInlineComposer("reply_all");
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                    >
                      <ReplyAllGlyph className="size-3.5 text-muted-foreground" />
                      <span>Reply All</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setReplyMenuOpen(false);
                        onOpenInlineComposer("forward");
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                    >
                      <ForwardGlyph className="size-3.5 text-muted-foreground" />
                      <span>Forward</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                disabled={actionBusy}
                onClick={() => onToggleStar(detail.id, detail.isStarred)}
                className={cn(
                  "h-7 w-7 p-0 text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300",
                  detail.isStarred && "bg-secondary",
                )}
                title={detail.isStarred ? "Unstar (S)" : "Star (S)"}
                aria-label={detail.isStarred ? "Unstar message" : "Star message"}
              >
                <StarGlyph filled={detail.isStarred} className="size-3.5" />
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => onToggleUnread(detail.id, !detail.isUnread)}
                className="h-7 w-7 p-0 text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300"
                title={detail.isUnread ? "Mark as read" : "Mark as unread"}
                aria-label={detail.isUnread ? "Mark as read" : "Mark as unread"}
              >
                <Icon
                  name={detail.isUnread ? "MailOpen" : "Mail"}
                  className="size-3.5"
                />
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  closeLocalMenus();
                  if (scopeMenuFor) onSetScopeMenuFor(null);
                  onToggleSnoozeMenu();
                }}
                className={cn(
                  "h-7 w-7 p-0 text-violet-600 hover:text-violet-700 dark:text-violet-400 dark:hover:text-violet-300",
                  snoozeMenuOpen && "bg-secondary",
                )}
                title="Snooze message"
                aria-label="Snooze message"
              >
                <Icon name="Clock" className="size-3.5" />
              </Button>

              {detail.inTrash || tab === "archive" || tab === "snoozed" ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onRestoreToInbox(detail.id)}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Icon name="Mail" className="size-3.5 text-sky-600 dark:text-sky-400" />
                    Inbox
                  </Button>
                  {!detail.inTrash && tab !== "trash" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={actionBusy}
                      onClick={() => onAction(detail.id, "trash")}
                      className="h-7 w-7 p-0 text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
                      title="Delete (Del)"
                      aria-label="Delete message"
                    >
                      <Icon name="Trash2" className="size-3.5" />
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    onClick={() => onAction(detail.id, "archive")}
                    className="h-7 w-7 p-0 text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300"
                    title="Archive (E)"
                    aria-label="Archive message"
                  >
                    <Icon name="Archive" className="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    onClick={() => onAction(detail.id, "trash")}
                    className="h-7 w-7 p-0 text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
                    title="Delete (Del)"
                    aria-label="Delete message"
                  >
                    <Icon name="Trash2" className="size-3.5" />
                  </Button>
                </>
              )}
            </div>

            {tab !== "sent" && (
              <div className="flex items-center gap-1">
                <div className="relative flex items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    onClick={() => onAction(detail.id, "unimportant")}
                    className="h-7 gap-1 rounded-r-none px-2 text-xs"
                    title={`Ignore + default filter: ${detail.suggestedRule.description}`}
                  >
                    <Icon
                      name="EyeOff"
                      className="size-3.5 text-amber-600 dark:text-amber-400"
                    />
                    Ignore
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    aria-label="Choose Ignore filter scope"
                    title="Choose Ignore filter rule"
                    onClick={() => {
                      const next = scopeMenuFor === "unimportant" ? null : "unimportant";
                      closeLocalMenus();
                      if (next && snoozeMenuOpen) onToggleSnoozeMenu();
                      onSetScopeMenuFor(next);
                    }}
                    className={cn(
                      "h-7 rounded-l-none border-l-0 px-1",
                      scopeMenuFor === "unimportant" && "bg-secondary",
                    )}
                  >
                    <Icon name="ChevronDown" className="size-3" />
                  </Button>
                </div>
                <div className="relative flex items-center">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    onClick={() => onAction(detail.id, "spam")}
                    className="h-7 gap-1 rounded-r-none px-2 text-xs text-destructive hover:text-destructive"
                    title={`Spam + unsubscribe + default filter: ${detail.suggestedRule.description} (no Google spam report)`}
                  >
                    <Icon name="AlertTriangle" className="size-3.5" />
                    Spam
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionBusy}
                    aria-label="Choose Spam filter scope"
                    title="Choose Spam filter rule"
                    onClick={() => {
                      const next = scopeMenuFor === "spam" ? null : "spam";
                      closeLocalMenus();
                      if (next && snoozeMenuOpen) onToggleSnoozeMenu();
                      onSetScopeMenuFor(next);
                    }}
                    className={cn(
                      "h-7 rounded-l-none border-l-0 px-1 text-destructive hover:text-destructive",
                      scopeMenuFor === "spam" && "bg-secondary",
                    )}
                  >
                    <Icon name="ChevronDown" className="size-3" />
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Right cluster: AI + compact View menu */}
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={aiBusy !== null}
              onClick={() => onAiAssist("summarize")}
              className="h-7 gap-1 px-2 text-xs"
              title="Summarize this thread in 3-5 bullet points"
            >
              <SparklesGlyph className="size-3.5 text-indigo-600 dark:text-indigo-400" />
              {aiBusy === "summarize" ? "Thinking…" : "Summarize"}
            </Button>
            {detail.canReply && (
              <div className="flex items-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={aiBusy !== null}
                  onClick={() => onAiAssist("draft_reply")}
                  className="h-7 gap-1 rounded-r-none px-2 text-xs"
                  title="Draft an AI reply"
                >
                  <SparklesGlyph className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                  {aiBusy === "draft_reply" ? "Drafting…" : "AI Reply"}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={aiBusy !== null}
                  aria-label="AI Reply instructions"
                  title="Guide AI reply with quick chips or custom instruction"
                  onClick={() => {
                    const next = !aiReplyPromptOpen;
                    setReplyMenuOpen(false);
                    setViewMenuOpen(false);
                    if (next) {
                      if (snoozeMenuOpen) onToggleSnoozeMenu();
                      if (scopeMenuFor) onSetScopeMenuFor(null);
                    }
                    setAiReplyPromptOpen(next);
                  }}
                  className="h-7 rounded-l-none border-l border-border/60 px-1"
                >
                  <Icon name="ChevronDown" className="size-3" />
                </Button>
              </div>
            )}

            {/* Compact View menu matching AI Reply secondary split-style button */}
            <div ref={viewMenuRef} className="relative flex items-center">
              <Button
                size="sm"
                variant="secondary"
                aria-haspopup="menu"
                aria-expanded={viewMenuOpen}
                onClick={() => {
                  const next = !viewMenuOpen;
                  closeLocalMenus();
                  if (next) {
                    if (snoozeMenuOpen) onToggleSnoozeMenu();
                    if (scopeMenuFor) onSetScopeMenuFor(null);
                  }
                  setViewMenuOpen(next);
                }}
                className="h-7 gap-0 overflow-hidden p-0 text-xs"
                title="View options, raw source, unsubscribe & external links"
              >
                <span className="inline-flex h-full items-center gap-1 px-2">
                  <Icon
                    name="Eye"
                    className="size-3.5 text-teal-600 dark:text-teal-400"
                  />
                  View
                  {(plainOnly || darkCanvas) && (
                    <span className="size-1.5 rounded-full bg-sky-500" />
                  )}
                </span>
                <span className="inline-flex h-full items-center border-l border-border/60 px-1">
                  <Icon name="ChevronDown" className="size-3" />
                </span>
              </Button>

              {viewMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-40 mt-1 min-w-[210px] rounded-md border border-border bg-popover p-1 text-xs text-popover-foreground shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onToggleDarkCanvas();
                      setViewMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                  >
                    <span className="flex items-center gap-2">
                      {darkCanvas ? (
                        <SunGlyph className="size-3.5 text-muted-foreground" />
                      ) : (
                        <MoonGlyph className="size-3.5 text-muted-foreground" />
                      )}
                      <span>
                        {darkCanvas ? "Light email canvas" : "Dark email canvas"}
                      </span>
                    </span>
                    {darkCanvas && (
                      <span className="text-[10px] font-medium text-primary">On</span>
                    )}
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onTogglePlainOnly();
                      setViewMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                  >
                    <span className="flex items-center gap-2">
                      <Icon name="FileText" className="size-3.5 text-muted-foreground" />
                      <span>{plainOnly ? "Rich HTML view" : "Plain text view"}</span>
                    </span>
                    {plainOnly && (
                      <span className="text-[10px] font-medium text-primary">On</span>
                    )}
                  </button>

                  {!plainOnly && (isEmailScaled || !fitToWidth) && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setFitToWidth((v) => !v);
                        setViewMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                    >
                      <span className="flex items-center gap-2">
                        <Icon name="Maximize2" className="size-3.5 text-muted-foreground" />
                        <span>
                          {fitToWidth ? "Original width (100%)" : "Fit email to width"}
                        </span>
                      </span>
                      {fitToWidth && (
                        <span className="text-[10px] font-medium text-primary">Fit</span>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    disabled={rawLoading}
                    onClick={() => {
                      setViewMenuOpen(false);
                      onOpenRaw(detail.id);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
                  >
                    <CodeGlyph className="size-3.5 text-muted-foreground" />
                    <span>{rawLoading ? "Loading raw source…" : "Raw source (.eml)"}</span>
                  </button>

                  {(detail.hasUnsubscribe || detail.gmailUrl) && (
                    <div className="my-1 border-t border-border" />
                  )}

                  {detail.hasUnsubscribe && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={unsubBusy}
                      onClick={() => {
                        setViewMenuOpen(false);
                        onUnsubscribe(detail.id);
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50"
                    >
                      <BellOffGlyph className="size-3.5 text-muted-foreground" />
                      <span>{unsubBusy ? "Unsubscribing…" : "Unsubscribe"}</span>
                    </button>
                  )}

                  {detail.gmailUrl && (
                    <a
                      role="menuitem"
                      href={detail.gmailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setViewMenuOpen(false)}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                    >
                      <span className="flex items-center gap-2">
                        <Icon name="ExternalLink" className="size-3.5 text-muted-foreground" />
                        <span>Open in Gmail</span>
                      </span>
                      <span className="text-[10px] text-muted-foreground">↗</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* AI Reply quick-chip / instruction drawer (Desktop inline; Compact uses Bottom Sheet) */}
        {aiReplyPromptOpen && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-md border border-sky-400/30 bg-sky-500/10 p-2 text-xs">
            <span className="font-medium text-sky-700 dark:text-sky-300">
              AI Reply tone:
            </span>
            {AI_REPLY_CHIPS.map((chip) => (
              <Button
                key={chip}
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-xs"
                onClick={() => runAiReply(chip)}
              >
                {chip}
              </Button>
            ))}
            <form
              className="flex min-w-[200px] flex-1 items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                runAiReply(aiReplyInstruction);
              }}
            >
              <Input
                value={aiReplyInstruction}
                onChange={(e) => setAiReplyInstruction(e.target.value)}
                placeholder="Custom instruction (e.g. propose Tuesday 3pm)…"
                className="h-6 flex-1 bg-background text-xs"
              />
              <Button size="sm" type="submit" className="h-6 px-2 text-xs">
                Draft
              </Button>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                className="h-6 px-1.5 text-xs"
                onClick={() => setAiReplyPromptOpen(false)}
              >
                ✕
              </Button>
            </form>
          </div>
        )}

        {/* Snooze presets bar (Desktop inline; Compact uses Bottom Sheet) */}
        {snoozeMenuOpen && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background p-2 text-xs">
            <span className="text-muted-foreground">Snooze until:</span>
            {snoozePresets.map((p) => (
              <Button
                key={p.label}
                size="sm"
                variant="secondary"
                className="h-6 px-2 text-xs"
                onClick={() => onSnooze(detail.id, p.untilMs)}
              >
                {p.label}
              </Button>
            ))}
            {detail.snoozedUntil && (
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-xs"
                onClick={() => onSnooze(detail.id, null)}
              >
                Unsnooze now
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto h-6 px-2 text-xs"
              onClick={onToggleSnoozeMenu}
            >
              Cancel
            </Button>
          </div>
        )}

        {/* Rule scope selector (Desktop inline; Compact uses Bottom Sheet) */}
        {scopeMenuFor && (
          <div className="mt-2 space-y-1.5 rounded-md border border-border bg-background p-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">
                {scopeMenuFor === "spam"
                  ? "Spam + filter by:"
                  : "Ignore + filter by:"}
              </span>
              {matchTypeOptions.map((opt) => {
                const isDefault = opt.type === detail.suggestedRule.matchType;
                const lockedBySecurityGuard =
                  Boolean(detail.suggestedRule.isSecurityCode) &&
                  opt.type !== "sender_subject";
                return (
                  <Button
                    key={opt.type}
                    size="sm"
                    variant={isDefault ? "default" : "secondary"}
                    disabled={lockedBySecurityGuard}
                    className={cn(
                      "h-6 gap-1 px-2 text-xs",
                      isDefault && "font-medium",
                    )}
                    onClick={() => onAction(detail.id, scopeMenuFor, opt.type)}
                    title={
                      lockedBySecurityGuard
                        ? "Protected: 2FA / verification code emails cannot create broad sender/domain filters"
                        : isDefault
                          ? `Default rule when clicking ${scopeMenuFor === "spam" ? "Spam" : "Ignore"} directly — ${opt.hint}`
                          : opt.hint
                    }
                  >
                    <span>{opt.label}</span>
                    {isDefault && (
                      <span className="rounded bg-primary-foreground/20 px-1 py-0 text-[10px] font-normal">
                        Default
                      </span>
                    )}
                  </Button>
                );
              })}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-6 px-2 text-xs"
                onClick={() => onSetScopeMenuFor(null)}
              >
                Cancel
              </Button>
            </div>
            {detail.suggestedRule.isSecurityCode ? (
              <div className="text-[11px] text-amber-700 dark:text-amber-300">
                <strong>2FA / security code protection:</strong> restricted to{" "}
                <strong>Sender + Subject</strong> so future verification codes
                from this sender are never blocked.
              </div>
            ) : (
              <div className="text-[11px] text-muted-foreground">
                Default click uses{" "}
                <strong>{detail.suggestedRule.description}</strong> (default:
                Sender + Subject; pick Mailing List, Sender, or Domain to
                broaden).
              </div>
            )}
          </div>
        )}

        {subjectAndMetaSection}
      </div>
      )}

      {/* DESKTOP: pinned AI summary + inline reply + email body */}
      {!isCompact && (
        <>
          {aiSummarySection}

          {replyOpen && (
            <div className="shrink-0 border-b border-border bg-muted/30 px-4 py-3">
              <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  <strong>{replyModeLabel}</strong> from{" "}
                  <strong>{detail.accountEmail}</strong>
                </span>
                <span>{sendShortcut} to send · Esc to save draft</span>
              </div>
              <div className="mb-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <Input
                  value={replyTo}
                  onChange={(e) => onChangeReplyTo(e.target.value)}
                  placeholder="To (email)"
                  className="h-7 text-xs"
                />
                <Input
                  value={replyCc}
                  onChange={(e) => onChangeReplyCc(e.target.value)}
                  placeholder="CC (optional)"
                  className="h-7 text-xs"
                />
              </div>
              <Input
                value={replySubject}
                onChange={(e) => onChangeReplySubject(e.target.value)}
                placeholder="Subject"
                className="mb-2 h-7 text-xs"
              />
              <textarea
                ref={replyTextareaRef}
                value={replyText}
                onChange={(e) => onChangeReplyText(e.target.value)}
                onPaste={onReplyPaste}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    onQueueReplySend();
                  }
                }}
                rows={8}
                placeholder="Write your reply… (you can paste images from clipboard)"
                className="w-full border-0 bg-transparent px-1 py-2 text-sm text-foreground focus:outline-none focus:ring-0"
              />
              <div className="mt-1.5">
                <AttachmentStrip
                  attachments={replyAttachments}
                  onRemove={onRemoveReplyAttachment}
                  onPreviewImages={onOpenLightbox}
                  onPreviewAttachment={onPreviewAttachment}
                />
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-muted">
                  <Icon name="Paperclip" className="size-3.5" />
                  Attach file
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    onChange={onReplyFileChange}
                  />
                </label>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={onCloseReplySaveDraft}
                  >
                    Save Draft (Esc)
                  </Button>
                  <Button
                    size="sm"
                    disabled={!replyTo.trim() || !replyText.trim()}
                    onClick={onQueueReplySend}
                    className="gap-1.5"
                  >
                    <SendGlyph className="size-3.5" />
                    Send
                  </Button>
                </div>
              </div>
            </div>
          )}

          {emailBodySection}
        </>
      )}

      {/* MOBILE: single unified scroll zone between fixed top bar and fixed bottom bar */}
      {isCompact && (
        <div
          ref={mobileScrollRef}
          data-mobile-reader-scroll="true"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          <div className="shrink-0 border-b border-border bg-card/50 px-3.5 py-2.5">
            {subjectAndMetaSection}
          </div>
          {aiSummarySection}
          {emailBodySection}
        </div>
      )}

      {/* MOBILE STICKY THUMB-ZONE BOTTOM BAR (<768px) — BB shell already owns bottom safe-area */}
      {isCompact && !replyOpen && (
        <div
          data-mobile-reader-bottom-bar="true"
          className="flex shrink-0 items-center justify-around gap-1 border-t border-border bg-card/90 px-1 py-1.5 backdrop-blur-sm"
        >
          {detail.canReply && (
            <button
              type="button"
              onClick={() => onOpenInlineComposer("reply")}
              className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-primary hover:bg-muted"
            >
              <ReplyGlyph className="size-6" />
              <span className="text-[11px] font-medium leading-none">Reply</span>
            </button>
          )}
          {isRestoreFolder ? (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => onRestoreToInbox(detail.id)}
                className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-sky-600 hover:bg-muted dark:text-sky-400"
              >
                <Icon name="Mail" className="size-6" />
                <span className="text-[11px] font-medium leading-none">To Inbox</span>
              </button>
              {!detail.inTrash && tab !== "trash" && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => onAction(detail.id, "trash")}
                  className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-rose-600 hover:bg-muted dark:text-rose-400"
                >
                  <Icon name="Trash2" className="size-6" />
                  <span className="text-[11px] font-medium leading-none">Delete</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => onAction(detail.id, "archive")}
                className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-emerald-600 hover:bg-muted dark:text-emerald-400"
              >
                <Icon name="Archive" className="size-6" />
                <span className="text-[11px] font-medium leading-none">Archive</span>
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => onAction(detail.id, "trash")}
                className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-rose-600 hover:bg-muted dark:text-rose-400"
              >
                <Icon name="Trash2" className="size-6" />
                <span className="text-[11px] font-medium leading-none">Delete</span>
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onPointerDown={() => {
                  ignoreLongPressTriggeredRef.current = false;
                  if (ignoreLongPressTimerRef.current) {
                    clearTimeout(ignoreLongPressTimerRef.current);
                  }
                  ignoreLongPressTimerRef.current = setTimeout(() => {
                    ignoreLongPressTriggeredRef.current = true;
                    scopeSheetGuardUntilRef.current = Date.now() + 450;
                    onSetScopeMenuFor("unimportant");
                  }, 420);
                }}
                onPointerUp={() => {
                  if (ignoreLongPressTimerRef.current) {
                    clearTimeout(ignoreLongPressTimerRef.current);
                    ignoreLongPressTimerRef.current = null;
                  }
                }}
                onPointerCancel={() => {
                  if (ignoreLongPressTimerRef.current) {
                    clearTimeout(ignoreLongPressTimerRef.current);
                    ignoreLongPressTimerRef.current = null;
                  }
                }}
                onPointerLeave={() => {
                  if (ignoreLongPressTimerRef.current) {
                    clearTimeout(ignoreLongPressTimerRef.current);
                    ignoreLongPressTimerRef.current = null;
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  scopeSheetGuardUntilRef.current = Date.now() + 450;
                  onSetScopeMenuFor("unimportant");
                }}
                onClick={() => {
                  if (ignoreLongPressTriggeredRef.current) {
                    ignoreLongPressTriggeredRef.current = false;
                    return;
                  }
                  onAction(detail.id, "unimportant");
                }}
                style={{ WebkitTouchCallout: "none" }}
                className="flex min-h-[54px] min-w-0 flex-1 select-none flex-col items-center justify-center gap-1 rounded-md text-amber-600 hover:bg-muted dark:text-amber-400"
                title="Tap to Ignore (default rule) or hold to choose filter mode"
              >
                <Icon name="EyeOff" className="size-6" />
                <span className="text-[11px] font-medium leading-none">Ignore</span>
              </button>
            </>
          )}
          <button
            type="button"
            disabled={aiBusy !== null}
            onClick={() => onAiAssist("summarize")}
            className="flex min-h-[54px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-indigo-600 hover:bg-muted disabled:opacity-50 dark:text-indigo-400"
          >
            <SparklesGlyph className="size-6" />
            <span className="text-[11px] font-medium leading-none">
              {aiBusy === "summarize" ? "…" : "Summary"}
            </span>
          </button>
        </div>
      )}

      {/* MOBILE FULL-HEIGHT KEYBOARD-SAFE REPLY / FORWARD OVERLAY */}
      {isCompact && replyOpen && (
        <div
          data-mobile-reply-sheet="true"
          className="absolute inset-0 z-30 flex flex-col overflow-hidden bg-background"
        >
          <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-2 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={onCloseReplySaveDraft}
                aria-label="Save draft and close reply"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-muted"
              >
                <ArrowLeftGlyph className="size-5" />
              </button>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-foreground">
                  {replyModeLabel}
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {detail.accountEmail}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <label
                aria-label="Attach file"
                className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Icon name="Paperclip" className="size-4.5" />
                {replyAttachments.length > 0 && (
                  <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">
                    {replyAttachments.length}
                  </span>
                )}
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={onReplyFileChange}
                />
              </label>
              <Button
                size="sm"
                disabled={!replyTo.trim() || !replyText.trim()}
                onClick={onQueueReplySend}
                className="h-9 gap-1.5 px-3.5 text-sm font-medium"
              >
                <SendGlyph className="size-3.5" />
                Send
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3.5 py-2.5 pb-12">
            <Input
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              value={replyTo}
              onChange={(e) => onChangeReplyTo(e.target.value)}
              onTouchStart={handleReplySeamlessTouchStart}
              onTouchEnd={(e) => handleReplySeamlessTouchEnd(e, e.currentTarget)}
              placeholder="To (email)"
              className="h-10 shrink-0 text-base"
            />
            <Input
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              value={replyCc}
              onChange={(e) => onChangeReplyCc(e.target.value)}
              onTouchStart={handleReplySeamlessTouchStart}
              onTouchEnd={(e) => handleReplySeamlessTouchEnd(e, e.currentTarget)}
              placeholder="CC (optional)"
              className="h-10 shrink-0 text-base"
            />
            <Input
              value={replySubject}
              onChange={(e) => onChangeReplySubject(e.target.value)}
              onTouchStart={handleReplySeamlessTouchStart}
              onTouchEnd={(e) => handleReplySeamlessTouchEnd(e, e.currentTarget)}
              placeholder="Subject"
              className="h-10 shrink-0 text-base"
            />
            <AttachmentStrip
              attachments={replyAttachments}
              compact
              onRemove={onRemoveReplyAttachment}
              onPreviewImages={onOpenLightbox}
              onPreviewAttachment={onPreviewAttachment}
            />
            <div
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  e.preventDefault();
                }
              }}
              onTouchStart={handleReplySeamlessTouchStart}
              onTouchEnd={(e) => {
                if (e.target === e.currentTarget) {
                  handleReplySeamlessTouchEnd(e, replyTextareaRef.current);
                }
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  replyTextareaRef.current?.focus({ preventScroll: true });
                }
              }}
              className="flex min-h-[160px] grow shrink-0 flex-col"
            >
              <textarea
                ref={replyTextareaRef}
                rows={3}
                value={replyText}
                onChange={(e) => onChangeReplyText(e.target.value)}
                onTouchStart={handleReplySeamlessTouchStart}
                onTouchEnd={(e) =>
                  handleReplySeamlessTouchEnd(e, e.currentTarget)
                }
                onPaste={onReplyPaste}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    onQueueReplySend();
                  }
                }}
                placeholder="Write your reply…"
                className="min-h-[96px] w-full shrink-0 resize-none overflow-hidden border-0 bg-transparent px-0.5 py-2 text-base leading-relaxed text-foreground focus:outline-none focus:ring-0"
              />
            </div>
          </div>
        </div>
      )}

      {/* MOBILE BOTTOM SHEETS (More, Snooze, Filter Scope, AI Reply Tone) */}
      {isCompact && (
        <>
          <ResponsiveDrawerShell
            open={mobileMoreOpen}
            onOpenChange={(open) => {
              setMobileMoreOpen(open);
              if (!open) setMobileMoreExpandedScope(null);
            }}
            srLabel="Message Actions and View Options"
          >
            <SwipeToDismissSheetContent
              onDismiss={() => {
                setMobileMoreOpen(false);
                setMobileMoreExpandedScope(null);
              }}
              className="space-y-3 px-4 pb-4 pt-1 text-sm"
            >
              {detail.canReply && (
                <div className="space-y-1">
                  <div className="px-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Reply &amp; AI
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      onOpenInlineComposer("reply_all");
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 hover:bg-muted"
                  >
                    <ReplyAllGlyph className="size-4 text-muted-foreground" />
                    <span>Reply All</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      onOpenInlineComposer("forward");
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 hover:bg-muted"
                  >
                    <ForwardGlyph className="size-4 text-muted-foreground" />
                    <span>Forward</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiBusy !== null}
                    onClick={() => {
                      setMobileMoreOpen(false);
                      setAiReplyPromptOpen(true);
                    }}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 hover:bg-muted disabled:opacity-50"
                  >
                    <span className="flex items-center gap-3">
                      <SparklesGlyph className="size-4 text-indigo-500" />
                      <span>
                        {aiBusy === "draft_reply" ? "Drafting AI reply…" : "AI Reply"}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">›</span>
                  </button>
                </div>
              )}

              <div className="space-y-1 border-t border-border pt-2">
                <div className="px-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Triage &amp; Filters
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    if (!snoozeMenuOpen) onToggleSnoozeMenu();
                  }}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 hover:bg-muted"
                >
                  <span className="flex items-center gap-3">
                    <Icon name="Clock" className="size-4 text-violet-500" />
                    <span>Snooze</span>
                  </span>
                  <span className="text-xs text-muted-foreground">›</span>
                </button>
                {tab !== "sent" && (
                  <>
                    {(
                      [
                        {
                          kind: "unimportant" as const,
                          label: "Ignore",
                          subtitle: "Trash + auto-filter",
                          icon: "EyeOff" as const,
                          toneClass: "text-amber-600 dark:text-amber-400",
                        },
                        {
                          kind: "spam" as const,
                          label: "Spam & Unsubscribe",
                          subtitle: "Purge + auto-filter",
                          icon: "AlertTriangle" as const,
                          toneClass: "text-destructive",
                        },
                      ] as const
                    ).map((entry) => {
                      const isExpanded = mobileMoreExpandedScope === entry.kind;
                      return (
                        <div
                          key={entry.kind}
                          className="rounded-md border border-transparent transition-colors"
                        >
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => {
                                setMobileMoreOpen(false);
                                setMobileMoreExpandedScope(null);
                                onAction(detail.id, entry.kind);
                              }}
                              className={cn(
                                "flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md px-3 text-left hover:bg-muted",
                                entry.kind === "spam" && "text-destructive",
                              )}
                            >
                              <Icon
                                name={entry.icon}
                                className={cn("size-4 shrink-0", entry.toneClass)}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block leading-tight">
                                  {entry.label}
                                </span>
                                <span className="block text-[11px] font-normal text-muted-foreground">
                                  {entry.subtitle}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-label={`Choose ${entry.label} filter mode`}
                              onClick={() =>
                                setMobileMoreExpandedScope((prev) =>
                                  prev === entry.kind ? null : entry.kind,
                                )
                              }
                              className={cn(
                                "flex h-10 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
                                isExpanded && "bg-secondary text-foreground",
                              )}
                            >
                              <span>Rule</span>
                              <Icon
                                name={isExpanded ? "ChevronUp" : "ChevronDown"}
                                className="size-3.5"
                              />
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="mt-1.5 space-y-1.5 rounded-md border border-border bg-muted/30 p-2.5">
                              {detail.suggestedRule.isSecurityCode && (
                                <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                                  <strong>2FA protection:</strong> locked to{" "}
                                  <strong>Sender + Subject</strong> so future
                                  codes are never blocked.
                                </div>
                              )}
                              {matchTypeOptions.map((opt) => {
                                const isDefault =
                                  opt.type === detail.suggestedRule.matchType;
                                const lockedBySecurityGuard =
                                  Boolean(detail.suggestedRule.isSecurityCode) &&
                                  opt.type !== "sender_subject";
                                return (
                                  <button
                                    key={opt.type}
                                    type="button"
                                    disabled={
                                      lockedBySecurityGuard || actionBusy
                                    }
                                    onClick={() => {
                                      setMobileMoreOpen(false);
                                      setMobileMoreExpandedScope(null);
                                      onAction(detail.id, entry.kind, opt.type);
                                    }}
                                    className={cn(
                                      "flex min-h-11 w-full flex-col items-start justify-center rounded-md border px-2.5 py-1.5 text-left transition-colors disabled:opacity-45",
                                      isDefault
                                        ? "border-primary bg-primary/10 text-foreground"
                                        : "border-border bg-background text-foreground hover:bg-muted",
                                    )}
                                  >
                                    <span className="flex items-center gap-1.5 text-xs font-medium">
                                      <span>{opt.label}</span>
                                      {isDefault && (
                                        <span className="rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                          Default
                                        </span>
                                      )}
                                    </span>
                                    <span className="max-w-full truncate text-[11px] text-muted-foreground">
                                      {opt.hint}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>

              <div className="space-y-1 border-t border-border pt-2">
                <div className="px-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  View &amp; Tools
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onToggleDarkCanvas();
                    setMobileMoreOpen(false);
                  }}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 hover:bg-muted"
                >
                  <span className="flex items-center gap-3">
                    {darkCanvas ? (
                      <SunGlyph className="size-4 text-muted-foreground" />
                    ) : (
                      <MoonGlyph className="size-4 text-muted-foreground" />
                    )}
                    <span>{darkCanvas ? "Light email canvas" : "Dark email canvas"}</span>
                  </span>
                  {darkCanvas && (
                    <span className="text-xs font-medium text-primary">On</span>
                  )}
                </button>
                <div className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-3">
                  <span className="flex items-center gap-3">
                    <Icon name="FileText" className="size-4 text-muted-foreground" />
                    <span>View as</span>
                  </span>
                  <div className="inline-flex shrink-0 items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        if (plainOnly) onTogglePlainOnly();
                        setMobileMoreOpen(false);
                      }}
                      className={cn(
                        "rounded px-2.5 py-1 font-medium transition-colors",
                        !plainOnly
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!plainOnly) onTogglePlainOnly();
                        setMobileMoreOpen(false);
                      }}
                      className={cn(
                        "rounded px-2.5 py-1 font-medium transition-colors",
                        plainOnly
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Plain
                    </button>
                    <button
                      type="button"
                      disabled={rawLoading}
                      onClick={() => {
                        setMobileMoreOpen(false);
                        onOpenRaw(detail.id);
                      }}
                      className="rounded px-2.5 py-1 font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                    >
                      {rawLoading ? "…" : "Raw"}
                    </button>
                  </div>
                </div>
                {!plainOnly && (isEmailScaled || !fitToWidth) && (
                  <button
                    type="button"
                    onClick={() => {
                      setFitToWidth((v) => !v);
                      setMobileMoreOpen(false);
                    }}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 hover:bg-muted"
                  >
                    <span className="flex items-center gap-3">
                      <Icon name="Eye" className="size-4 text-muted-foreground" />
                      <span>
                        {fitToWidth ? "Original width (100%)" : "Fit email to screen"}
                      </span>
                    </span>
                    <span className="text-xs font-medium text-primary">
                      {fitToWidth ? "Fit" : "100%"}
                    </span>
                  </button>
                )}
                {detail.hasUnsubscribe && (
                  <button
                    type="button"
                    disabled={unsubBusy}
                    onClick={() => {
                      setMobileMoreOpen(false);
                      onUnsubscribe(detail.id);
                    }}
                    className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 hover:bg-muted disabled:opacity-50"
                  >
                    <BellOffGlyph className="size-4 text-muted-foreground" />
                    <span>{unsubBusy ? "Unsubscribing…" : "Unsubscribe"}</span>
                  </button>
                )}
                {detail.gmailUrl && (
                  <a
                    href={detail.gmailUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setMobileMoreOpen(false)}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 hover:bg-muted"
                  >
                    <span className="flex items-center gap-3">
                      <Icon name="ExternalLink" className="size-4 text-muted-foreground" />
                      <span>Open in Gmail</span>
                    </span>
                    <span className="text-xs text-muted-foreground">↗</span>
                  </a>
                )}
              </div>
            </SwipeToDismissSheetContent>
          </ResponsiveDrawerShell>

          <ResponsiveDrawerShell
            open={snoozeMenuOpen}
            onOpenChange={(open) => {
              if (!open && snoozeMenuOpen) onToggleSnoozeMenu();
            }}
            srLabel="Snooze message"
          >
            <SwipeToDismissSheetContent
              onDismiss={() => {
                if (snoozeMenuOpen) onToggleSnoozeMenu();
              }}
              className="space-y-2 px-4 pb-4 pt-1"
            >
              <div className="text-sm font-semibold text-foreground">
                Snooze until
              </div>
              <div className="flex flex-col gap-1.5">
                {snoozePresets.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => onSnooze(detail.id, p.untilMs)}
                    className="flex min-h-11 items-center justify-between rounded-md border border-border bg-card px-3 text-left text-sm font-medium text-foreground hover:bg-muted"
                  >
                    <span>{p.label}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {formatFullDate(p.untilMs)}
                    </span>
                  </button>
                ))}
                {detail.snoozedUntil && (
                  <button
                    type="button"
                    onClick={() => onSnooze(detail.id, null)}
                    className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-primary hover:bg-muted"
                  >
                    Unsnooze now
                  </button>
                )}
              </div>
            </SwipeToDismissSheetContent>
          </ResponsiveDrawerShell>

          <ResponsiveDrawerShell
            open={scopeMenuFor !== null}
            onOpenChange={(open) => {
              if (!open) onSetScopeMenuFor(null);
            }}
            srLabel="Choose filter rule scope"
          >
            {scopeMenuFor && (
              <SwipeToDismissSheetContent
                onDismiss={() => onSetScopeMenuFor(null)}
                className="space-y-2.5 px-4 pb-4 pt-1"
              >
                <div className="text-sm font-semibold text-foreground">
                  {scopeMenuFor === "spam"
                    ? "Spam + Unsubscribe + Filter by:"
                    : "Ignore + Filter by:"}
                </div>
                {detail.suggestedRule.isSecurityCode && (
                  <div className="rounded-md border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                    <strong>2FA / security code protection:</strong> restricted
                    to <strong>Sender + Subject</strong> so future verification
                    codes are never blocked.
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  {matchTypeOptions.map((opt) => {
                    const isDefault =
                      opt.type === detail.suggestedRule.matchType;
                    const lockedBySecurityGuard =
                      Boolean(detail.suggestedRule.isSecurityCode) &&
                      opt.type !== "sender_subject";
                    return (
                      <button
                        key={opt.type}
                        type="button"
                        disabled={lockedBySecurityGuard || actionBusy}
                        onClick={() => {
                          if (Date.now() < scopeSheetGuardUntilRef.current) {
                            return;
                          }
                          onAction(detail.id, scopeMenuFor, opt.type);
                        }}
                        className={cn(
                          "flex min-h-12 flex-col items-start justify-center rounded-md border px-3 py-2 text-left transition-colors disabled:opacity-45",
                          isDefault
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border bg-card text-foreground hover:bg-muted",
                        )}
                      >
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <span>{opt.label}</span>
                          {isDefault && (
                            <span className="rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                              Default
                            </span>
                          )}
                        </div>
                        <span className="max-w-full truncate text-xs text-muted-foreground">
                          {opt.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </SwipeToDismissSheetContent>
            )}
          </ResponsiveDrawerShell>

          <ResponsiveDrawerShell
            open={aiReplyPromptOpen}
            onOpenChange={setAiReplyPromptOpen}
            srLabel="AI Reply instructions"
          >
            <SwipeToDismissSheetContent
              onDismiss={() => setAiReplyPromptOpen(false)}
              className="space-y-3 px-4 pb-4 pt-1"
            >
              <div className="text-sm font-semibold text-foreground">
                AI Reply Tone
              </div>
              <div className="flex flex-wrap gap-2">
                {AI_REPLY_CHIPS.map((chip) => (
                  <Button
                    key={chip}
                    size="sm"
                    variant="secondary"
                    className="h-10 px-3 text-xs"
                    onClick={() => runAiReply(chip)}
                  >
                    {chip}
                  </Button>
                ))}
              </div>
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  runAiReply(aiReplyInstruction);
                }}
              >
                <Input
                  value={aiReplyInstruction}
                  onChange={(e) => setAiReplyInstruction(e.target.value)}
                  placeholder="Custom instruction (e.g. propose Tuesday 3pm)…"
                  className="h-11 text-base"
                />
                <Button size="sm" type="submit" className="h-11 text-sm">
                  Draft AI Reply
                </Button>
              </form>
            </SwipeToDismissSheetContent>
          </ResponsiveDrawerShell>
        </>
      )}
    </div>
  );
};
