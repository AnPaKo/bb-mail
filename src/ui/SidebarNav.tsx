import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { AccountDto } from "../rpc-contract.js";
import type { TabKey } from "./format.js";
import { ComposeGlyph, SendGlyph } from "./glyphs.js";

interface SidebarNavItem {
  key: TabKey;
  label: string;
  icon: string;
  iconClass: string;
  total: number;
  unread: number;
  title: string;
}

interface SidebarNavProps {
  compact?: boolean;
  tab: TabKey;
  serverSearchQuery: string | null;
  canSendAny: boolean;
  navItems: SidebarNavItem[];
  accounts: AccountDto[];
  selectedAccountId: string | null;
  allMailboxesCounts: { total: number; unread: number };
  getAccountCounts: (acc: AccountDto) => { total: number; unread: number };
  renderCountLabel: (total: number, unread: number) => ReactNode;
  rulesCount: number;
  showNotificationDot: boolean;
  draggingIdsCount: number;
  dropTargetTab: TabKey | null;
  activityLogEntryCount?: number;
  activityLogErrorCount?: number;
  syncing?: boolean;
  onCompose: () => void;
  onSelectTab: (next: TabKey) => void;
  onSelectAllMailboxes: () => void;
  onSelectAccount: (accountId: string | null) => void;
  onOpenAccounts: () => void;
  onOpenActivityLog?: () => void;
}

export const SidebarNav = ({
  compact = false,
  tab,
  serverSearchQuery,
  canSendAny,
  navItems,
  accounts,
  selectedAccountId,
  allMailboxesCounts,
  getAccountCounts,
  renderCountLabel,
  rulesCount,
  showNotificationDot,
  draggingIdsCount,
  dropTargetTab,
  activityLogEntryCount = 0,
  activityLogErrorCount = 0,
  syncing = false,
  onCompose,
  onSelectTab,
  onSelectAllMailboxes,
  onSelectAccount,
  onOpenAccounts,
  onOpenActivityLog,
}: SidebarNavProps) => {
  const rowClass = compact ? "min-h-11 px-3 py-2 text-sm" : "px-2.5 py-1.5 text-sm";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={compact ? "px-3 pb-2 pt-1" : "p-2.5"}>
        <Button
          size="sm"
          variant="default"
          disabled={!canSendAny}
          onClick={onCompose}
          className={cn(
            "w-full justify-center gap-2 text-sm font-medium",
            compact ? "h-11" : "h-9",
          )}
        >
          <ComposeGlyph className="size-4" />
          Compose
        </Button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <div className="space-y-0.5">
          {navItems.map((item) => {
            const active = tab === item.key && !serverSearchQuery;
            const isDropFolder =
              item.key === "inbox" ||
              item.key === "important" ||
              item.key === "snoozed" ||
              item.key === "archive" ||
              item.key === "trash";
            const canAcceptDrop =
              !compact && draggingIdsCount > 0 && isDropFolder && item.key !== tab;
            const isDropHover = canAcceptDrop && dropTargetTab === item.key;

            return (
              <button
                key={item.key}
                type="button"
                title={item.title}
                data-drop-folder={!compact && isDropFolder ? item.key : undefined}
                onClick={() => onSelectTab(item.key)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md transition-[background-color,color,box-shadow] duration-150",
                  rowClass,
                  isDropHover
                    ? item.key === "trash"
                      ? "bg-destructive/15 font-medium text-destructive shadow-[inset_0_0_0_1.5px_rgba(239,68,68,0.75),inset_0_0_14px_rgba(239,68,68,0.22)]"
                      : item.key === "important"
                        ? "bg-amber-500/15 font-medium text-amber-700 dark:text-amber-300 shadow-[inset_0_0_0_1.5px_rgba(250,204,21,0.75),inset_0_0_14px_rgba(250,204,21,0.22)]"
                        : "bg-primary/15 font-medium text-foreground shadow-[inset_0_0_0_1.5px_rgba(59,130,246,0.8),inset_0_0_14px_rgba(59,130,246,0.24)]"
                    : active
                      ? "bg-secondary font-medium text-foreground"
                      : canAcceptDrop
                        ? "text-muted-foreground shadow-[inset_0_0_0_1px_rgba(148,163,184,0.22)] hover:bg-muted/60 hover:text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <span className="flex items-center gap-2.5 truncate">
                  {item.icon === "Send" ? (
                    <SendGlyph className={cn("size-4 shrink-0", item.iconClass)} />
                  ) : (
                    <Icon
                      name={item.icon as never}
                      className={cn("size-4 shrink-0", item.iconClass)}
                    />
                  )}
                  <span className="truncate">{item.label}</span>
                </span>
                {item.total > 0 && (
                  <span className="shrink-0 text-xs font-medium tabular-nums">
                    {renderCountLabel(item.total, item.unread)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {accounts.length > 0 && (
          <div className="mt-4 border-t border-border pt-3">
            <div className="mb-1.5 px-2.5 text-xs font-medium text-muted-foreground">
              Mailboxes
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={onSelectAllMailboxes}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md transition-colors",
                  rowClass,
                  selectedAccountId === null
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <span>All Mailboxes</span>
                {allMailboxesCounts.total > 0 && (
                  <span
                    title={
                      allMailboxesCounts.unread > 0
                        ? `${allMailboxesCounts.total} total, ${allMailboxesCounts.unread} unread`
                        : `${allMailboxesCounts.total} total`
                    }
                    className="shrink-0 text-xs font-medium tabular-nums"
                  >
                    {renderCountLabel(
                      allMailboxesCounts.total,
                      allMailboxesCounts.unread,
                    )}
                  </span>
                )}
              </button>
              {accounts.map((acc) => {
                const active = selectedAccountId === acc.id;
                const accCounts = getAccountCounts(acc);
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => onSelectAccount(active ? null : acc.id)}
                    title={
                      acc.lastError
                        ? `${acc.email} — Sync error: ${acc.lastError}`
                        : accCounts.unread > 0
                          ? `${acc.email} — ${accCounts.total} total (${accCounts.unread} unread)`
                          : acc.email
                    }
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md text-left transition-colors",
                      rowClass,
                      active
                        ? "bg-secondary font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: acc.color }}
                      />
                      <span className="truncate">{acc.email}</span>
                      {acc.lastError && (
                        <span
                          className="size-2 shrink-0 rounded-full bg-destructive"
                          title={`Sync error: ${acc.lastError}`}
                        />
                      )}
                    </span>
                    {accCounts.total > 0 && (
                      <span className="shrink-0 text-xs font-medium tabular-nums">
                        {renderCountLabel(accCounts.total, accCounts.unread)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      <div className="space-y-0.5 border-t border-border p-2">
        <button
          type="button"
          onClick={() => onSelectTab("rules")}
          className={cn(
            "flex w-full items-center justify-between gap-2 rounded-md transition-colors",
            rowClass,
            tab === "rules"
              ? "bg-secondary font-medium text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <span className="flex items-center gap-2.5">
            <Icon name="Filter" className="size-4" />
            Rules
          </span>
          {rulesCount > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {rulesCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenAccounts}
          className={cn(
            "flex w-full items-center justify-between gap-2 rounded-md transition-colors",
            rowClass,
            tab === "accounts"
              ? "bg-secondary font-medium text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <span className="flex items-center gap-2.5">
            <Icon name="Settings" className="size-4" />
            Accounts ({accounts.length})
          </span>
          {showNotificationDot && (
            <span
              className="size-2 shrink-0 rounded-full bg-amber-500"
              title="Action needed: configure interactive OS notification buttons"
            />
          )}
        </button>
        {onOpenActivityLog && (
          <button
            type="button"
            onClick={onOpenActivityLog}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
              rowClass,
            )}
          >
            <span className="flex items-center gap-2.5">
              <span
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  syncing
                    ? "bg-sky-500 animate-pulse"
                    : activityLogErrorCount > 0
                      ? "bg-destructive"
                      : "bg-emerald-500",
                )}
              />
              Activity Log
            </span>
            <span className="flex items-center gap-1.5 text-xs tabular-nums">
              {activityLogErrorCount > 0 && (
                <span className="rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-semibold text-destructive">
                  {activityLogErrorCount} err
                </span>
              )}
              <span className="text-muted-foreground">
                {activityLogEntryCount}
              </span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
};
