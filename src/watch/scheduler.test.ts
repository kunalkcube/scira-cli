import { describe, it, expect } from "bun:test";
import { isDue, nextRunAt } from "./scheduler.js";
import { type SavedWatch } from "../types/index.js";

// Calendar anchors used throughout (local time):
//   Fri 2026-06-12 · Sat 2026-06-13 · Sun 2026-06-14 · Mon 2026-06-15 · Tue 2026-06-16
const MON = new Date(2026, 5, 15, 9, 0, 0); // weeklyDow source for "week" watches

function mk(partial: Partial<SavedWatch> = {}): SavedWatch {
  return {
    id: "watch_001",
    name: "test",
    goal: "goal",
    projectRoot: "/tmp",
    frequency: "day",
    atHHMM: "09:00",
    createdAt: MON.toISOString(),
    lastRunAt: null,
    enabled: true,
    ...partial
  };
}

describe("isDue — daily", () => {
  it("not due before the trigger time", () => {
    expect(isDue(mk(), new Date(2026, 5, 14, 8, 59))).toBe(false);
  });
  it("due once the trigger time passes and it never ran", () => {
    expect(isDue(mk(), new Date(2026, 5, 14, 9, 1))).toBe(true);
  });
  it("not due again after already running today", () => {
    const w = mk({ lastRunAt: new Date(2026, 5, 14, 9, 0).toISOString() });
    expect(isDue(w, new Date(2026, 5, 14, 18, 0))).toBe(false);
  });
  it("due again the next day", () => {
    const w = mk({ lastRunAt: new Date(2026, 5, 13, 9, 0).toISOString() });
    expect(isDue(w, new Date(2026, 5, 14, 9, 1))).toBe(true);
  });
});

describe("isDue — weekday", () => {
  it("does not fire on the weekend", () => {
    const w = mk({ frequency: "weekday" });
    expect(isDue(w, new Date(2026, 5, 13, 10, 0))).toBe(false); // Sat
    expect(isDue(w, new Date(2026, 5, 14, 10, 0))).toBe(false); // Sun
  });
  it("fires on a weekday after the trigger time", () => {
    const w = mk({ frequency: "weekday" });
    expect(isDue(w, new Date(2026, 5, 15, 10, 0))).toBe(true); // Mon
  });
});

describe("isDue — weekly", () => {
  it("fires only on the weekday it was created (Monday)", () => {
    const w = mk({ frequency: "week" }); // createdAt is a Monday
    expect(isDue(w, new Date(2026, 5, 15, 10, 0))).toBe(true); // Mon
    expect(isDue(w, new Date(2026, 5, 16, 10, 0))).toBe(false); // Tue
  });
  it("fires the following week once a week has passed", () => {
    const w = mk({ frequency: "week", lastRunAt: new Date(2026, 5, 15, 9, 0).toISOString() });
    expect(isDue(w, new Date(2026, 5, 22, 9, 1))).toBe(true); // next Mon
  });
});

describe("nextRunAt", () => {
  it("daily: rolls to tomorrow once today's slot has passed", () => {
    const next = nextRunAt(mk(), new Date(2026, 5, 14, 10, 0));
    expect(next.getTime()).toBe(new Date(2026, 5, 15, 9, 0).getTime());
  });
  it("weekday: skips the weekend", () => {
    const w = mk({ frequency: "weekday" });
    const next = nextRunAt(w, new Date(2026, 5, 12, 10, 0)); // Fri after 09:00
    expect(next.getTime()).toBe(new Date(2026, 5, 15, 9, 0).getTime()); // → Mon
  });
});
