import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4.0;
const ZOOM_STEP = 1.2;
const MAX_TEXT_PREVIEW_BYTES = 1_500_000;

const clampZoom = (v: number): number =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(v * 100) / 100));

const base64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const base64ToBlob = (b64: string, mimeType: string): Blob => {
  const bytes = base64ToBytes(b64);
  return new Blob([bytes.buffer as ArrayBuffer], {
    type: mimeType || "application/octet-stream",
  });
};

const base64ToUtf8 = (b64: string): string =>
  new TextDecoder("utf-8", { fatal: false }).decode(base64ToBytes(b64));

export const AttachmentPreviewDialog = ({
  target,
  onClose,
}: AttachmentPreviewDialogProps) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [textTruncated, setTextTruncated] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);

  // Zoom state: for PDF null = FitH, number = explicit %; for text 1.0 = 100%
  const [pdfZoom, setPdfZoom] = useState<number | null>(null);
  const [textZoom, setTextZoom] = useState<number>(1.0);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);

  const kind = useMemo(
    () => (target ? classifyAttachmentPreview(target) : "other"),
    [target],
  );
  const supportsZoom = kind === "pdf" || kind === "text";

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

  const pdfIframeSrc = useMemo(() => {
    if (!effectiveInlineUrl || kind !== "pdf") return undefined;
    if (pdfZoom === null) return `${effectiveInlineUrl}#view=FitH`;
    return `${effectiveInlineUrl}#zoom=${Math.round(pdfZoom * 100)}`;
  }, [effectiveInlineUrl, kind, pdfZoom]);

  const handleZoomIn = useCallback(() => {
    if (kind === "pdf") {
      setPdfZoom((z) => clampZoom((z ?? 1.0) * ZOOM_STEP));
    } else if (kind === "text") {
      setTextZoom((z) => clampZoom(z * ZOOM_STEP));
    }
  }, [kind]);

  const handleZoomOut = useCallback(() => {
    if (kind === "pdf") {
      setPdfZoom((z) => clampZoom((z ?? 1.0) / ZOOM_STEP));
    } else if (kind === "text") {
      setTextZoom((z) => clampZoom(z / ZOOM_STEP));
    }
  }, [kind]);

  const handleZoomReset = useCallback(() => {
    if (kind === "pdf") {
      setPdfZoom(null);
    } else if (kind === "text") {
      setTextZoom(1.0);
    }
  }, [kind]);

  // Reset state when switching files
  useEffect(() => {
    setFrameLoaded(false);
    setCopied(false);
    setPdfZoom(null);
    setTextZoom(1.0);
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
      if (
        /\.json$/i.test(target.filename) ||
        target.mimeType.toLowerCase() === "application/json"
      ) {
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

  // Keyboard shortcuts: Esc to close, +/= to zoom in, -/_ to zoom out, 0 to reset
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (!supportsZoom) return;
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        e.stopPropagation();
        handleZoomIn();
      } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        e.stopPropagation();
        handleZoomOut();
      } else if (e.key === "0" || e.code === "Numpad0") {
        e.preventDefault();
        e.stopPropagation();
        handleZoomReset();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [target, onClose, supportsZoom, handleZoomIn, handleZoomOut, handleZoomReset]);

  // Mouse wheel zoom on Text/Code (Ctrl/Cmd + Wheel or trackpad pinch; PDF iframe handles Ctrl+Wheel natively)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!target || kind !== "text" || !el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setTextZoom((z) => clampZoom(z * factor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [target, kind]);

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

  const activeZoom = kind === "pdf" ? (pdfZoom ?? 1.0) : textZoom;
  const zoomLabel =
    kind === "pdf" && pdfZoom === null
      ? "Fit"
      : `${Math.round(activeZoom * 100)}%`;

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideCloseButton
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          closeBtnRef.current?.focus();
        }}
        className="flex h-[96dvh] w-[98vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[96vh] sm:w-[97vw] sm:max-w-none"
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
                {supportsZoom && (
                  <div
                    className="inline-flex items-center overflow-hidden rounded-md border border-border bg-background"
                    title="Zoom: + / - / 0 keys or Ctrl+Wheel"
                  >
                    <button
                      type="button"
                      onClick={handleZoomOut}
                      disabled={activeZoom <= MIN_ZOOM}
                      aria-label="Zoom out"
                      title="Zoom out (-)"
                      className="flex h-7 w-7 items-center justify-center text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      onClick={handleZoomReset}
                      title="Reset zoom (0)"
                      className="h-7 min-w-[46px] border-x border-border px-1.5 text-center font-mono text-[11px] tabular-nums text-foreground hover:bg-muted"
                    >
                      {zoomLabel}
                    </button>
                    <button
                      type="button"
                      onClick={handleZoomIn}
                      disabled={activeZoom >= MAX_ZOOM}
                      aria-label="Zoom in"
                      title="Zoom in (+)"
                      className="flex h-7 w-7 items-center justify-center text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                )}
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

            <div
              ref={scrollContainerRef}
              className="relative min-h-0 flex-1 overflow-auto bg-background"
            >
              {kind === "pdf" && pdfIframeSrc && (
                <>
                  {!frameLoaded && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-background/85 text-xs text-muted-foreground">
                      <span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                      <span>Loading PDF…</span>
                    </div>
                  )}
                  <iframe
                    key={pdfIframeSrc}
                    src={pdfIframeSrc}
                    title={target.filename}
                    onLoad={() => setFrameLoaded(true)}
                    className="h-full w-full border-0 bg-white"
                  />
                </>
              )}

              {kind === "text" && (
                <div className="min-h-full w-full bg-background p-4 sm:p-6">
                  {textLoading ? (
                    <div className="flex h-[70vh] items-center justify-center gap-2 text-xs text-muted-foreground">
                      <span className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                      <span>Loading preview…</span>
                    </div>
                  ) : textError ? (
                    <div className="flex h-[70vh] flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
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
                        style={{
                          fontSize: `${Math.max(9, Math.round(13 * textZoom))}px`,
                          lineHeight: 1.55,
                        }}
                        className={cn(
                          "select-text font-mono text-foreground",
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
                <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-6">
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
                <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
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
