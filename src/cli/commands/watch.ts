import { readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadConfig } from "../../config/load-config.js";
import { requireLlmKeys } from "../../providers/llm/registry.js";
import { type SavedWatch } from "../../types/index.js";
import { watchLoop } from "../../watch/runner.js";
import {
  loadWatches,
  addWatch,
  removeWatch,
  findWatch,
  nextWatchId
} from "../../watch/store.js";
import { isDue, nextRunAt } from "../../watch/scheduler.js";
import {
  DAEMON_LOG_FILE,
  DAEMON_PID_FILE,
  isProcessRunning,
  readLock
} from "../../watch/daemon-lock.js";

export type WatchOpts = {
  // foreground cadence
  hourly?: boolean;
  daily?: boolean;
  weekly?: boolean;
  interval?: string | number;
  runs?: string | number;
  // background scheduling
  background?: boolean;
  b?: boolean; // sade alias for --background
  every?: string;
  at?: string;
  name?: string;
};

const FREQUENCIES = ["day", "weekday", "week"] as const;
const INTERVALS = { hourly: 60 * 60 * 1000, daily: 24 * 60 * 60 * 1000, weekly: 7 * 24 * 60 * 60 * 1000 };

/** Entry point for `scira watch <goal>`: foreground loop, or persisted schedule with -b. */
export async function watchCommand(goal: string, opts: WatchOpts): Promise<void> {
  if (opts.background || opts.b) {
    await watchBackground(goal, opts);
  } else {
    await watchForeground(goal, opts);
  }
}

// --- Foreground: interval loop tied to this terminal ---------------------

async function watchForeground(goal: string, opts: WatchOpts): Promise<void> {
  const config = await loadConfig();
  requireLlmKeys(config);

  const intervalMs = opts.interval
    ? Number.parseInt(String(opts.interval), 10)
    : opts.hourly ? INTERVALS.hourly
    : opts.weekly ? INTERVALS.weekly
    : INTERVALS.daily;
  if (Number.isNaN(intervalMs) || intervalMs < 1000) {
    throw new Error("Interval must be at least 1000 ms.");
  }
  const maxRuns = opts.runs != null ? Number.parseInt(String(opts.runs), 10) : undefined;

  const controller = new AbortController();
  process.on("SIGINT", () => { console.log("\nStopping watch…"); controller.abort(); });
  process.on("SIGTERM", () => controller.abort());

  console.log(`Watching: "${goal}"`);
  console.log(`Interval: ${intervalMs / 1000}s${maxRuns ? ` · max ${maxRuns} runs` : ""}`);
  console.log("Press Ctrl-C to stop.  (Tip: -b runs this in the background instead.)\n");

  await watchLoop({
    goal, intervalMs, maxRuns, config,
    onRunStart: (runPath, tick) => { console.log(`\n[run ${tick + 1}] Starting → ${runPath}`); },
    onRunComplete: (_runPath, diff, tick) => { console.log(`[run ${tick + 1}] Done.\n${diff.text}`); },
    onError: (err, tick) => { console.error(`[run ${tick + 1}] Error: ${err.message}`); }
  }, controller.signal);

  console.log("Watch finished.");
}

// --- Background: persist a scheduled watch, run by the daemon -------------

async function watchBackground(goal: string, opts: WatchOpts): Promise<void> {
  const at = opts.at ?? "09:00";
  const every = opts.every ?? "day";
  // Reject impossible times: a bare \d{2}:\d{2} would accept 25:61, which
  // Date.setHours silently rolls over into the wrong day.
  if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(at)) {
    throw new Error(`--at must be a valid HH:MM 24h time, 00:00–23:59 (got: ${at})`);
  }
  if (!FREQUENCIES.includes(every as SavedWatch["frequency"])) {
    throw new Error(`--every must be one of: ${FREQUENCIES.join(", ")} (got: ${every})`);
  }

  const config = await loadConfig();
  requireLlmKeys(config); // fail now, not on the first silent background run

  const projectRoot = process.cwd();
  const existing = await loadWatches();

  // Don't create duplicates: an identical goal+schedule+project already covers it.
  const duplicate = existing.find(
    (w) => w.goal === goal && w.projectRoot === projectRoot && w.frequency === every && w.atHHMM === at
  );
  if (duplicate) {
    console.log(`Already scheduled as "${duplicate.name}" (${duplicate.id}) — runs ${every} at ${at}.`);
    await printSchedulerHint();
    return;
  }

  const id = nextWatchId(existing);
  const name = opts.name ?? id;
  const watch: SavedWatch = {
    id,
    name,
    goal,
    projectRoot,
    frequency: every as SavedWatch["frequency"],
    atHHMM: at,
    createdAt: new Date().toISOString(),
    lastRunAt: null,
    enabled: true
  };
  await addWatch(watch);

  console.log(`Scheduled watch "${name}" (${id}) — runs ${every} at ${at}`);
  console.log(`Goal: ${goal}`);
  console.log("");
  await printSchedulerHint();
}

/** Tell the user whether the scheduler is up (without starting it — that's an explicit action). */
async function printSchedulerHint(): Promise<void> {
  const lock = await readLock();
  if (lock && isProcessRunning(lock.pid)) {
    console.log(`Scheduler is running (pid ${lock.pid}); it will pick this up on the next tick.`);
  } else {
    console.log(`Start the scheduler to run it: scira watch start`);
  }
}

// --- Management ----------------------------------------------------------

export async function watchList(): Promise<void> {
  const watches = await loadWatches();
  if (watches.length === 0) {
    console.log("No scheduled watches. Create one with: scira watch <goal> --background");
    return;
  }
  const now = new Date();
  for (const w of watches) {
    const when = isDue(w, now) ? "due now" : `next: ${nextRunAt(w, now).toLocaleString()}`;
    const status = w.enabled ? "enabled" : "disabled";
    console.log(`${w.id}  "${w.name}"  ${w.frequency}@${w.atHHMM}  [${status}]  ${when}`);
    console.log(`  goal: ${w.goal.slice(0, 80)}`);
  }
}

export async function watchRemove(idOrName: string): Promise<void> {
  const w = await findWatch(idOrName);
  if (!w) throw new Error(`Watch not found: ${idOrName}`);
  await removeWatch(w.id);
  console.log(`Removed watch "${w.name}" (${w.id})`);
}

// --- Daemon control ------------------------------------------------------

export async function daemonStart(): Promise<void> {
  const lock = await readLock();
  if (lock && isProcessRunning(lock.pid)) {
    console.log(`Scheduler already running (pid ${lock.pid})`);
    return;
  }

  // Resolve the daemon script next to this command's compiled output. tsc emits
  // per-file, so dist/cli/commands/watch.js → dist/watch/daemon.js; in dev
  // (bun src/...) the .ts mirror resolves the same way.
  const thisFile = fileURLToPath(import.meta.url);
  const ext = thisFile.endsWith(".ts") ? ".ts" : ".js";
  const daemonScript = join(dirname(thisFile), "..", "..", "watch", `daemon${ext}`);

  const bunExe = Bun.which("bun") ?? "bun";
  const child = spawn(bunExe, [daemonScript], { detached: true, stdio: "ignore" });
  child.unref();

  // Give the daemon a beat to claim its PID lock before we report status.
  await Bun.sleep(600);
  const fresh = await readLock();
  if (fresh && isProcessRunning(fresh.pid)) {
    console.log(`Scheduler started (pid ${fresh.pid})`);
    console.log(`Log: ${DAEMON_LOG_FILE}`);
  } else {
    console.log(`Scheduler may have failed to start. Check: ${DAEMON_LOG_FILE}`);
  }
}

export async function daemonStop(): Promise<void> {
  const lock = await readLock();
  if (!lock) {
    console.log("Scheduler not running.");
    return;
  }
  if (!isProcessRunning(lock.pid)) {
    await rm(DAEMON_PID_FILE, { force: true });
    console.log("Scheduler not running (cleared stale pid file).");
    return;
  }
  process.kill(lock.pid, "SIGTERM");
  console.log(`Sent SIGTERM to scheduler (pid ${lock.pid})`);
}

export async function daemonStatus(): Promise<void> {
  const lock = await readLock();
  if (!lock || !isProcessRunning(lock.pid)) {
    console.log("Scheduler: not running");
    console.log("Start with: scira watch start");
    return;
  }

  const upSecs = Math.floor((Date.now() - new Date(lock.startedAt).getTime()) / 1000);
  console.log(`Scheduler: running (pid ${lock.pid}, uptime ${upSecs}s)`);
  console.log(`Log: ${DAEMON_LOG_FILE}`);

  try {
    const tail = (await readFile(DAEMON_LOG_FILE, "utf8")).trim().split("\n").filter(Boolean).slice(-10);
    if (tail.length > 0) {
      console.log("\nLast log lines:");
      for (const line of tail) console.log(`  ${line}`);
    }
  } catch {
    /* no log yet */
  }

  const enabled = (await loadWatches()).filter((w) => w.enabled);
  if (enabled.length === 0) {
    console.log("\nNo scheduled watches. Use: scira watch <goal> --background");
    return;
  }
  console.log("\nScheduled watches:");
  const now = new Date();
  for (const w of enabled) {
    const when = isDue(w, now) ? "due now" : nextRunAt(w, now).toLocaleString();
    console.log(`  ${w.name}  ${w.frequency}@${w.atHHMM}  next: ${when}`);
  }
}
