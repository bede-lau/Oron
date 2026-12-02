import {sourceRevisionSql} from './source-revision-proof';
/**
 * SQL predicate for preventing writes that depend on unavailable or changed
 * source evidence. The ancestry is resolved inside the write statement so a
 * source revoke/expiry racing the caller's earlier read cannot be bypassed.
 */
export type SourceContextReference = {kind: string; id: string};

export function sourceContextGuard(owner: string, references: readonly SourceContextReference[], now: number) {
  if (!references.length) return {sql: '', bindings: [] as (string | number)[]};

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
          reference.value,record.data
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
    sql: `AND NOT EXISTS (
      WITH RECURSIVE contexts(owner,kind,id,data) AS (
        SELECT ?,json_extract(ref.value,'$.kind'),json_extract(ref.value,'$.id'),record.data
        FROM json_each(?) ref
        LEFT JOIN records record ON record.owner=?
          AND record.kind=json_extract(ref.value,'$.kind')
          AND record.id=json_extract(ref.value,'$.id')
        ${expandAncestors}
      ), source_refs(owner,id,revision,expires_at,source_ref) AS (
        SELECT context.owner,source.value,NULL,NULL,NULL
        FROM contexts context CROSS JOIN json_each(context.data,'$.sourceIds') source
        UNION ALL
        SELECT context.owner,source.value,NULL,NULL,NULL
        FROM contexts context CROSS JOIN json_each(context.data,'$.contextSourceIds') source
        UNION ALL
        SELECT context.owner,source.value,NULL,NULL,NULL
        FROM contexts context CROSS JOIN json_each(context.data,'$.meta.sourceIds') source
        UNION ALL
        SELECT context.owner,CASE WHEN source.type='object' THEN json_extract(source.value,'$.id') END,
          CASE WHEN source.type='object' THEN COALESCE(json_extract(source.value,'$.revision'),json_extract(source.value,'$.syncedAt')) END,
          CASE WHEN source.type='object' THEN json_extract(source.value,'$.expiresAt') END,
          CASE WHEN source.type='object' THEN source.value END
        FROM contexts context CROSS JOIN json_each(context.data,'$.sourceRevisions') source
        UNION ALL
        SELECT context.owner,context.id,NULL,NULL,NULL
        FROM contexts context WHERE context.kind='source'
      )
      SELECT 1
      WHERE EXISTS (SELECT 1 FROM contexts WHERE data IS NULL)
        OR EXISTS (
          SELECT 1 FROM source_refs ref
          LEFT JOIN records source ON source.owner=ref.owner AND source.kind='source' AND source.id=ref.id
          WHERE source.id IS NULL
            OR COALESCE(json_extract(source.data,'$.status'),'') NOT IN ('ready','stale')
            OR COALESCE(json_extract(source.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten')
            OR (json_extract(source.data,'$.expiresAt') IS NOT NULL
              AND CAST(json_extract(source.data,'$.expiresAt') AS REAL)<=?)
            OR NOT ${sourceRevisionSql('source','ref.source_ref','ref.revision',true)}
            OR (ref.expires_at IS NOT NULL AND CAST(ref.expires_at AS REAL)<=?)
        )
    )`,
    bindings: [owner, JSON.stringify(references), owner, now, now] as (string | number)[],
  };
}
