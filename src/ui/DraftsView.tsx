import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { DraftDto } from "../rpc-contract.js";
import { formatShortDate } from "./format.js";

interface DraftsViewProps {
  drafts: DraftDto[];
  onOpenDraft: (draft: DraftDto) => void;
  onDeleteDraft: (id: string) => void;
}

export const DraftsView = ({
  drafts,
  onOpenDraft,
  onDeleteDraft,
}: DraftsViewProps) => (
  <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
    <div className="mx-auto max-w-4xl space-y-3 pb-16 sm:pb-0">
      <div>
        <h2 className="text-base font-semibold">Drafts</h2>
        <p className="text-xs text-muted-foreground">
          Drafts auto-save while typing and when pressing Esc in Compose or Reply.
        </p>
      </div>
      {drafts.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          No drafts yet.
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {drafts.map((d) => (
            <div
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-muted/40"
            >
              <div
                role="button"
                tabIndex={0}
                className="min-w-0 flex-1 cursor-pointer space-y-1 rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                onClick={() => onOpenDraft(d)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenDraft(d);
                  }
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: d.accountColor }}
                    />
                    {d.accountEmail}
                  </span>
                  <span className="max-w-full truncate font-medium">
                    {d.subject || "(No subject)"}
                  </span>
                  {d.attachments.length > 0 && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <Icon name="Paperclip" className="size-3" />
                      {d.attachments.length}
                    </span>
                  )}
                  <span className="max-w-full break-all text-xs text-muted-foreground">
                    → {d.toAddr || "(no recipient)"}
                    {d.ccAddr ? ` · CC: ${d.ccAddr}` : ""}
                    {d.bccAddr ? ` · BCC: ${d.bccAddr}` : ""}
                  </span>
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {d.bodyText.trim() || "(empty body)"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {formatShortDate(d.updatedAt)}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-9 px-3 text-xs sm:h-7 sm:px-2.5"
                  onClick={() => onOpenDraft(d)}
                >
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-9 px-2.5 text-xs text-destructive hover:text-destructive sm:h-7 sm:px-2"
                  onClick={() => onDeleteDraft(d.id)}
                >
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  </div>
);
