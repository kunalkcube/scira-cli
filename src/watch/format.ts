/** "3 added, 1 removed" — or "" when nothing changed. Shared by the notifier and the CLI banner. */
export function formatDiffCounts(added: number, removed: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} added`);
  if (removed > 0) parts.push(`${removed} removed`);
  return parts.join(", ");
}
