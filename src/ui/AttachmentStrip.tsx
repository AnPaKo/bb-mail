import { Icon } from "@/components/ui/icon";
import type { LightboxImage } from "../ImageLightbox.js";
import {
  formatSize,
  isImageAttachment,
  type AttachmentPreviewTarget,
  type LocalAttachment,
} from "./format.js";

interface AttachmentStripProps {
  attachments: LocalAttachment[];
  onRemove: (index: number) => void;
  onPreviewImages?: (images: LightboxImage[], index: number) => void;
  onPreviewAttachment?: (target: AttachmentPreviewTarget) => void;
  compact?: boolean;
}

const buildLocalDataUrl = (att: LocalAttachment): string =>
  `data:${att.mimeType || "application/octet-stream"};base64,${att.contentBase64}`;

export const AttachmentStrip = ({
  attachments,
  onRemove,
  onPreviewImages,
  onPreviewAttachment,
  compact = false,
}: AttachmentStripProps) => {
  if (attachments.length === 0) return null;

  const imageEntries = attachments
    .map((att, idx) => ({ att, idx }))
    .filter(({ att }) => isImageAttachment(att));

  const openPreview = (attachmentIndex: number) => {
    if (!onPreviewImages || imageEntries.length === 0) return;
    const imgIdx = imageEntries.findIndex((e) => e.idx === attachmentIndex);
    if (imgIdx < 0) return;
    const images: LightboxImage[] = imageEntries.map(({ att }) => {
      const url = buildLocalDataUrl(att);
      return {
        url,
        downloadUrl: url,
        filename: att.filename,
        size: att.size,
      };
    });
    onPreviewImages(images, imgIdx);
  };

  return (
    <div
      data-compose-attachments="true"
      className="flex shrink-0 flex-wrap gap-2"
    >
      {attachments.map((att, idx) => {
        const isImg = isImageAttachment(att);
        const dataUrl = isImg ? buildLocalDataUrl(att) : null;
        return (
          <div
            key={`${att.filename}-${idx}`}
            className="flex max-w-full items-center gap-2 rounded-lg border border-border bg-card p-1.5 pr-2 text-xs shadow-2xs"
          >
            {dataUrl ? (
              <button
                type="button"
                onClick={() => openPreview(idx)}
                title={`Preview ${att.filename}`}
                className="flex min-w-0 items-center gap-2 text-left"
              >
                <img
                  src={dataUrl}
                  alt={att.filename}
                  className={
                    compact
                      ? "size-11 shrink-0 rounded-md border border-border/60 object-cover"
                      : "size-9 shrink-0 rounded border border-border/60 object-cover"
                  }
                />
                <span className="min-w-0">
                  <span className="block max-w-[150px] truncate font-medium text-foreground">
                    {att.filename}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {formatSize(att.size)} · Tap to view
                  </span>
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  onPreviewAttachment?.({
                    filename: att.filename,
                    mimeType: att.mimeType,
                    size: att.size,
                    contentBase64: att.contentBase64,
                  })
                }
                title={`Preview ${att.filename}`}
                className="flex min-w-0 items-center gap-2 pl-1 text-left"
              >
                <Icon
                  name="Paperclip"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0">
                  <span className="block max-w-[160px] truncate font-medium text-foreground">
                    {att.filename}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {formatSize(att.size)} · Tap to view
                  </span>
                </span>
              </button>
            )}
            <button
              type="button"
              aria-label={`Remove ${att.filename}`}
              title={`Remove ${att.filename}`}
              onClick={() => onRemove(idx)}
              className="ml-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive"
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
};
