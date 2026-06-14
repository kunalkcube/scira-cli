import { type SavedWatch } from "../types/index.js";

// All scheduling is in local wall-clock time: "run at 09:00" means the user's
// 09:00. Day-of-week is 0=Sun … 6=Sat.

function startOfDay(d: Date): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}

function parseHHMM(atHHMM: string): { hours: number; minutes: number } {
  const [h, m] = atHHMM.split(":").map(Number);
  return { hours: h ?? 0, minutes: m ?? 0 };
}

function atTimeOn(day: Date, atHHMM: string): Date {
  const { hours, minutes } = parseHHMM(atHHMM);
  const t = new Date(day);
  t.setHours(hours, minutes, 0, 0);
  return t;
}

// Weekly watches fire on the weekday they were created on.
function weeklyDow(watch: SavedWatch): number {
  return new Date(watch.createdAt).getDay();
}

function firesOn(watch: SavedWatch, dow: number): boolean {
  switch (watch.frequency) {
    case "day":
      return true;
    case "weekday":
      return dow !== 0 && dow !== 6;
    case "week":
      return dow === weeklyDow(watch);
  }
}

/**
 * True when the watch should run at `now`: today is an eligible day, the trigger
 * time has passed, and it hasn't already run today. The already-ran-today guard
 * is what makes the daemon's 60s tick idempotent.
 */
export function isDue(watch: SavedWatch, now: Date): boolean {
  if (!firesOn(watch, now.getDay())) return false;

  const target = atTimeOn(now, watch.atHHMM);
  if (now < target) return false; // trigger time hasn't arrived yet today

  if (watch.lastRunAt === null) return true;
  return new Date(watch.lastRunAt) < startOfDay(target);
}

/** The next wall-clock time this watch will fire, scanning up to two weeks out. */
export function nextRunAt(watch: SavedWatch, from: Date): Date {
  const cursor = new Date(from);
  for (let i = 0; i < 14; i++) {
    const candidate = atTimeOn(cursor, watch.atHHMM);
    if (firesOn(watch, candidate.getDay()) && candidate > from) return candidate;
    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }
  return atTimeOn(cursor, watch.atHHMM);
}
