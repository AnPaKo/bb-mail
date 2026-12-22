import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  classifyAttachmentPreview,
  formatSize,
  type AttachmentPreviewTarget,
} from "./format.js";

interface AttachmentPreviewDialogProps {
  target: AttachmentPreviewTarget | null;
  onClose: () => void;
}

const base64ToBlob = (b64: string, mimeType: string): Blob => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "application/octet-stream" });
};

const base64ToUtf8 = (b64: string): string => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
};

const MAX_TEXT_PREVIEW_BYTES = 1_500_000;

export const AttachmentPreviewDialog = ({
  target,
  onClose,
}: AttachmentPreviewDialogProps) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textTruncated, setTextTruncated] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);

  const kind = useMemo(
    () => (target ? classifyAttachmentPreview(target) : "other"),
    [target],
  );

  // Build temporary Blob URL when previewing a local draft/compose attachment (base64)
  useEffect(() => {
    if (!target || !target.contentBase64 || target.inlineUrl) {
      setLocalObjectUrl(null);
      return;
    }
    const effectiveMime =
      kind === "pdf"
        ? "application/pdf"
        : kind === "text"
          ? "text/plain; charset=utf-8"
          : target.mimeType || "application/octet-stream";
    let url: string | null = null;
    try {
      const blob = base64ToBlob(target.contentBase64, effectiveMime);
      url = URL.createObjectURL(blob);
      setLocalObjectUrl(url);
    } catch {
      setLocalObjectUrl(null);
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [target, kind]);

  const effectiveInlineUrl = target?.inlineUrl || localObjectUrl || undefined;
  const effectiveDownloadUrl = target?.downloadUrl || localObjectUrl || undefined;

  // Reset frame spinner when switching files
  useEffect(() => {
    setFrameLoaded(false);
    setCopied(false);
  }, [target]);

  // Fetch or decode text-like attachments
  useEffect(() => {
    if (!target || kind !== "text") {
      setTextContent(null);
      setTextError(null);
      setTextLoading(false);
      setTextTruncated(false);
      return;
    }

    let cancelled = false;
    setTextLoading(true);
    setTextError(null);
    setTextContent(null);
    setTextTruncated(false);

    const formatDecodedText = (raw: string): string => {
      let text = raw;
      if (text.length > MAX_TEXT_PREVIEW_BYTES) {
        text = text.slice(0, MAX_TEXT_PREVIEW_BYTES);
        setTextTruncated(true);
      }
      if (/\.json$/i.test(target.filename) || target.mimeType.toLowerCase() === "application/json") {
        try {
          return JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          return text;
        }
      }
      return text;
    };

    if (target.contentBase64) {
      try {
        const decoded = base64ToUtf8(target.contentBase64);
        if (!cancelled) {
          setTextContent(formatDecodedText(decoded));
          setTextLoading(false);
        }
      } catch (e) {
        if (!cancelled) {
          setTextError(String(e));
          setTextLoading(false);
        }
      }
      return () => {
        cancelled = true;
      };
    }

    if (!target.inlineUrl) {
      setTextError("Preview unavailable for this attachment.");
      setTextLoading(false);
      return;
    }

    const controller = new AbortController();
    void fetch(target.inlineUrl, {
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.text();
        if (!cancelled) {
          setTextContent(formatDecodedText(raw));
          setTextLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled && (err as { name?: string })?.name !== "AbortError") {
          setTextError(
            err instanceof Error ? err.message : "Failed to load preview",
          );
          setTextLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [target, kind]);

  // Extra Escape guard so pressing Esc always dismisses the preview immediately
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, onClose]);

  const handleCopyText = async () => {
    if (!textContent) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const badgeLabel =
    kind === "pdf"
      ? "PDF"
      : kind === "text"
        ? (target?.filename.split(".").pop()?.toUpperCase().slice(0, 6) || "TXT")
        : kind === "audio"
          ? "AUDIO"
          : kind === "video"
            ? "VIDEO"
            : "FILE";

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideCloseButton
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          closeBtnRef.current?.focus();
        }}
        className="flex h-[86dvh] w-[96vw] max-w-5xl flex-col gap-0 overflow-hidden p-0 md:h-[90vh] md:w-[92vw]"
      >
        {target && (
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2 sm:px-4">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary">
                  {badgeLabel}
                </span>
                <DialogTitle className="min-w-0 truncate text-xs font-semibold sm:text-sm">
                  {target.filename}
                </DialogTitle>
                <span className="shrink-0 text-[11px] font-normal text-muted-foreground">
                  ({formatSize(target.size)})
                </span>
              </div>
              <DialogDescription className="sr-only">
                Attachment preview for {target.filename}
              </DialogDescription>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {kind === "text" && textContent !== null && (
                  <>
                    <Button
                      size="sm"
                      variant={wrap ? "secondary" : "ghost"}
                      onClick={() => setWrap((v) => !v)}
                      className="h-7 px-2.5 text-xs"
                    >
                      Wrap
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleCopyText()}
                      className="h-7 px-2.5 text-xs"
                    >
                      {copied ? "Copied ✓" : "Copy"}
                    </Button>
                  </>
                )}
                {kind === "pdf" && effectiveInlineUrl && (
                  <a
                    href={effectiveInlineUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                    title="Open PDF in new tab"
                  >
                    Open ↗
                  </a>
                )}
                {effectiveDownloadUrl && (
                  <a
                    href={effectiveDownloadUrl}
                    download={target.filename}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                    title="Download file"
                  >
                    <Icon name="Download" className="size-3.5" />
                    Download
                  </a>
                )}
                <button
                  ref={closeBtnRef}
                  type="button"
                  onClick={onClose}
                  title="Close (Esc)"
                  aria-label="Close attachment preview"
                  className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
              {kind === "pdf" && effectiveInlineUrl && (
                <>
                  {!frameLoaded && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/85 text-xs text-muted-foreground">
                      <span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                      <span>Loading PDF…</span>
                    </div>
                  )}
                  <iframe
                    src={`${effectiveInlineUrl}#view=FitH`}
                    title={target.filename}
                    onLoad={() => setFrameLoaded(true)}
                    className="h-full w-full border-0 bg-white"
                  />
                </>
              )}

              {kind === "text" && (
                <div className="h-full w-full overflow-auto p-4">
                  {textLoading ? (
                    <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
                      <span className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                      <span>Loading preview…</span>
                    </div>
                  ) : textError ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                      <p>Could not load text preview ({textError}).</p>
                      {effectiveDownloadUrl && (
                        <a
                          href={effectiveDownloadUrl}
                          download={target.filename}
                          className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                        >
                          Download {target.filename}
                        </a>
                      )}
                    </div>
                  ) : (
                    <>
                      {textTruncated && (
                        <div className="mb-3 rounded border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200">
                          Showing first 1.5 MB. Click <strong>Download</strong>{" "}
                          for the full file.
                        </div>
                      )}
                      <pre
                        className={cn(
                          "select-text font-mono text-xs leading-relaxed text-foreground",
                          wrap
                            ? "whitespace-pre-wrap break-words"
                            : "whitespace-pre",
                        )}
                      >
                        {textContent}
                      </pre>
                    </>
                  )}
                </div>
              )}

              {kind === "audio" && effectiveInlineUrl && (
                <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
                  <div className="flex size-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                    <Icon name="Volume2" className="size-8" />
                  </div>
                  <div className="max-w-md truncate text-sm font-medium text-foreground">
                    {target.filename}
                  </div>
                  <audio
                    controls
                    src={effectiveInlineUrl}
                    className="w-full max-w-md"
                  />
                </div>
              )}

              {kind === "video" && effectiveInlineUrl && (
                <div className="flex h-full items-center justify-center bg-black p-2">
                  <video
                    controls
                    playsInline
                    src={effectiveInlineUrl}
                    className="max-h-full max-w-full rounded"
                  />
                </div>
              )}

              {(kind === "other" || !effectiveInlineUrl) && kind !== "text" && (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                  <div className="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                    <Icon name="Paperclip" className="size-7" />
                  </div>
                  <div className="max-w-md space-y-1">
                    <div className="truncate text-sm font-semibold text-foreground">
                      {target.filename}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {target.mimeType || "Binary file"} ·{" "}
                      {formatSize(target.size)}
                    </div>
                    <p className="pt-1 text-xs text-muted-foreground">
                      Inline preview is not available for this file type.
                    </p>
                  </div>
                  {effectiveDownloadUrl && (
                    <a
                      href={effectiveDownloadUrl}
                      download={target.filename}
                      className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      <Icon name="Download" className="size-3.5" />
                      Download file
                    </a>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
