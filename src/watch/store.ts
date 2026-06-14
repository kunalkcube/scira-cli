import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type SavedWatch, SavedWatchSchema, type WatchResult } from "../types/index.js";
import { appendJsonl } from "../storage/jsonl.js";

// Scheduled-watch state lives under ~/.scira/watch/, independent of any
// project's run directory — the daemon must reach it without a cwd.
export const WATCH_DIR = join(homedir(), ".scira", "watch");
const WATCHES_FILE = join(WATCH_DIR, "watches.json");
const RESULTS_FILE = join(WATCH_DIR, "results.jsonl");
const CURSOR_FILE = join(WATCH_DIR, "read-cursor.json");

// --- Scheduled watch definitions -----------------------------------------

export async function loadWatches(): Promise<SavedWatch[]> {
  try {
    const raw = (await Bun.file(WATCHES_FILE).json()) as unknown[];
    // Drop entries that no longer match the schema rather than throwing — one
    // corrupt watch shouldn't break the daemon or the CLI banner.
    return raw.flatMap((w) => {
      const parsed = SavedWatchSchema.safeParse(w);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

async function saveWatches(list: SavedWatch[]): Promise<void> {
  await mkdir(WATCH_DIR, { recursive: true });
  await Bun.write(WATCHES_FILE, `${JSON.stringify(list, null, 2)}\n`);
}

export function nextWatchId(existing: SavedWatch[]): string {
  const nums = existing
    .map((w) => /^watch_(\d+)$/u.exec(w.id)?.[1])
    .filter((n): n is string => Boolean(n))
    .map((n) => Number.parseInt(n, 10));
  const next = nums.length > 0 ? Math.max(...nums) + 1 : 1;
  return `watch_${String(next).padStart(3, "0")}`;
}

export async function addWatch(w: SavedWatch): Promise<void> {
  await saveWatches([...(await loadWatches()), w]);
}

export async function removeWatch(id: string): Promise<void> {
  await saveWatches((await loadWatches()).filter((w) => w.id !== id));
}

export async function findWatch(idOrName: string): Promise<SavedWatch | undefined> {
  return (await loadWatches()).find((w) => w.id === idOrName || w.name === idOrName);
}

/**
 * Stamp lastRunAt on several watches in a single read-modify-write. The daemon
 * calls this once per tick for all due watches, so concurrent (fire-and-forget)
 * executions can't race on watches.json and drop each other's stamps.
 */
export async function markWatchesRan(ids: string[], ranAtIso: string): Promise<void> {
  if (ids.length === 0) return;
  const set = new Set(ids);
  const list = await loadWatches();
  await saveWatches(list.map((w) => (set.has(w.id) ? { ...w, lastRunAt: ranAtIso } : w)));
}

// --- Execution results ---------------------------------------------------

export async function appendResult(r: WatchResult): Promise<void> {
  await appendJsonl(RESULTS_FILE, r);
}

/**
 * Results appended since the user last saw them, plus the byte offset to commit
 * once they've actually been shown. This is read-only — it does NOT advance the
 * cursor — so a crash before display can't silently mark results read. The
 * cursor is a byte offset into the append-only file, so we parse only the new
 * tail rather than the whole history on every CLI invocation.
 */
export async function peekUnreadResults(): Promise<{ results: WatchResult[]; nextOffset: number }> {
  let offset = 0;
  try {
    const raw = (await Bun.file(CURSOR_FILE).json()) as { byteOffset?: number };
    offset = raw.byteOffset ?? 0;
  } catch {
    /* no cursor yet — read from the start */
  }

  const file = Bun.file(RESULTS_FILE);
  const size = file.size; // 0 when the file doesn't exist yet
  if (size === 0) return { results: [], nextOffset: 0 };
  if (offset > size) offset = 0; // file was truncated/rotated — re-read from start

  let text = "";
  try {
    text = await file.slice(offset).text();
  } catch {
    return { results: [], nextOffset: offset };
  }

  const results: WatchResult[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      results.push(JSON.parse(line) as WatchResult);
    } catch {
      /* skip a partially-written trailing line */
    }
  }
  return { results, nextOffset: size };
}

/** Advance the read cursor — call only after the results have actually been shown. */
export async function commitReadCursor(byteOffset: number): Promise<void> {
  await mkdir(WATCH_DIR, { recursive: true });
  await Bun.write(CURSOR_FILE, JSON.stringify({ byteOffset }));
}
