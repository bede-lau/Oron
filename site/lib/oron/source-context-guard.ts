import {sourceRevisionSql} from './source-revision-proof';
import {sourceExpiryIsCurrentSql} from './source-expiry';
/**
 * SQL predicate for guarded writes and receipt reads that depend on source evidence.
 * Resolve ancestry in the final statement under the caller's shared write cutoff
 * or the database's statement clock when no cutoff is supplied.
 */
export type SourceContextReference = {kind: string; id: string};

export function sourceContextQuery(owner: string, references: readonly SourceContextReference[], limit?: number) {
  // Recursion can only expand these root kinds. Keeping the message-only
  // path flat lets D1 compose it atomically with an exact action proof.
  const expands=references.some(ref=>['memory','wiki-page','task-outcome','task-capture'].includes(ref.kind));
  const expandAncestors=expands?`
        UNION
        SELECT parent.owner,CASE field.key
            WHEN 'memoryIds' THEN 'memory' WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory'
            WHEN 'wikiIds' THEN 'wiki-page' WHEN 'pageId' THEN 'wiki-page'
            WHEN 'outcomeIds' THEN 'task-outcome' WHEN 'outcomeId' THEN 'task-outcome'
            WHEN 'taskCaptureId' THEN 'task-capture'
          END,
          reference.value,record.data,record.updated_at
        FROM contexts parent
        JOIN json_each(parent.data) field
        JOIN json_each(CASE WHEN field.type='array' THEN field.value ELSE json_array(field.value) END) reference
        LEFT JOIN records record ON record.owner=parent.owner AND record.kind=CASE field.key
          WHEN 'memoryIds' THEN 'memory' WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory'
          WHEN 'wikiIds' THEN 'wiki-page' WHEN 'pageId' THEN 'wiki-page'
          WHEN 'outcomeIds' THEN 'task-outcome' WHEN 'outcomeId' THEN 'task-outcome'
          WHEN 'taskCaptureId' THEN 'task-capture'
        END AND record.id=reference.value
        WHERE parent.kind IN ('memory','wiki-page','task-outcome','task-capture')
          AND field.key IN ('memoryIds','memoryId','approvedMemoryId','wikiIds','pageId','outcomeIds','outcomeId','taskCaptureId')
          AND ((field.key IN ('memoryIds','wikiIds','outcomeIds') AND field.type='array')
            OR (field.key IN ('memoryId','approvedMemoryId','pageId','outcomeId','taskCaptureId') AND field.type IN ('text','integer')))
          AND reference.type NOT IN ('array','object','null')`:'';

  return {
    sql: `WITH RECURSIVE contexts(owner,kind,id,data,updated_at) AS (
        SELECT ?,json_extract(ref.value,'$.kind'),json_extract(ref.value,'$.id'),record.data,record.updated_at
        FROM json_each(?) ref
        LEFT JOIN records record ON record.owner=?
          AND record.kind=json_extract(ref.value,'$.kind')
          AND record.id=json_extract(ref.value,'$.id')
        ${expandAncestors}
        ${limit===undefined?'':'LIMIT ?'}
      ), source_refs(owner,id,revision,expires_at,source_ref,context_kind,context_id) AS (
        SELECT context.owner,source.value,NULL,NULL,NULL,context.kind,context.id
        FROM contexts context CROSS JOIN json_each(context.data,'$.sourceIds') source
        UNION ALL
        SELECT context.owner,source.value,NULL,NULL,NULL,context.kind,context.id
        FROM contexts context CROSS JOIN json_each(context.data,'$.contextSourceIds') source
        UNION ALL
        SELECT context.owner,source.value,NULL,NULL,NULL,context.kind,context.id
        FROM contexts context CROSS JOIN json_each(context.data,'$.meta.sourceIds') source
        UNION ALL
        SELECT context.owner,CASE WHEN source.type='object' THEN json_extract(source.value,'$.id') END,
          CASE WHEN source.type='object' THEN COALESCE(json_extract(source.value,'$.revision'),json_extract(source.value,'$.syncedAt')) END,
          CASE WHEN source.type='object' THEN json_extract(source.value,'$.expiresAt') END,
          CASE WHEN source.type='object' THEN source.value END,context.kind,context.id
        FROM contexts context CROSS JOIN json_each(context.data,'$.sourceRevisions') source
        UNION ALL
        SELECT context.owner,context.id,NULL,NULL,NULL,context.kind,context.id
        FROM contexts context WHERE context.kind='source'
      )`,
    bindings: [owner, JSON.stringify(references), owner, ...(limit===undefined?[]:[limit])],
  };
}

export function sourceContextGuard(owner: string, references: readonly SourceContextReference[], now?: number) {
  if (!references.length) return {sql: '', bindings: [] as (string | number)[]};
  const cutoff = now === undefined ? undefined : '?';
  const graph = sourceContextQuery(owner, references);
  // Independent CASE arms keep the composed commitment proof within D1's expression depth.
  return {
    sql: `AND NOT EXISTS (${graph.sql}
      SELECT 1
      WHERE EXISTS (SELECT 1 FROM contexts WHERE data IS NULL)
        OR EXISTS (
          SELECT 1 FROM source_refs ref
          LEFT JOIN records source ON source.owner=ref.owner AND source.kind='source' AND source.id=ref.id
          WHERE CASE
            WHEN source.id IS NULL THEN 1
            WHEN COALESCE(json_extract(source.data,'$.status'),'') NOT IN ('ready','stale') THEN 1
            WHEN COALESCE(json_extract(source.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten') THEN 1
            WHEN NOT ${sourceExpiryIsCurrentSql("json_extract(source.data,'$.expiresAt')",cutoff)} THEN 1
            WHEN NOT ${sourceRevisionSql('source','ref.source_ref','ref.revision',true)} THEN 1
            WHEN NOT ${sourceExpiryIsCurrentSql('ref.expires_at',cutoff)} THEN 1
            ELSE 0 END
        )
    )`,
    bindings: [...graph.bindings, ...(now === undefined ? [] : [now, now])],
  };
}
