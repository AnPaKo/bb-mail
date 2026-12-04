import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RefreshGlyph } from "./glyphs.js";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { RuleDto } from "../rpc-contract.js";
import {
  filterRules,
  formatShortDate,
  RULE_MATCH_TYPE_META,
} from "./format.js";

interface RulesViewProps {
  rules: RuleDto[];
  hasGmailAccounts?: boolean;
  syncingGmailRules?: boolean;
  onSyncGmailRules?: () => void;
  onDeleteRule: (id: number) => void;
}

export const RulesView = ({
  rules,
  hasGmailAccounts = false,
  syncingGmailRules = false,
  onSyncGmailRules,
  onDeleteRule,
}: RulesViewProps) => {
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "unimportant" | "spam">(
    "all",
  );
  const [accountFilter, setAccountFilter] = useState("all");
  const [matchTypeFilter, setMatchTypeFilter] = useState<
    "all" | RuleDto["matchType"]
  >("all");
  const [collapsed, setCollapsed] = useState<{
    unimportant: boolean;
    spam: boolean;
  }>({ unimportant: false, spam: false });

  const accountOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rules) {
      if (!map.has(r.accountEmail)) map.set(r.accountEmail, r.accountColor);
    }
    return Array.from(map.entries()).map(([email, color]) => ({
      email,
      color,
    }));
  }, [rules]);

  const filtered = useMemo(
    () =>
      filterRules(rules, {
        query,
        kindFilter,
        accountFilter,
        matchTypeFilter,
      }),
    [rules, query, kindFilter, accountFilter, matchTypeFilter],
  );

  const ignoreRules = useMemo(
    () => filtered.filter((r) => r.kind === "unimportant"),
    [filtered],
  );
  const spamRules = useMemo(
    () => filtered.filter((r) => r.kind === "spam"),
    [filtered],
  );

  const totalIgnoreAll = useMemo(
    () => rules.filter((r) => r.kind === "unimportant").length,
    [rules],
  );
  const totalSpamAll = useMemo(
    () => rules.filter((r) => r.kind === "spam").length,
    [rules],
  );
  const totalCleaned = useMemo(
    () => rules.reduce((sum, r) => sum + (r.hitCount || 0), 0),
    [rules],
  );

  const hasActiveFilter =
    query.trim().length > 0 ||
    kindFilter !== "all" ||
    accountFilter !== "all" ||
    matchTypeFilter !== "all";

  const resetFilters = () => {
    setQuery("");
    setKindFilter("all");
    setAccountFilter("all");
    setMatchTypeFilter("all");
  };

  const renderGroup = (
    kind: "unimportant" | "spam",
    items: RuleDto[],
  ) => {
    if (kindFilter !== "all" && kindFilter !== kind) return null;
    if (hasActiveFilter && items.length === 0) return null;

    const isSpam = kind === "spam";
    const isCollapsed = collapsed[kind];
    const groupCleaned = items.reduce((sum, r) => sum + (r.hitCount || 0), 0);

    return (
      <section
        className={cn(
          "overflow-hidden rounded-lg border bg-card",
          isSpam ? "border-destructive/30" : "border-amber-500/30",
        )}
      >
        <button
          type="button"
          onClick={() =>
            setCollapsed((prev) => ({ ...prev, [kind]: !prev[kind] }))
          }
          className={cn(
            "flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors",
            isSpam
              ? "bg-destructive/[0.07] hover:bg-destructive/[0.11]"
              : "bg-amber-500/[0.08] hover:bg-amber-500/[0.12]",
          )}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-md",
                isSpam
                  ? "bg-destructive/15 text-destructive"
                  : "bg-amber-500/15 text-amber-600 dark:text-amber-400",
              )}
            >
              <Icon
                name={isSpam ? "AlertTriangle" : "EyeOff"}
                className="size-4"
              />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  {isSpam ? "Spam Rules" : "Ignore Rules"}
                </h3>
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums",
                    isSpam
                      ? "bg-destructive/15 text-destructive"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                  )}
                >
                  {items.length}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {isSpam
                  ? "Permanently purges matching spam and triggers one-click unsubscribe."
                  : "Automatically moves matching messages out of Inbox to Trash."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
            {groupCleaned > 0 && (
              <span className="tabular-nums">Cleaned: {groupCleaned}</span>
            )}
            <Icon
              name={isCollapsed ? "ChevronDown" : "ChevronUp"}
              className="size-4"
            />
          </div>
        </button>

        {!isCollapsed && (
          items.length === 0 ? (
            <div className="border-t border-border px-4 py-6 text-center text-xs text-muted-foreground">
              {isSpam
                ? "No Spam rules yet. Click Spam on any message to create one."
                : "No Ignore rules yet. Click Ignore on any message to create one."}
            </div>
          ) : (
            <div className="divide-y divide-border border-t border-border">
              {items.map((r) => {
                const matchLabel = RULE_MATCH_TYPE_META[r.matchType].label;
                return (
                  <div
                    key={r.id}
                    className="relative flex flex-wrap items-center justify-between gap-3 py-3 pl-5 pr-4 text-sm transition-colors hover:bg-muted/30"
                  >
                    {/* Left 3px mailbox color rail */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 left-0 w-[3px]"
                      style={{ backgroundColor: r.accountColor }}
                    />

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {matchLabel}
                        </span>
                        <span className="max-w-full break-all font-medium text-foreground">
                          {r.matchValue}
                        </span>
                        {r.subjectPattern && (
                          <span className="max-w-full break-words rounded bg-sky-500/10 px-1.5 py-0.5 text-xs text-sky-700 dark:text-sky-300">
                            &ldquo;{r.subjectPattern}&rdquo;
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                          <span
                            className="size-1.5 rounded-full"
                            style={{ backgroundColor: r.accountColor }}
                          />
                          {r.accountEmail}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {r.gmailQuery && (
                          <code className="max-w-full truncate rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px]">
                            {r.gmailQuery}
                          </code>
                        )}
                        <span className="tabular-nums">
                          Cleaned: <strong className="font-medium text-foreground">{r.hitCount}</strong>
                        </span>
                        {r.createdAt > 0 && (
                          <span className="tabular-nums">
                            Added: {formatShortDate(r.createdAt)}
                          </span>
                        )}
                        {r.gmailFilterId ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            ✓ Gmail server filter
                          </span>
                        ) : (
                          <span>Local sync rule</span>
                        )}
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 shrink-0 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => onDeleteRule(r.id)}
                      title="Delete this rule"
                    >
                      <Icon name="Trash2" className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                );
              })}
            </div>
          )
        )}
      </section>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5">
      <div className="mx-auto flex max-w-4xl flex-col gap-3 pb-16 sm:gap-5 sm:pb-6">
        {/* Header + totals (compact on mobile so Search stays in the iOS upper safe zone) */}
        <div className="order-2 flex flex-wrap items-center justify-between gap-2 sm:order-1 sm:items-start sm:gap-3">
          <div className="hidden sm:block">
            <h2 className="text-base font-semibold">
              Rules &amp; Server-Side Filters
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Gmail rules run server-side on Google even when your device is
              offline. IMAP rules apply automatically on every sync.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {hasGmailAccounts && onSyncGmailRules && (
              <Button
                size="sm"
                variant="outline"
                disabled={syncingGmailRules}
                onClick={onSyncGmailRules}
                className="h-8 gap-1.5 px-2.5 text-xs sm:h-7"
                title="Import server-side filters from Gmail Settings and remove deleted ones"
              >
                <RefreshGlyph
                  className={cn(
                    "size-3.5",
                    syncingGmailRules && "animate-spin",
                  )}
                />
                {syncingGmailRules
                  ? "Syncing Gmail filters…"
                  : "Sync Gmail Filters"}
              </Button>
            )}
            {rules.length > 0 && (
              <>
                <span className="rounded-md border border-border bg-card px-2.5 py-1 tabular-nums">
                  Total:{" "}
                  <strong className="text-foreground">{rules.length}</strong>
                </span>
                <span className="rounded-md border border-border bg-card px-2.5 py-1 tabular-nums">
                  Cleaned:{" "}
                  <strong className="text-foreground">{totalCleaned}</strong>
                </span>
              </>
            )}
          </div>
        </div>

        {rules.length === 0 ? (
          <div className="order-1 rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground sm:order-2">
            No rules yet. Click <strong>Ignore</strong> or <strong>Spam</strong>{" "}
            on any message to create an automatic filter.
          </div>
        ) : (
          <>
            {/* Search & Filters toolbar (pinned at top on mobile -> y≈115px, zero iOS keyboard jump) */}
            <div className="order-1 space-y-2.5 rounded-lg border border-border bg-card p-3 sm:order-2 sm:p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 w-full sm:min-w-[220px] sm:w-auto sm:flex-1">
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search rules (sender, subject, domain…)"
                    aria-label="Search rules"
                    className="h-10 pr-8 text-base sm:h-8 sm:pr-7 sm:text-xs"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear rule search"
                      onClick={() => setQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      ✕
                    </button>
                  )}
                </div>

                {accountOptions.length > 1 && (
                  <select
                    aria-label="Filter rules by mailbox"
                    value={accountFilter}
                    onChange={(e) => setAccountFilter(e.target.value)}
                    className="h-10 max-w-full flex-1 rounded-md border border-input bg-background px-2.5 text-base text-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:h-8 sm:flex-none sm:text-xs"
                  >
                    <option value="all">All mailboxes</option>
                    {accountOptions.map((a) => (
                      <option key={a.email} value={a.email}>
                        {a.email}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  aria-label="Filter rules by match type"
                  value={matchTypeFilter}
                  onChange={(e) =>
                    setMatchTypeFilter(
                      e.target.value as "all" | RuleDto["matchType"],
                    )
                  }
                  className="h-10 max-w-full flex-1 rounded-md border border-input bg-background px-2.5 text-base text-foreground focus:outline-none focus:ring-1 focus:ring-ring sm:h-8 sm:flex-none sm:text-xs"
                >
                  <option value="all">All match types</option>
                  <option value="sender_subject">Sender + Subject</option>
                  <option value="sender">Sender</option>
                  <option value="list_id">Mailing List</option>
                  <option value="domain">Domain</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setKindFilter("all")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium transition-colors",
                      kindFilter === "all"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    All ({rules.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setKindFilter("unimportant")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium transition-colors",
                      kindFilter === "unimportant"
                        ? "bg-background text-amber-700 shadow-xs dark:text-amber-300"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Ignore ({totalIgnoreAll})
                  </button>
                  <button
                    type="button"
                    onClick={() => setKindFilter("spam")}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium transition-colors",
                      kindFilter === "spam"
                        ? "bg-background text-destructive shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Spam ({totalSpamAll})
                  </button>
                </div>

                {hasActiveFilter && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>
                      Showing <strong className="text-foreground">{filtered.length}</strong> of{" "}
                      {rules.length}
                    </span>
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="text-primary hover:underline"
                    >
                      Reset filters
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Grouped rule lists */}
            {filtered.length === 0 ? (
              <div className="order-3 space-y-2 rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                <p>No rules match your current search or filters.</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={resetFilters}
                  className="h-7 text-xs"
                >
                  Reset filters
                </Button>
              </div>
            ) : (
              <div className="order-3 space-y-4">
                {renderGroup("unimportant", ignoreRules)}
                {renderGroup("spam", spamRules)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
