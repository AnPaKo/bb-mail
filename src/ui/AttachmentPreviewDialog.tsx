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

interface PdfJsViewport {
  width: number;
  height: number;
}

interface PdfJsRenderTask {
  promise: Promise<void>;
  cancel: () => void;
}

interface PdfJsPage {
  getViewport: (opts: { scale: number }) => PdfJsViewport;
  render: (opts: {
    canvasContext: CanvasRenderingContext2D;
    canvas: HTMLCanvasElement;
    viewport: PdfJsViewport;
  }) => PdfJsRenderTask;
}

interface PdfJsDocument {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfJsPage>;
}

interface PdfJsModule {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (params: { data: Uint8Array; useWorkerFetch?: boolean }) => {
    promise: Promise<PdfJsDocument>;
    destroy: () => Promise<void>;
  };
}

const PDFJS_MODULE_URL = "/api/v1/plugins/email/http/pdfjs/pdf.min.mjs";
const PDFJS_WORKER_URL = "/api/v1/plugins/email/http/pdfjs/pdf.worker.min.mjs";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4.0;
const ZOOM_STEP = 1.18;
const MAX_TEXT_PREVIEW_BYTES = 1_500_000;

let cachedPdfJsPromise: Promise<PdfJsModule> | null = null;
const loadRuntimePdfJs = (): Promise<PdfJsModule> => {
  if (!cachedPdfJsPromise) {
    const runtimeUrl = PDFJS_MODULE_URL;
    cachedPdfJsPromise = (
      import(/* @vite-ignore */ runtimeUrl) as Promise<PdfJsModule>
    )
      .then((mod) => {
        if (mod.GlobalWorkerOptions) {
          mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        }
        return mod;
      })
      .catch((err) => {
        cachedPdfJsPromise = null;
        throw err;
      });
  }
  return cachedPdfJsPromise;
};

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

interface PdfPageCanvasProps {
  pdf: PdfJsDocument;
  pageNumber: number;
  scale: number;
}

const PdfPageCanvas = ({ pdf, pageNumber, scale }: PdfPageCanvasProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: PdfJsRenderTask | null = null;

    const timer = window.setTimeout(() => {
      void pdf
        .getPage(pageNumber)
        .then((page) => {
          if (cancelled) return;
          const viewport = page.getViewport({ scale });
          setDims({ w: Math.ceil(viewport.width), h: Math.ceil(viewport.height) });
          const canvas = canvasRef.current;
          if (!canvas) return;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;

          const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
          canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
          canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
          canvas.style.width = `${Math.ceil(viewport.width)}px`;
          canvas.style.height = `${Math.ceil(viewport.height)}px`;

          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderTask = page.render({
            canvasContext: ctx,
            canvas,
            viewport,
          });
          return renderTask.promise.catch(() => {
            // Cancelled render on rapid zoom change — expected
          });
        })
        .catch(() => {
          // Ignore errors after document unmount
        });
    }, 35);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdf, pageNumber, scale]);

  return (
    <div className="relative mx-auto flex flex-col items-center">
      <div
        className="overflow-hidden rounded-sm bg-white shadow-md ring-1 ring-black/15"
        style={dims ? { width: dims.w, height: dims.h } : undefined}
      >
        <canvas ref={canvasRef} className="block" />
      </div>
      {pdf.numPages > 1 && (
        <span className="mt-1.5 text-[11px] tabular-nums text-muted-foreground">
          Page {pageNumber} / {pdf.numPages}
        </span>
      )}
    </div>
  );
};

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

  // Runtime PDF.js canvas viewer state (never traps Esc or keyboard shortcuts!)
  const [pdfDoc, setPdfDoc] = useState<PdfJsDocument | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfFallbackIframe, setPdfFallbackIframe] = useState(false);
  const [pdfBaseWidth, setPdfBaseWidth] = useState<number>(612);
  const [fitScale, setFitScale] = useState<number>(1.25);

  const [zoom, setZoom] = useState<number>(1.0);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);

  const kind = useMemo(
    () => (target ? classifyAttachmentPreview(target) : "other"),
    [target],
  );
  const supportsZoom =
    (kind === "pdf" && !pdfFallbackIframe) || kind === "text";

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

  const computeFitPdfScale = useCallback((pageWidthPts: number): number => {
    const containerW =
      scrollContainerRef.current?.clientWidth ?? window.innerWidth * 0.92;
    const usableW = Math.max(280, containerW - 48);
    return clampZoom(Math.min(1.85, usableW / Math.max(200, pageWidthPts)));
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoom((z) => clampZoom(z * ZOOM_STEP));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((z) => clampZoom(z / ZOOM_STEP));
  }, []);

  const handleZoomReset = useCallback(() => {
    if (kind === "pdf") {
      const next = computeFitPdfScale(pdfBaseWidth);
      setFitScale(next);
      setZoom(next);
    } else {
      setZoom(1.0);
    }
  }, [kind, computeFitPdfScale, pdfBaseWidth]);

  useEffect(() => {
    setCopied(false);
    setZoom(1.0);
    setPdfFallbackIframe(false);
  }, [target]);

  // Load PDF via server-served pdfjs-dist (0 bytes in frontend bundle, real Web Worker, zero Esc trap!)
  useEffect(() => {
    if (!target || kind !== "pdf") {
      setPdfDoc(null);
      setPdfLoading(false);
      setPdfFallbackIframe(false);
      return;
    }

    let cancelled = false;
    let activeTask: { destroy: () => Promise<void> } | null = null;
    const controller = new AbortController();

    setPdfLoading(true);
    setPdfDoc(null);
    setPdfFallbackIframe(false);

    void (async () => {
      try {
        let dataBytes: Uint8Array;
        if (target.contentBase64) {
          dataBytes = base64ToBytes(target.contentBase64);
        } else if (target.inlineUrl) {
          const res = await fetch(target.inlineUrl, {
            credentials: "same-origin",
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          dataBytes = new Uint8Array(await res.arrayBuffer());
        } else {
          throw new Error("Missing PDF source");
        }

        const pdfjs = await loadRuntimePdfJs();
        if (cancelled) return;

        const loadingTask = pdfjs.getDocument({
          data: dataBytes,
          useWorkerFetch: false,
        });
        activeTask = loadingTask;
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }

        const firstPage = await doc.getPage(1);
        const baseViewport = firstPage.getViewport({ scale: 1 });
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        setPdfBaseWidth(baseViewport.width);
        const initialFit = computeFitPdfScale(baseViewport.width);
        setFitScale(initialFit);
        setZoom(initialFit);
        setPdfDoc(doc);
        setPdfLoading(false);
      } catch (err) {
        if (cancelled || (err as { name?: string })?.name === "AbortError") {
          return;
        }
        setPdfFallbackIframe(true);
        setPdfLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (activeTask) {
        void activeTask.destroy().catch(() => {});
      }
    };
  }, [target, kind, computeFitPdfScale]);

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

  // Keyboard shortcuts: Esc ALWAYS closes (even after clicking/scrolling inside PDF!), +/-/0 zoom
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

  // Mouse wheel zoom (Ctrl/Cmd + Wheel or trackpad pinch) on both PDF canvas and Text
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!target || !supportsZoom || !el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom((z) => clampZoom(z * factor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [target, supportsZoom]);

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

  const zoomPercent = Math.round(zoom * 100);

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
                {kind === "pdf" && pdfDoc && (
                  <span className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground sm:inline">
                    {pdfDoc.numPages}{" "}
                    {pdfDoc.numPages === 1 ? "page" : "pages"}
                  </span>
                )}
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
                      disabled={zoom <= MIN_ZOOM}
                      aria-label="Zoom out"
                      title="Zoom out (-)"
                      className="flex h-7 w-7 items-center justify-center text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      onClick={handleZoomReset}
                      title={
                        kind === "pdf"
                          ? `Reset to fit (${Math.round(fitScale * 100)}%) — press 0`
                          : "Reset to 100% — press 0"
                      }
                      className="h-7 min-w-[48px] border-x border-border px-1.5 text-center font-mono text-[11px] tabular-nums text-foreground hover:bg-muted"
                    >
                      {zoomPercent}%
                    </button>
                    <button
                      type="button"
                      onClick={handleZoomIn}
                      disabled={zoom >= MAX_ZOOM}
                      aria-label="Zoom in"
                      title="Zoom in (+)"
                      className="flex h-7 w-7 items-center justify-center text-sm font-medium text-foreground hover:bg-muted disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                )}
                {kind === "pdf" && !pdfFallbackIframe && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={handleZoomReset}
                    title="Fit page width (0)"
                    className="h-7 px-2 text-xs"
                  >
                    Fit
                  </Button>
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
              className="relative min-h-0 flex-1 overflow-auto bg-muted/25"
            >
              {kind === "pdf" && !pdfFallbackIframe && (
                <div className="min-h-full w-full p-3 sm:p-5">
                  {pdfLoading ? (
                    <div className="flex h-[70vh] flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                      <span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" />
                      <span>Rendering PDF…</span>
                    </div>
                  ) : pdfDoc ? (
                    <div className="flex flex-col items-center gap-4">
                      {Array.from(
                        { length: pdfDoc.numPages },
                        (_, idx) => idx + 1,
                      ).map((pageNum) => (
                        <PdfPageCanvas
                          key={`${target.filename}-p${pageNum}`}
                          pdf={pdfDoc}
                          pageNumber={pageNum}
                          scale={zoom}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              {kind === "pdf" && pdfFallbackIframe && effectiveInlineUrl && (
                <iframe
                  src={`${effectiveInlineUrl}#view=FitH`}
                  title={target.filename}
                  className="h-full w-full border-0 bg-white"
                />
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
                          fontSize: `${Math.max(9, Math.round(13 * zoom))}px`,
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
