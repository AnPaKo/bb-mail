import PhotoSwipe, { type SlideData } from "photoswipe";
import { useEffect, useRef } from "react";
import { ensurePhotoSwipeStyles } from "./pswp-styles.js";

export interface LightboxImage {
  url: string;
  downloadUrl?: string;
  filename: string;
  size?: number;
}

interface ImageLightboxProps {
  images: LightboxImage[];
  initialIndex: number;
  onClose: () => void;
}

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|heic|heif|bmp|x-icon|vnd\.microsoft\.icon);base64,/i;

const formatBytes = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const isSafeLightboxHref = (rawUrl: string): boolean => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return true;
  try {
    const resolved = new URL(trimmed, window.location.origin);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return false;
    }
    if (resolved.origin === window.location.origin) {
      return resolved.pathname.startsWith(
        "/api/v1/plugins/email/http/attachment",
      );
    }
    return true;
  } catch {
    return false;
  }
};

const isSameOriginUrl = (rawUrl: string): boolean => {
  try {
    const resolved = new URL(rawUrl, window.location.origin);
    return resolved.origin === window.location.origin;
  } catch {
    return false;
  }
};

const dataUrlToBlob = (dataUrl: string): Blob | null => {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(0, commaIdx);
  const b64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  const mime = mimeMatch?.[1] || "image/jpeg";
  try {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
};

const sanitizeDownloadName = (raw: string, mime?: string): string => {
  const clean = raw
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .trim()
    .slice(0, 120);
  if (clean && /\.[a-z0-9]{2,5}$/i.test(clean)) return clean;
  const extFromMime =
    mime && mime.includes("/")
      ? mime.split("/")[1]!.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "")
      : "jpg";
  return `${clean || "image"}.${extFromMime || "jpg"}`;
};

const triggerBlobDownload = (blob: Blob, filename: string): void => {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
};

/**
 * Reliable cross-platform image download/save:
 * - Decodes data: URLs directly to Blob (browsers block target="_blank" on data: URLs)
 * - Fetches same-origin email attachments as Blob with credentials
 * - Uses native iOS/mobile Share Sheet (Save Image) when supported on touch devices,
 *   falling back cleanly to Blob <a download> on Desktop & non-share browsers
 * - Opens external cross-origin email images in a new tab safely
 */
const downloadLightboxImage = async (img: LightboxImage): Promise<void> => {
  const rawHref = img.downloadUrl ?? img.url;
  if (!isSafeLightboxHref(rawHref)) return;

  let blob: Blob | null = null;
  if (SAFE_DATA_IMAGE_RE.test(rawHref.trim())) {
    blob = dataUrlToBlob(rawHref.trim());
  } else if (isSameOriginUrl(rawHref)) {
    try {
      const res = await fetch(rawHref, { credentials: "same-origin" });
      if (res.ok) {
        blob = await res.blob();
      }
    } catch {
      blob = null;
    }
  }

  if (blob) {
    const filename = sanitizeDownloadName(img.filename, blob.type);
    const isTouch =
      typeof window !== "undefined" &&
      (window.matchMedia?.("(pointer: coarse)").matches ||
        /iPad|iPhone|iPod|Android/i.test(navigator.userAgent));

    if (
      isTouch &&
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function"
    ) {
      try {
        const file = new File([blob], filename, {
          type: blob.type || "image/jpeg",
        });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: filename });
          return;
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          return;
        }
      }
    }

    triggerBlobDownload(blob, filename);
    return;
  }

  if (isSameOriginUrl(rawHref)) {
    const a = document.createElement("a");
    a.href = rawHref;
    a.download = sanitizeDownloadName(img.filename);
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }

  window.open(rawHref, "_blank", "noopener,noreferrer");
};

const probeImageSize = (
  url: string,
  timeoutMs: number,
): Promise<{ w: number; h: number } | null> =>
  new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve(null);
      return;
    }
    const probe = new Image();
    probe.referrerPolicy = "no-referrer";
    let settled = false;
    const finish = (val: { w: number; h: number } | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(val);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    probe.onload = () => {
      if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        finish({ w: probe.naturalWidth, h: probe.naturalHeight });
      } else {
        finish(null);
      }
    };
    probe.onerror = () => finish(null);
    probe.src = url;
    if (probe.complete && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
      finish({ w: probe.naturalWidth, h: probe.naturalHeight });
    }
  });

const DOWNLOAD_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

export const ImageLightbox = ({
  images,
  initialIndex,
  onClose,
}: ImageLightboxProps) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const imagesRef = useRef(images);
  imagesRef.current = images;

  useEffect(() => {
    const items = imagesRef.current;
    if (!items || items.length === 0) {
      onCloseRef.current();
      return;
    }

    ensurePhotoSwipeStyles();

    const safeIndex = Math.max(0, Math.min(initialIndex, items.length - 1));
    const fallbackW =
      typeof window !== "undefined" ? Math.max(600, window.innerWidth) : 1200;
    const fallbackH =
      typeof window !== "undefined" ? Math.max(450, window.innerHeight) : 900;

    let cancelled = false;
    let pswp: PhotoSwipe | null = null;
    let closedNotified = false;

    const notifyClose = () => {
      if (closedNotified) return;
      closedNotified = true;
      onCloseRef.current();
    };

    const handleCaptureEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pswp && pswp.isOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        pswp.close();
      }
    };

    const launch = async () => {
      // Probe initial slide (and quickly probe sibling slides in parallel) so images open
      // at their exact true aspect ratio & clean fit scale on frame 1 (no distortion / wrong zoom).
      const dimsList = await Promise.all(
        items.map((img, i) =>
          probeImageSize(img.url, i === safeIndex ? 450 : 200),
        ),
      );
      if (cancelled) return;

      const dataSource: SlideData[] = items.map((img, i) => {
        const d = dimsList[i];
        return {
          src: img.url,
          alt: img.filename,
          width: d ? d.w : fallbackW,
          height: d ? d.h : fallbackH,
        };
      });

      pswp = new PhotoSwipe({
        dataSource,
        index: safeIndex,
        bgOpacity: 0.98,
        spacing: 0.08,
        wheelToZoom: true,
        // Never collapse & close the viewer when user pinches out to return to normal fit size!
        pinchToClose: false,
        closeOnVerticalDrag: true,
        clickToCloseNonZoomable: false,
        tapAction: false,
        doubleTapAction: "zoom",
        imageClickAction: "zoom",
        bgClickAction: "close",
        escKey: true,
        arrowKeys: true,
        showHideAnimationType: "fade",
        showAnimationDuration: 160,
        hideAnimationDuration: 160,
        zoomAnimationDuration: 220,
        initialZoomLevel: "fit",
        // Scale zoom relative to fitted viewport size (NOT raw 3024x4032 pixels, which caused 17x jump!)
        secondaryZoomLevel: (z) => z.fit * 2.5,
        maxZoomLevel: (z) => Math.max(z.fit * 6, 3),
        paddingFn: (viewportSize) => {
          const isNarrow = viewportSize.x < 640;
          return {
            top: isNarrow ? 56 : 52,
            bottom: isNarrow ? 48 : 44,
            left: isNarrow ? 0 : 72,
            right: isNarrow ? 0 : 72,
          };
        },
        errorMsg: "Failed to load image preview.",
      });

      // Block BB mobile shell sidebar/secondary-panel swipe gestures across the whole viewer
      pswp.on("afterInit", () => {
        const el = pswp?.element;
        if (el) {
          el.setAttribute("data-no-sidebar-swipe", "true");
          el.setAttribute("data-no-secondary-panel-swipe", "true");
          el.setAttribute("data-vaul-no-drag", "true");
          el.setAttribute("data-bb-image-lightbox", "true");
        }
      });

      // Enforce no-referrer on every loaded image
      pswp.on("contentLoadImage", ({ content }) => {
        if (content.element instanceof HTMLImageElement) {
          content.element.referrerPolicy = "no-referrer";
        }
      });

      // If any slide finished loading after initial open with different natural dimensions,
      // recalculate zoomLevels AND re-fit cleanly so aspect ratio and zoom stay 100% accurate.
      pswp.on("loadComplete", ({ slide, content }) => {
        const el = content.element;
        if (
          el instanceof HTMLImageElement &&
          el.naturalWidth > 0 &&
          el.naturalHeight > 0 &&
          (slide.data.width !== el.naturalWidth ||
            slide.data.height !== el.naturalHeight)
        ) {
          const prevFit = slide.zoomLevels.initial;
          const wasAtFit =
            Math.abs(slide.currZoomLevel - prevFit) < 0.02;
          const dsItem = dataSource[slide.index];
          if (dsItem) {
            dsItem.width = el.naturalWidth;
            dsItem.height = el.naturalHeight;
          }
          slide.data.width = el.naturalWidth;
          slide.data.height = el.naturalHeight;
          slide.width = el.naturalWidth;
          slide.height = el.naturalHeight;
          slide.calculateSize();
          slide.updateContentSize(true);
          if (wasAtFit) {
            slide.zoomAndPanToInitial();
            slide.applyCurrentZoomPan();
          }
          pswp?.dispatch("zoomPanUpdate");
        }
      });

      // Register working Download / Save button + subtle bottom filename caption
      pswp.on("uiRegister", () => {
        pswp?.ui?.registerElement({
          name: "download-button",
          ariaLabel: "Download image",
          title: "Download / Save image",
          order: 8,
          isButton: true,
          tagName: "button",
          className: "pswp__button--download",
          html: DOWNLOAD_ICON_SVG,
          onClick: (event, _el, instance) => {
            event.stopPropagation();
            const current = items[instance.currIndex];
            if (current) {
              void downloadLightboxImage(current);
            }
          },
        });

        pswp?.ui?.registerElement({
          name: "bb-caption",
          order: 9,
          isButton: false,
          appendTo: "root",
          className: "pswp__bb-caption pswp__hide-on-close",
          html: "",
          onInit: (el, instance) => {
            const updateCaption = () => {
              const current = items[instance.currIndex];
              if (!current) {
                el.textContent = "";
                return;
              }
              const sizeStr = formatBytes(current.size);
              el.textContent = sizeStr
                ? `${current.filename} · ${sizeStr}`
                : current.filename;
            };
            instance.on("change", updateCaption);
            updateCaption();
          },
        });
      });

      pswp.on("destroy", () => {
        notifyClose();
      });

      window.addEventListener("keydown", handleCaptureEscape, true);
      pswp.init();
    };

    void launch();

    return () => {
      cancelled = true;
      window.removeEventListener("keydown", handleCaptureEscape, true);
      if (pswp) {
        const instance = pswp;
        pswp = null;
        if (instance.isOpen) {
          instance.destroy();
        }
      }
    };
  }, [images, initialIndex]);

  return null;
};
