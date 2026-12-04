import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ActivityLogDto } from "./rpc-contract.js";
import { cn } from "@/lib/utils";

interface ActivityLogBarProps {
  entries: ActivityLogDto[];
  syncing: boolean;
  open: boolean;
  hideBar?: boolean;
  onOpenChange: (open: boolean) => void;
  onClear: () => void;
}

const LOG_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const formatLogTime = (ts: number): string => LOG_TIME_FMT.format(new Date(ts));

type FilterMode = "all" | "errors" | "sync" | "action";

export const ActivityLogBar = memo(
  ({
    entries,
    syncing,
    open,
    hideBar = false,
    onOpenChange,
    onClear,
  }: ActivityLogBarProps) => {
    const [filter, setFilter] = useState<FilterMode>("all");
    const [search, setSearch] = useState("");
    const [copied, setCopied] = useState(false);
    const listRef = useRef<HTMLDivElement | null>(null);

    const errorCount = useMemo(
      () => entries.filter((e) => e.level === "error").length,
      [entries],
    );
    const latest = entries.length > 0 ? entries[entries.length - 1]! : null;

    const filtered = useMemo(() => {
      const q = search.trim().toLowerCase();
      return entries.filter((e) => {
        if (filter === "errors" && e.level !== "error" && e.level !== "warn") {
          return false;
        }
        if (filter === "sync" && e.category !== "sync") return false;
        if (
          filter === "action" &&
          e.category !== "action" &&
          e.category !== "send" &&
          e.category !== "rule"
        ) {
          return false;
        }
        if (q) {
          const hay = `${e.category} ${e.accountEmail ?? ""} ${e.message}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }, [entries, filter, search]);

    useEffect(() => {
      if (!open) return;
      const el = listRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }, [open, filtered.length]);

    const handleCopy = async () => {
      const text = filtered
        .map(
          (e) =>
            `${formatLogTime(e.ts)} [${e.level.toUpperCase()}] [${e.category.toUpperCase()}]${e.accountEmail ? ` [${e.accountEmail}]` : ""} ${e.message}`,
        )
        .join("\n");
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      } catch {
        // ignore clipboard error
      }
    };

    const statusDotClass = syncing
      ? "bg-sky-500 animate-pulse"
      : latest?.level === "error" || errorCount > 0
        ? "bg-destructive"
        : latest?.level === "warn"
          ? "bg-amber-500"
          : "bg-emerald-500";

    if (hideBar && !open) {
      return null;
    }

    return (
      <div
        className={cn(
          "shrink-0 text-xs select-none",
          !hideBar && "border-t border-border bg-card/85",
        )}
        data-activity-log-bar="true"
      >
        {/* Expandable 100%-height opaque full-width log overlay (The Bat!-style Connection & Activity Log) */}
        {open && (
          <div
            data-activity-log-panel="true"
            className={cn(
              "absolute inset-x-0 top-0 z-40 flex flex-col bg-background",
              hideBar ? "bottom-0" : "bottom-[29px]",
            )}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card/80 px-3 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-semibold text-foreground">
                  Activity Log
                </span>
                {(
                  [
                    { key: "all", label: `All (${entries.length})` },
                    {
                      key: "errors",
                      label: `Errors (${entries.filter((e) => e.level !== "info").length})`,
                    },
                    { key: "sync", label: "Sync" },
                    { key: "action", label: "Actions" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setFilter(item.key)}
                    className={cn(
                      "rounded px-2 py-1 text-[11px] transition-colors sm:py-0.5",
                      filter === item.key
                        ? "bg-secondary font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex w-full items-center gap-1.5 sm:w-auto">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter log…"
                  className="h-9 min-w-0 flex-1 rounded border border-border bg-background px-2.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:h-6 sm:w-44 sm:flex-none sm:px-2 sm:text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="h-9 shrink-0 rounded border border-border px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:h-6 sm:px-2 sm:text-[11px]"
                >
                  {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={onClear}
                  className="h-9 shrink-0 rounded border border-border px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:h-6 sm:px-2 sm:text-[11px]"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Close activity log"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground sm:h-6 sm:w-6"
                >
                  ✕
                </button>
              </div>
            </div>

            <div
              ref={listRef}
              className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[11px] leading-relaxed select-text"
            >
              {filtered.length === 0 ? (
                <div className="py-6 text-center text-muted-foreground">
                  No log entries matching current filter.
                </div>
              ) : (
                filtered.map((entry) => (
                  <div
                    key={entry.id}
                    className={cn(
                      "flex flex-col gap-0.5 border-b border-border/30 py-1.5 last:border-b-0 sm:flex-row sm:items-baseline sm:gap-2 sm:py-0.5",
                      entry.level === "error"
                        ? "text-destructive"
                        : entry.level === "warn"
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-foreground/85",
                    )}
                  >
                    <div className="flex min-w-0 shrink-0 items-baseline gap-2">
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {formatLogTime(entry.ts)}
                      </span>
                      <span
                        className={cn(
                          "w-12 shrink-0 text-[10px] font-semibold uppercase",
                          entry.level === "error"
                            ? "text-destructive"
                            : entry.level === "warn"
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-muted-foreground",
                        )}
                      >
                        {entry.category}
                      </span>
                      {entry.accountEmail && (
                        <span className="max-w-[190px] truncate text-muted-foreground">
                          [{entry.accountEmail}]
                        </span>
                      )}
                    </div>
                    <span className="min-w-0 flex-1 break-words">
                      {entry.message}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Slim full-width trigger bar (Desktop only when hideBar is false) */}
        {!hideBar && (
        <div className="flex h-7 w-full items-center justify-between gap-2 px-3 transition-colors hover:bg-muted/60">
          <button
            type="button"
            onClick={() => onOpenChange(!open)}
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-[11px] focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50"
          >
            <span className={cn("size-2 shrink-0 rounded-full", statusDotClass)} />
            {syncing ? (
              <span className="shrink-0 font-semibold text-sky-600 dark:text-sky-400">
                SYNCING
              </span>
            ) : latest ? (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatLogTime(latest.ts)}
              </span>
            ) : null}
            {latest && (
              <>
                <span
                  className={cn(
                    "shrink-0 uppercase",
                    latest.level === "error"
                      ? "font-semibold text-destructive"
                      : latest.level === "warn"
                        ? "font-semibold text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground",
                  )}
                >
                  {latest.category}
                </span>
                {latest.accountEmail && (
                  <span className="hidden shrink-0 text-muted-foreground sm:inline">
                    [{latest.accountEmail}]
                  </span>
                )}
                <span
                  className={cn(
                    "truncate",
                    latest.level === "error"
                      ? "text-destructive"
                      : "text-foreground/85",
                  )}
                >
                  {latest.message}
                </span>
              </>
            )}
            {!latest && (
              <span className="text-muted-foreground">
                Mail activity log — ready
              </span>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
            {errorCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilter("errors");
                  onOpenChange(true);
                }}
                className="rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-semibold text-destructive hover:bg-destructive/25"
              >
                {errorCount} error{errorCount === 1 ? "" : "s"}
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenChange(!open)}
              aria-label={open ? "Collapse activity log" : "Expand activity log"}
              className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
            >
              <span className="tabular-nums opacity-75">
                {entries.length} logs
              </span>
              <span className="text-[10px]">{open ? "▼" : "▲"}</span>
            </button>
          </div>
        </div>
        )}
      </div>
    );
  },
);
ActivityLogBar.displayName = "ActivityLogBar";
