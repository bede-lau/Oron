/** Content-free, owner-scoped suppression for a reviewed or forgotten habit. */
export type BehaviorSuppressionReason = 'forgotten' | 'rejected';

export async function behaviorSuppressionId(owner: string, behaviorKey: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${owner}\u0000${behaviorKey}`));
  const hash = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `behavior-suppression-${hash}`;
}

export async function behaviorSuppressionStatement(
  database: D1Database,
  owner: string,
  behaviorKey: string,
  reason: BehaviorSuppressionReason,
  now = Date.now(),
  pendingProposalId?: string,
) {
  const id = await behaviorSuppressionId(owner, behaviorKey);
  if (pendingProposalId) {
    return database.prepare("INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'behavior-suppression',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='memory-proposal' AND id=? AND json_extract(data,'$.status')='pending')")
      .bind(id, owner, JSON.stringify({ reason }), now, now, owner, pendingProposalId);
  }
  return database.prepare("INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'behavior-suppression',?,?,?)")
    .bind(id, owner, JSON.stringify({ reason }), now, now);
}

export async function behaviorIsSuppressed(database: D1Database, owner: string, behaviorKey: string): Promise<boolean> {
  const id = await behaviorSuppressionId(owner, behaviorKey);
  return Boolean(await database.prepare("SELECT 1 AS present FROM records WHERE owner=? AND kind='behavior-suppression' AND id=?")
    .bind(owner, id).first<{ present: number }>());
}

/** Opaque suppression IDs for a complete key set (see behaviorSuppressionKeys). */
export async function behaviorSuppressionIds(owner: string, keys: readonly string[]): Promise<string[]> {
  return [...new Set(await Promise.all(keys.map(key => behaviorSuppressionId(owner, key))))].sort();
}

export async function anyBehaviorSuppressed(database: D1Database, owner: string, keys: readonly string[]): Promise<boolean> {
  if (!keys.length) return false;
  return Boolean(await database.prepare("SELECT 1 AS present FROM records WHERE owner=? AND kind='behavior-suppression' AND id IN (SELECT value FROM json_each(?)) LIMIT 1")
    .bind(owner, JSON.stringify(await behaviorSuppressionIds(owner, keys))).first<{ present: number }>());
}

/** SQL clause (prefixed with AND) for the same statement as a write: none of the set is suppressed. */
export async function notSuppressedGuard(owner: string, keys: readonly string[]): Promise<{ sql: string; bindings: string[] }> {
  if (!keys.length) return { sql: '', bindings: [] };
  return {
    sql: " AND NOT EXISTS (SELECT 1 FROM records suppression WHERE suppression.owner=? AND suppression.kind='behavior-suppression' AND suppression.id IN (SELECT value FROM json_each(?)))",
    bindings: [owner, JSON.stringify(await behaviorSuppressionIds(owner, keys))],
  };
}

export async function behaviorSuppressionStatements(database: D1Database, owner: string, keys: readonly string[], reason: BehaviorSuppressionReason, now = Date.now(), pendingProposalId?: string) {
  return Promise.all([...new Set(keys)].map(key => behaviorSuppressionStatement(database, owner, key, reason, now, pendingProposalId)));
}
