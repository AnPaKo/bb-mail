export type ActivityLogLevel = "info" | "warn" | "error";
export type ActivityLogCategory =
  | "sync"
  | "send"
  | "action"
  | "rule"
  | "auth"
  | "notify"
  | "system";

export interface ActivityLogEntry {
  id: number;
  ts: number;
  level: ActivityLogLevel;
  category: ActivityLogCategory;
  accountEmail: string | null;
  message: string;
}

export const EMAIL_LOG = "email:log";

export class ActivityLogBuffer {
  private readonly entries: ActivityLogEntry[] = [];
  private nextId = 1;
  private readonly maxEntries: number;
  private readonly onPush?: (entry: ActivityLogEntry) => void;

  constructor(maxEntries = 500, onPush?: (entry: ActivityLogEntry) => void) {
    this.maxEntries = maxEntries;
    this.onPush = onPush;
  }

  push(
    level: ActivityLogLevel,
    category: ActivityLogCategory,
    message: string,
    accountEmail?: string | null,
  ): ActivityLogEntry {
    const entry: ActivityLogEntry = {
      id: this.nextId++,
      ts: Date.now(),
      level,
      category,
      accountEmail: accountEmail ?? null,
      message,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    this.onPush?.(entry);
    return entry;
  }

  list(limit = 300): ActivityLogEntry[] {
    const n = Math.min(Math.max(limit, 1), this.maxEntries);
    return this.entries.slice(-n);
  }

  clear(): void {
    this.entries.length = 0;
  }
}
