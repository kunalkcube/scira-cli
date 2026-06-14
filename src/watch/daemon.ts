#!/usr/bin/env bun
// Background scheduler. Spawned detached by `scira watch start`; ticks every
// 60s, firing any scheduled watch that isDue(). A PID lock prevents duplicate
// daemons. Paths and lock helpers are shared with the start/stop/status
// commands via ./daemon-lock.js.
import { appendFile, mkdir, rm } from "node:fs/promises";
import { loadWatches, markWatchesRan, WATCH_DIR } from "./store.js";
import { isDue } from "./scheduler.js";
import { executeWatch } from "./executor.js";
import { DAEMON_LOG_FILE, DAEMON_PID_FILE, isProcessRunning, readLock } from "./daemon-lock.js";

const TICK_MS = 60_000;

async function log(msg: string): Promise<void> {
  await appendFile(DAEMON_LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`).catch(() => {});
}

async function runTick(): Promise<void> {
  // Reload each tick so watches added/removed while running take effect.
  const watches = await loadWatches();
  const now = new Date();
  const due = watches.filter((w) => w.enabled && isDue(w, now));
  if (due.length === 0) return;

  // Stamp every due watch in a single write BEFORE firing any. This makes the
  // tick the sole writer of lastRunAt, so the next tick (or a still-in-flight
  // run) sees them as already-run and won't double-fire — no read-modify-write
  // race between the concurrent fire-and-forget executions below.
  await markWatchesRan(due.map((w) => w.id), now.toISOString());

  for (const watch of due) {
    void log(`starting watch "${watch.name}" (${watch.id})`);
    // Fire-and-forget: a long research run shouldn't block other due watches.
    void executeWatch(watch)
      .then((r) => log(`completed watch "${watch.name}" (${r.status})`))
      .catch((err: unknown) => log(`watch "${watch.name}" failed: ${err instanceof Error ? err.message : String(err)}`));
  }
}

async function main(): Promise<void> {
  // Refuse to start if a live daemon already holds the lock.
  const existing = await readLock();
  if (existing && isProcessRunning(existing.pid)) {
    process.stderr.write(`Daemon already running (pid ${existing.pid})\n`);
    process.exit(1);
  }

  await mkdir(WATCH_DIR, { recursive: true });
  await Bun.write(DAEMON_PID_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));

  const cleanup = (): void => {
    rm(DAEMON_PID_FILE, { force: true }).catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", cleanup);
  process.on("SIGINT", cleanup);

  await log(`started (pid ${process.pid})`);
  await runTick(); // run an initial tick immediately, then on the interval
  setInterval(() => {
    void runTick().catch((e: unknown) => log(`tick error: ${e instanceof Error ? e.message : String(e)}`));
  }, TICK_MS);
}

main().catch((err: unknown) => {
  process.stderr.write(`[daemon] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
