import { readFile } from "node:fs/promises";
import { diffLines } from "diff";
import { createRun, listRuns, getRunPaths } from "../storage/run-store.js";
import { runResearchAgent } from "../agent/main-agent.js";
import { type SciraConfig } from "../types/index.js";

export type WatchOptions = {
  goal: string;
  intervalMs: number;
  maxRuns?: number;
  config: SciraConfig;
  projectRoot?: string;
  onRunStart?: (runPath: string, tick: number) => void;
  onRunComplete?: (runPath: string, diff: ReportDiff, tick: number) => void;
  onError?: (error: Error, tick: number) => void;
};

/**
 * Structured diff of two report.md texts. `added`/`removed` hold the changed
 * sections; `text` is the rendered summary. Callers that need counts read the
 * arrays directly rather than parsing `text` — the single source of truth.
 */
export type ReportDiff = {
  added: string[];
  removed: string[];
  text: string;
};

export function computeReportDiff(prev: string, next: string): ReportDiff {
  const changes = diffLines(prev, next);
  const added = changes.filter((c) => c.added).map((c) => c.value.trim()).filter(Boolean);
  const removed = changes.filter((c) => c.removed).map((c) => c.value.trim()).filter(Boolean);

  let text: string;
  if (added.length === 0 && removed.length === 0) {
    text = "No changes detected.";
  } else {
    const lines: string[] = [];
    if (added.length > 0) {
      lines.push(`+++ ${added.length} added section(s):\n${added.map((a) => `  + ${a.slice(0, 120)}`).join("\n")}`);
    }
    if (removed.length > 0) {
      lines.push(`--- ${removed.length} removed section(s):\n${removed.map((r) => `  - ${r.slice(0, 120)}`).join("\n")}`);
    }
    text = lines.join("\n");
  }
  return { added, removed, text };
}

/** Thrown when creating the run directory fails — a fatal, non-retryable error for the watch loop. */
export class CreateRunError extends Error {}

async function getLastReport(goal: string, config: SciraConfig, projectRoot: string): Promise<string> {
  const runs = await listRuns(config, projectRoot);
  // Exact goal match only — a substring fallback could diff against an unrelated
  // run whose goal merely contains this one (e.g. "AI" vs "AI safety").
  const last = runs.find((r) => r.goal === goal);
  if (!last) return "";
  return readFile(getRunPaths(last.path).report, "utf8").catch(() => "");
}

/**
 * Run a single research pass for `goal` and diff its report against the most
 * recent prior run of the same goal. The shared primitive behind both watch
 * modes — foreground (watchLoop) and background (the daemon's executor) — so
 * neither reimplements create-run → run-agent → diff.
 */
export async function runOnceAndDiff(
  goal: string,
  config: SciraConfig,
  projectRoot: string = process.cwd(),
  onRunStart?: (runPath: string) => void
): Promise<{ runPath: string; diff: ReportDiff }> {
  const prevReport = await getLastReport(goal, config, projectRoot);
  const state = await createRun(goal, config, projectRoot).catch((err: unknown) => {
    throw new CreateRunError(err instanceof Error ? err.message : String(err));
  });
  onRunStart?.(state.path);
  await runResearchAgent(state.path, goal, config);
  const nextReport = await Bun.file(getRunPaths(state.path).report).text().catch(() => "");
  return { runPath: state.path, diff: computeReportDiff(prevReport, nextReport) };
}

/**
 * Run the watch loop. Resolves when maxRuns is reached or signal is aborted.
 */
export async function watchLoop(opts: WatchOptions, signal?: AbortSignal): Promise<void> {
  const { goal, intervalMs, maxRuns, config, projectRoot = process.cwd() } = opts;
  let tick = 0;

  while (!signal?.aborted) {
    if (maxRuns !== undefined && tick >= maxRuns) break;

    try {
      const { runPath, diff } = await runOnceAndDiff(
        goal, config, projectRoot,
        (runPath) => opts.onRunStart?.(runPath, tick)
      );
      opts.onRunComplete?.(runPath, diff, tick);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      opts.onError?.(error, tick);
      // A failed run dir creation is fatal (disk full, bad permissions) — retrying
      // every interval would spin forever. Agent/run failures are transient: continue.
      if (error instanceof CreateRunError) break;
    }

    tick++;
    if (maxRuns !== undefined && tick >= maxRuns) break;

    await new Promise<void>((resolve) => {
      const id = setTimeout(resolve, intervalMs);
      signal?.addEventListener("abort", () => { clearTimeout(id); resolve(); }, { once: true });
    });
  }
}
