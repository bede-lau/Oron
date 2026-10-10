type SyncableSource = { id: string; [key: string]: unknown };

export function selectSyncBatch<T extends SyncableSource>(
  sources: T[],
  cursor?: string,
  limit = 10,
): { batch: T[]; total: number; remaining: number; nextCursor: string | null } {
  const remote = sources.filter((source) => source.provider !== "note").sort((a, b) => a.id.localeCompare(b.id));
  const pending = cursor ? remote.filter((source) => source.id.localeCompare(cursor) > 0) : remote;
  const batch = pending.slice(0, Math.max(0, limit));
  return {
    batch,
    total: remote.length,
    remaining: Math.max(0, pending.length - batch.length),
    nextCursor: batch.at(-1)?.id ?? null,
  };
}
