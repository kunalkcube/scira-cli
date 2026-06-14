import { type SavedWatch, type WatchResult } from "../types/index.js";
import { loadSciraEnv } from "../config/env-store.js";
import { loadConfig } from "../config/load-config.js";
import { runOnceAndDiff } from "./runner.js";
import { appendResult } from "./store.js";
import { formatDiffCounts } from "./format.js";
import { tryDesktopNotify } from "../utils/desktop-notify.js";

function resultId(watchId: string, ranAt: string): string {
  return `result_${watchId}_${ranAt.replace(/[:.]/gu, "-")}`;
}

function notifyBody(added: number, removed: number): string {
  const counts = formatDiffCounts(added, removed);
  return counts ? `Research complete — ${counts}.` : "Research complete — no changes.";
}

/**
 * Execute one scheduled watch: run a fresh research pass, diff against the prior
 * report, record the result, and fire a desktop notification. Records an error
 * result (never throws) so the daemon's tick loop and the unread-results banner
 * stay consistent regardless of how the run went. The daemon stamps lastRunAt
 * before calling this, so we don't touch it here.
 */
export async function executeWatch(watch: SavedWatch): Promise<WatchResult> {
  // The detached daemon doesn't run the CLI bootstrap, so load this watch's
  // project-scoped API keys (~/.scira/.env + <projectRoot>/.scira/.env) before
  // resolving config — otherwise a watch for a project other than the daemon's
  // launch dir would run without its keys.
  loadSciraEnv(watch.projectRoot);
  const config = await loadConfig(watch.projectRoot);

  const ranAt = new Date().toISOString();
  const base = { id: resultId(watch.id, ranAt), watchId: watch.id, watchName: watch.name, goal: watch.goal, ranAt };

  let result: WatchResult;
  try {
    const { runPath, diff } = await runOnceAndDiff(watch.goal, config, watch.projectRoot);
    result = { ...base, runPath, added: diff.added.length, removed: diff.removed.length, status: "ok" };
  } catch (err) {
    result = { ...base, runPath: "", added: 0, removed: 0, status: "error", errorMessage: err instanceof Error ? err.message : String(err) };
  }

  await appendResult(result);
  if (result.status === "ok") {
    await tryDesktopNotify(`Scira: ${watch.name}`, notifyBody(result.added, result.removed));
  }
  return result;
}
