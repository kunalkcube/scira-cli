import { join } from "node:path";
import { WATCH_DIR } from "./store.js";

export { isProcessRunning } from "../utils/process.js";

export const DAEMON_PID_FILE = join(WATCH_DIR, "daemon.pid.json");
export const DAEMON_LOG_FILE = join(WATCH_DIR, "daemon.log");

export type DaemonLock = { pid: number; startedAt: string };

export async function readLock(): Promise<DaemonLock | null> {
  try {
    return (await Bun.file(DAEMON_PID_FILE).json()) as DaemonLock;
  } catch {
    return null;
  }
}
