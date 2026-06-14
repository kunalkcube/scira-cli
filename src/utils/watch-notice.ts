import { type WatchResult } from "../types/index.js";
import { peekUnreadResults, commitReadCursor } from "../watch/store.js";
import { formatDiffCounts } from "../watch/format.js";
import { relativeTime } from "./time.js";

/**
 * Unread background-watch results plus the cursor offset to commit once shown.
 * Read-only — the cursor is committed separately (commitWatchNotices) only after
 * the banner is actually printed, so a crash can't silently mark results read.
 * Returns an empty set on any failure — this must never break the CLI.
 */
export async function checkWatchNotices(): Promise<{ results: WatchResult[]; nextOffset: number }> {
  try {
    return await peekUnreadResults();
  } catch {
    return { results: [], nextOffset: 0 };
  }
}

/** Mark results read up to `byteOffset` — call only after the banner has been shown. */
export async function commitWatchNotices(byteOffset: number): Promise<void> {
  try {
    await commitReadCursor(byteOffset);
  } catch {
    /* best-effort */
  }
}

function briefDiff(r: WatchResult): string {
  return formatDiffCounts(r.added, r.removed) || "no changes";
}

/** Cyan banner summarizing unread background-watch results, shown after a CLI command. */
export function formatWatchNotice(results: WatchResult[]): string {
  const lines: string[] = [`${results.length} watch result${results.length > 1 ? "s" : ""} ready:`];
  for (const r of results) {
    lines.push(
      r.status === "ok"
        ? `  • ${r.watchName} — ran ${relativeTime(new Date(r.ranAt).getTime())}, ${briefDiff(r)}`
        : `  • ${r.watchName} — failed: ${r.errorMessage ?? "unknown error"}`
    );
  }
  lines.push(`Run "scira watch list" to view scheduled watches`);
  return lines.join("\n");
}
