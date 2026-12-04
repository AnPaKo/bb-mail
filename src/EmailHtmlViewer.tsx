import DOMPurify from "dompurify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LightboxImage } from "./ImageLightbox.js";
import { computeEmailFitScale } from "./ui/email-scale.js";

interface EmailHtmlViewerProps {
  html: string | null;
  text: string | null;
  darkCanvas: boolean;
  plainOnly: boolean;
  autoHeight?: boolean;
  fitToWidth?: boolean;
  onScaledChange?: (scaled: boolean) => void;
  onImageClick?: (images: LightboxImage[], index: number) => void;
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const textToHtml = (text: string): string => {
  // Linkify raw URLs BEFORE escaping so HTML entities or trailing punctuation aren't absorbed into href
  const urlRe = /https?:\/\/[^\s<>"']+/gi;
  let out = "";
  let lastIdx = 0;
  for (const match of text.matchAll(urlRe)) {
    const start = match.index ?? 0;
    let url = match[0]!;
    // Strip trailing punctuation like ).,;:!?
    const trimmed = url.replace(/[.,;:!?)\]}]+$/, "");
    const suffix = url.slice(trimmed.length);
    url = trimmed;
    out += escapeHtml(text.slice(lastIdx, start));
    const safeHref = escapeHtml(url);
    out += `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>${escapeHtml(suffix)}`;
    lastIdx = start + match[0]!.length;
  }
  out += escapeHtml(text.slice(lastIdx));
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.55;white-space:pre-wrap;word-break:break-word;">${out}</body></html>`;
};

const ATTACHMENT_PATH = "/api/v1/plugins/email/http/attachment";
const ATTACHMENT_PREFIX = `${ATTACHMENT_PATH}?`;
const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|bmp|x-icon|avif);base64,[a-z0-9+/=\s]+$/i;

const isSafeEmailUrl = (
  raw: string,
  origin: string,
  allowMailto: boolean,
): boolean => {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#")) return allowMailto;
  if (trimmed.toLowerCase().startsWith("data:")) {
    return SAFE_DATA_IMAGE_RE.test(trimmed);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, origin || "https://example.invalid");
  } catch {
    return false;
  }
  const proto = parsed.protocol.toLowerCase();
  if (allowMailto && proto === "mailto:") return true;
  if (proto !== "https:" && proto !== "http:") return false;
  // Block ALL same-origin requests except our strict attachment endpoint (stops relative, //, uppercase, & path bypasses)
  if (origin && parsed.origin.toLowerCase() === origin.toLowerCase()) {
    return parsed.pathname === ATTACHMENT_PATH;
  }
  return true;
};

const rewriteTrustedAttachmentUrls = (docHtml: string, origin: string): string => {
  if (!origin) return docHtml;
  return docHtml.replace(
    /(\bsrc\s*=\s*["'])\/api\/v1\/plugins\/email\/http\/attachment\?/gi,
    `$1${origin}${ATTACHMENT_PREFIX}`,
  );
};

const toDownloadUrl = (src: string): string => {
  try {
    const u = new URL(src, window.location.origin);
    u.searchParams.delete("inline");
    return u.toString();
  } catch {
    return src.replace(/([?&])inline=1(&?)/, (_m, p1: string, p2: string) =>
      p2 ? p1 : "",
    );
  }
};

let purifyHooksInstalled = false;
const ensurePurifyHooks = () => {
  if (purifyHooksInstalled || typeof window === "undefined") return;
  purifyHooksInstalled = true;
  // Strip CSS url(...) / @import inside <style> blocks to prevent same-origin or LAN probing
  DOMPurify.addHook("uponSanitizeElement", (node) => {
    if (node.nodeName === "STYLE" && node.textContent) {
      node.textContent = node.textContent
        .replace(/@import\b[^;]*;?/gi, "")
        .replace(/url\s*\([^)]*\)/gi, "none")
        .replace(/expression\s*\([^)]*\)/gi, "none");
    }
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    const origin = window.location?.origin ?? "";
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
    for (const attr of ["src", "href", "poster", "background"]) {
      const val = node.getAttribute(attr);
      if (!val) continue;
      if (!isSafeEmailUrl(val, origin, attr === "href")) {
        node.removeAttribute(attr);
      }
    }
    const srcset = node.getAttribute("srcset");
    if (srcset) {
      const safeCandidates = srcset
        .split(",")
        .map((part) => part.trim())
        .filter((part) => {
          const urlPart = part.split(/\s+/)[0] ?? "";
          return isSafeEmailUrl(urlPart, origin, false);
        });
      if (safeCandidates.length > 0) {
        node.setAttribute("srcset", safeCandidates.join(", "));
      } else {
        node.removeAttribute("srcset");
      }
    }
    const styleVal = node.getAttribute("style");
    if (styleVal && /(?:@import|expression\s*\(|javascript:|url\s*\()/i.test(styleVal)) {
      node.removeAttribute("style");
    }
  });
};

export const EmailHtmlViewer = ({
  html,
  text,
  darkCanvas,
  plainOnly,
  autoHeight = true,
  fitToWidth = true,
  onScaledChange,
  onImageClick,
}: EmailHtmlViewerProps) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const iframeResizeObserverRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef<number | null>(null);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const attachedDocRef = useRef<Document | null>(null);
  const applyingLayoutRef = useRef(false);
  const lastReportedScaledRef = useRef<boolean | null>(null);
  const onImageClickRef = useRef(onImageClick);
  onImageClickRef.current = onImageClick;
  const onScaledChangeRef = useRef(onScaledChange);
  onScaledChangeRef.current = onScaledChange;
  const fitToWidthRef = useRef(fitToWidth);
  fitToWidthRef.current = fitToWidth;
  const plainOnlyRef = useRef(plainOnly);
  plainOnlyRef.current = plainOnly;
  const autoHeightRef = useRef(autoHeight);
  autoHeightRef.current = autoHeight;
  const [contentHeight, setContentHeight] = useState(420);
  const docSeqRef = useRef(0);

  const { srcDoc, docToken } = useMemo(() => {
    docSeqRef.current += 1;
    const token = String(docSeqRef.current);
    ensurePurifyHooks();
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "";

    let doc: string;
    if (plainOnly || !html) {
      doc = textToHtml(text || "No message body.");
    } else {
      const sanitized = DOMPurify.sanitize(html, {
        WHOLE_DOCUMENT: true,
        FORBID_TAGS: [
          "script",
          "object",
          "embed",
          "form",
          "input",
          "button",
          "iframe",
          "frame",
          "frameset",
          "base",
          "svg",
          "math",
          "video",
          "audio",
        ],
        FORBID_ATTR: [
          "onerror",
          "onload",
          "onclick",
          "onmouseover",
          "onfocus",
          "onblur",
        ],
        ADD_ATTR: ["target", "rel"],
      });
      doc = rewriteTrustedAttachmentUrls(sanitized, origin);
    }

    const localAttSrc = origin ? `${origin}${ATTACHMENT_PATH}` : "";
    const csp = `default-src 'none'; img-src https: http: data: ${localAttSrc}; style-src 'unsafe-inline'; font-src https: data:;`;
    // Security meta tags MUST come at the start of <head> (before any external links/styles)
    const headStartMeta = `
      <base target="_blank">
      <meta name="referrer" content="no-referrer">
      <meta http-equiv="Content-Security-Policy" content="${csp}">
    `;
    // Layout & dark-mode overrides MUST come at the end of <head> so email <style> blocks
    // (e.g. html, body { height: 100% !important; overflow: hidden }) cannot clip auto-height
    const headEndStyle = `
      <style>
        html, body {
          margin: 0 !important;
          padding: 0 !important;
          height: auto !important;
          max-height: none !important;
          min-height: ${autoHeight ? "0 !important" : "100%"};
          font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
          line-height: 1.5;
          overflow-wrap: break-word;
          overflow-y: ${autoHeight ? "visible !important" : "auto !important"};
          background: ${darkCanvas ? "#14161a" : "#ffffff"};
          color: ${darkCanvas ? "#e5e7eb" : "#111827"};
          color-scheme: ${darkCanvas ? "dark" : "light"};
        }
        #bb-email-root {
          display: flow-root;
          padding: 16px 20px;
          box-sizing: border-box;
          overflow-x: auto;
          height: auto !important;
          max-height: none !important;
        }
        @media (max-width: 600px) {
          #bb-email-root {
            padding: 12px 14px;
            ${plainOnly ? "font-size: 15px; line-height: 1.6;" : ""}
          }
        }
        img { max-width: 100%; height: auto; }
        table { max-width: 100%; }
        pre { white-space: pre-wrap; overflow-x: auto; }
        a { color: ${darkCanvas ? "#60a5fa" : "#1d4ed8"}; }
        ${
          darkCanvas
            ? `
        body, table, td, th, div, section, article, p, span, li,
        h1, h2, h3, h4, h5, h6, blockquote, pre, code, font, strong, b, em, i, small {
          background-color: #14161a !important;
          background-image: none !important;
          color: #e5e7eb !important;
          border-color: #2c313a !important;
        }
        a:not([style*="background"]), a:not([style*="background"]) span { color: #60a5fa !important; }
        `
            : ""
        }
      </style>
    `;

    let wrapped = doc;
    if (/<body[^>]*>/i.test(wrapped)) {
      wrapped = wrapped
        .replace(/<body([^>]*)>/i, `<body$1><div id="bb-email-root" data-bb-doc="${token}">`)
        .replace(/<\/body>/i, "</div></body>");
    } else {
      wrapped = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="bb-email-root" data-bb-doc="${token}">${wrapped}</div></body></html>`;
    }

    let finalDoc: string;
    if (/<head[^>]*>/i.test(wrapped)) {
      wrapped = wrapped.replace(/<head[^>]*>/i, (m) => `${m}${headStartMeta}`);
      if (/<\/head>/i.test(wrapped)) {
        finalDoc = wrapped.replace(/<\/head>/i, `${headEndStyle}</head>`);
      } else {
        finalDoc = wrapped.replace(/<head[^>]*>/i, (m) => `${m}${headEndStyle}`);
      }
    } else {
      finalDoc = `<!doctype html><html><head><meta charset="utf-8">${headStartMeta}${headEndStyle}</head>${wrapped}</html>`;
    }
    return { srcDoc: finalDoc, docToken: token };
  }, [html, text, darkCanvas, plainOnly, autoHeight]);

  const measureHeight = useCallback(() => {
    if (applyingLayoutRef.current) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const root = doc.getElementById("bb-email-root") ?? doc.body;
      if (!root) return;

      const curAutoHeight = autoHeightRef.current;
      const curFitToWidth = fitToWidthRef.current;
      const curPlainOnly = plainOnlyRef.current;

      applyingLayoutRef.current = true;
      try {
        // Reset previous transform to measure natural unscaled width cleanly
        root.style.transform = "";
        root.style.transformOrigin = "";
        root.style.width = "";
        root.style.overflowX = "";
        doc.documentElement.style.removeProperty("overflow-x");
        doc.documentElement.style.removeProperty("overflow-y");
        if (doc.body) {
          doc.body.style.removeProperty("overflow-x");
          doc.body.style.removeProperty("overflow-y");
          doc.body.style.removeProperty("height");
        }

        const containerWidth = Math.floor(iframe.clientWidth);
        const naturalWidth = Math.max(
          root.scrollWidth,
          doc.body ? doc.body.scrollWidth : 0,
        );

        // Pre-check whether we will widen #bb-email-root for scaling so responsive images
        // (img { max-width: 100%; height: auto }) settle at their true scaled layout height BEFORE measuring height
        const preCheck = computeEmailFitScale({
          contentWidth: naturalWidth,
          contentHeight: 80,
          containerWidth,
          plainOnly: curPlainOnly,
          fitToWidth: curFitToWidth,
        });
        if (preCheck.scale < 1) {
          root.style.width = `${naturalWidth}px`;
        }

        const bodyHeight = doc.body
          ? Math.max(
              Math.ceil(doc.body.getBoundingClientRect().height),
              doc.body.scrollHeight,
            )
          : 0;
        const naturalHeight = Math.max(
          Math.ceil(root.getBoundingClientRect().height),
          root.scrollHeight,
          bodyHeight,
          80,
        );

        const scaleResult = computeEmailFitScale({
          contentWidth: naturalWidth,
          contentHeight: naturalHeight,
          containerWidth,
          plainOnly: curPlainOnly,
          fitToWidth: curFitToWidth,
        });

        if (lastReportedScaledRef.current !== scaleResult.scaled) {
          lastReportedScaledRef.current = scaleResult.scaled;
          onScaledChangeRef.current?.(scaleResult.scaled);
        }

        if (scaleResult.scale < 1) {
          root.style.transformOrigin = "top left";
          root.style.transform = `scale(${scaleResult.scale})`;
          root.style.width = `${naturalWidth}px`;
          const fitsHorizontally =
            naturalWidth * scaleResult.scale <= containerWidth + 2;
          if (fitsHorizontally) {
            root.style.overflowX = "hidden";
            doc.documentElement.style.setProperty("overflow-x", "hidden", "important");
            if (doc.body) {
              doc.body.style.setProperty("overflow-x", "hidden", "important");
            }
          }
          if (doc.body) {
            doc.body.style.setProperty(
              "height",
              `${scaleResult.scaledHeight}px`,
              "important",
            );
            doc.body.style.setProperty("overflow-y", "hidden", "important");
          }
          if (curAutoHeight) {
            doc.documentElement.style.setProperty(
              "overflow-y",
              "hidden",
              "important",
            );
          }
        } else {
          root.style.width = "";
          if (curAutoHeight) {
            doc.documentElement.style.setProperty(
              "overflow-y",
              "hidden",
              "important",
            );
            if (doc.body) {
              doc.body.style.setProperty("overflow-y", "hidden", "important");
            }
          }
        }

        if (curAutoHeight) {
          const measured = scaleResult.scaledHeight;
          setContentHeight((prev) =>
            Math.abs(prev - measured) > 1 ? measured : prev,
          );
        }
      } finally {
        applyingLayoutRef.current = false;
      }
    } catch {
      // ignore cross-origin if sandbox blocks
    }
  }, []);

  const attachToDocument = useCallback((): boolean => {
    const iframe = iframeRef.current;
    try {
      const doc = iframe?.contentDocument;
      if (!doc || !doc.body) return false;
      const root = doc.getElementById("bb-email-root");
      if (!root || root.getAttribute("data-bb-doc") !== docToken) return false;

      measureHeight();

      if (attachedDocRef.current === doc) {
        return true;
      }
      attachedDocRef.current = doc;

      observerRef.current?.disconnect();
      const ro = new ResizeObserver(() => measureHeight());
      ro.observe(root);
      if (doc.body !== root) ro.observe(doc.body);
      observerRef.current = ro;

      // Wire click-to-lightbox on non-linked viewable images (skipping broken/tiny tracking pixels)
      const imgs = Array.from(doc.querySelectorAll("img"));
      const isViewableImg = (el: HTMLImageElement): boolean => {
        const src = el.currentSrc || el.getAttribute("src") || "";
        if (!src) return false;
        if (el.complete && el.naturalWidth === 0) return false;
        const w = el.naturalWidth || el.clientWidth;
        const h = el.naturalHeight || el.clientHeight;
        return w >= 48 || h >= 48;
      };

      const applyCursor = (img: HTMLImageElement) => {
        if (!onImageClickRef.current) return;
        const insideLink = Boolean(img.closest("a[href]"));
        if (!insideLink && isViewableImg(img)) {
          img.style.cursor = "zoom-in";
          img.title = img.title || "Click to inspect full-screen";
        }
      };

      for (const img of imgs) {
        if (!img.complete) {
          img.addEventListener(
            "load",
            () => {
              measureHeight();
              applyCursor(img);
            },
            { once: true },
          );
          img.addEventListener(
            "error",
            () => {
              measureHeight();
            },
            { once: true },
          );
        } else {
          applyCursor(img);
        }

        const insideLink = Boolean(img.closest("a[href]"));
        if (!insideLink && onImageClickRef.current) {
          img.addEventListener("click", (ev) => {
            if (!onImageClickRef.current || !isViewableImg(img)) return;
            ev.preventDefault();
            ev.stopPropagation();
            const viewable = imgs.filter(
              (el) => !el.closest("a[href]") && isViewableImg(el),
            );
            const gallery: LightboxImage[] = viewable.map((el, i) => {
              const src = el.currentSrc || el.getAttribute("src") || "";
              const alt = el.getAttribute("alt")?.trim();
              return {
                url: src,
                downloadUrl: toDownloadUrl(src),
                filename: alt || `image-${i + 1}.png`,
              };
            });
            const idx = Math.max(0, viewable.indexOf(img));
            if (gallery.length > 0) {
              onImageClickRef.current(gallery, idx);
            }
          });
        }
      }
      return true;
    } catch {
      return false;
    }
  }, [docToken, measureHeight]);

  const handleLoad = useCallback(() => {
    attachToDocument();
    measureHeight();
  }, [attachToDocument, measureHeight]);

  // Re-run fit-to-width scaling when iframe width changes or fitToWidth toggles
  useEffect(() => {
    measureHeight();
  }, [fitToWidth, measureHeight]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    iframeResizeObserverRef.current?.disconnect();
    const ro = new ResizeObserver(() => measureHeight());
    ro.observe(iframe);
    iframeResizeObserverRef.current = ro;
    return () => {
      ro.disconnect();
      iframeResizeObserverRef.current = null;
    };
  }, [measureHeight]);

  // Measure & observe as soon as srcDoc parses (do NOT wait for slow/hanging external images to fire iframe onLoad)
  useEffect(() => {
    attachedDocRef.current = null;
    lastReportedScaledRef.current = null;
    observerRef.current?.disconnect();
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);

    let cancelled = false;
    let attempts = 0;
    const pollUntilParsed = () => {
      if (cancelled) return;
      const attached = attachToDocument();
      if (!attached && attempts < 60) {
        attempts += 1;
        rafRef.current = requestAnimationFrame(pollUntilParsed);
      } else if (attached) {
        // Re-measure as layout/webfonts settle
        timersRef.current = [
          setTimeout(() => measureHeight(), 60),
          setTimeout(() => measureHeight(), 250),
          setTimeout(() => measureHeight(), 800),
        ];
      }
    };
    rafRef.current = requestAnimationFrame(pollUntilParsed);

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      observerRef.current?.disconnect();
      for (const t of timersRef.current) clearTimeout(t);
      timersRef.current = [];
    };
  }, [srcDoc, autoHeight, attachToDocument, measureHeight]);

  return (
    <iframe
      ref={iframeRef}
      title="Email body"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      onLoad={handleLoad}
      className={
        autoHeight
          ? "block w-full border-0 bg-transparent"
          : "absolute inset-0 block h-full w-full border-0 bg-transparent"
      }
      style={autoHeight ? { height: `${contentHeight}px` } : undefined}
    />
  );
};
