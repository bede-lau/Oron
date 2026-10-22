/** SQL predicates shared by memory proposal creation and review. */
export type MemoryProposalReference = { kind: string; id: string; data: string };

export function proposalLineageGuard(refs: MemoryProposalReference[], owner: string, sourceRevisions: { id: string; revision: string | number; expiresAt?: number | null }[], now: number) {
  const sql = `AND NOT EXISTS (
      SELECT 1 FROM json_each(?) ref
      WHERE NOT EXISTS (
        SELECT 1 FROM records r
        WHERE r.owner=? AND r.kind=json_extract(ref.value,'$.kind') AND r.id=json_extract(ref.value,'$.id')
          -- Conversation records are mutable previews/counts; their referenced
          -- messages carry the exact content lineage. Require the container to
          -- remain owner-scoped and present, but do not stale on a later turn.
          AND (r.kind='conversation' OR r.data=json_extract(ref.value,'$.data'))
          AND (r.kind<>'source' OR (json_extract(r.data,'$.status') IN ('ready','stale')
            AND COALESCE(json_extract(r.data,'$.accessStatus'),'') NOT IN ('revoked','denied','disconnected','forgotten')
            AND (json_extract(r.data,'$.expiresAt') IS NULL OR json_extract(r.data,'$.expiresAt')>?)))
          AND (r.kind<>'task-capture' OR json_extract(r.data,'$.expiresAt')>?)
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) ref LEFT JOIN records s
        ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL
        OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision')
        OR json_extract(s.data,'$.status') NOT IN ('ready','stale')
        OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
        OR (json_extract(s.data,'$.expiresAt') IS NOT NULL AND json_extract(s.data,'$.expiresAt')<=?)
        OR (json_extract(ref.value,'$.expiresAt') IS NOT NULL AND json_extract(ref.value,'$.expiresAt')<=?)
    )
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) ref JOIN records tombstone
        ON tombstone.owner=? AND tombstone.kind='forget-tombstone'
        AND json_extract(tombstone.data,'$.targetKind')=json_extract(ref.value,'$.kind')
        AND json_extract(tombstone.data,'$.targetId')=json_extract(ref.value,'$.id')
    )`;
  return {
    sql,
    bindings: [JSON.stringify(refs), owner, now, now, JSON.stringify(sourceRevisions), owner, now, now,
      JSON.stringify(refs.map(ref => ({ kind: ref.kind, id: ref.id }))), owner],
  };
}
