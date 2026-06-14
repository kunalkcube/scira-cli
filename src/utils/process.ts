/** True if a process with this pid is currently running. Signal 0 is an existence check — it never kills. */
export function isProcessRunning(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
