import {hasWorkflowReceipt,messageConversation,workflowRequestMarker,workflowRunMarker} from '../../db/workflow-history-sql';

export const pendingWorkspaceForgetKind = 'workspace-forget-pending';
export const pendingWorkspaceForgetPrefix = pendingWorkspaceForgetKind + ':';
export const legacyWorkflowReadCertificatePrefix = 'legacy-workflow-erase-read-v1:';
export const workflowContextAnchorSql = "(CASE WHEN ref.type='object' THEN ref.value ELSE '{}' END)";
export const ownerErasePendingSql = (owner:string) => `EXISTS (SELECT 1 FROM records pending WHERE pending.owner=${owner} AND pending.kind='${pendingWorkspaceForgetKind}')`;

export function workflowCopyBindingSql(run:string,copy:string){
  return `${copy}.owner=${run}.owner AND ${copy}.kind='message' AND ${hasWorkflowReceipt(`${copy}.data`)}
    AND ${workflowRunMarker(`${copy}.data`)}=${run}.id AND json_extract(${copy}.data,'$.role')='assistant'
    AND ${messageConversation(`${copy}.data`)}=${messageConversation(`${run}.data`)}
    AND (${workflowRequestMarker(`${copy}.data`)} IS NULL OR ${workflowRequestMarker(`${copy}.data`)}=${run}.data->>'$.requestId')`;
}

export function completedLegacyWorkflowEraseSql(owner:string,fence:string){
  const data=`${fence}.data`;
  return `${fence}.owner=${owner} AND ${fence}.kind='forget-tombstone' AND json_type(${data},'$.targetKind') IS NOT NULL
    AND json_extract(${data},'$.targetKind')='conversation' AND json_type(${data},'$.targetId') IS NOT NULL AND json_type(${data},'$.targetId')='text'
    AND json_type(${data},'$.workflowCopyIds') IS NULL AND json_type(${data},'$.legacyWorkflowRepairVersion') IS NULL
    AND NOT EXISTS (SELECT 1 FROM records live WHERE live.id=json_extract(${data},'$.targetId'))`;
}

function legacyWorkflowReadCertifiedSql(owner:string,current:string){
  return `EXISTS (SELECT 1 FROM keys checked WHERE checked.key='${legacyWorkflowReadCertificatePrefix}'||${owner} AND checked.value=CAST(${current} AS TEXT))`;
}

export const legacyWorkflowReceiptFlags={reply:1,fullPreview:2,previewPrefix:4,splitPreview:8} as const;
// Both historical append and the SQLite conversation repair used this limit.
export const legacyWorkflowPreviewLimit=160;

/** Classify proved retired matches to the saved reply and stored host preview.
 * Only the exact bound workflow chain can reach a missing anchor in a completed old erase. */
export function legacyWorkflowReceiptMaskSql(owner:string,current:string,assistant:string,host:string,preview:string){
  const anchor=workflowContextAnchorSql;
  const anchorId=`${anchor}->>'$.id'`,anchorHost=`${anchor}->>'$.conversationId'`;
  const {reply,fullPreview,previewPrefix,splitPreview}=legacyWorkflowReceiptFlags;
  // Compare the stored preview with summaries, independent of message timestamp ties.
  // The caller checks cutoff lengths using the preview read in this same snapshot.
  const previewBytes=`CAST(${preview} AS BLOB)`,previewSize=`length(${previewBytes})`;
  const summaryBytes="CAST(candidate.data->>'$.content.summary' AS BLOB)";
  const nextScalar=`unicode(CAST(substr(${summaryBytes},${previewSize}-2,4) AS TEXT))`;
  const expectedHigh=`CAST(char(55296+((${nextScalar}-65536)>>10)) AS BLOB)`;
  return `CASE WHEN ${legacyWorkflowReadCertifiedSql(owner,current)} THEN 0
    WHEN NOT EXISTS (SELECT 1 FROM records fence WHERE ${completedLegacyWorkflowEraseSql(owner,'fence')}) THEN 0
    ELSE (WITH RECURSIVE previewMatches(slot,id) AS (
      SELECT CASE WHEN ${summaryBytes}=${previewBytes} THEN ${fullPreview}
        WHEN ${previewSize}>=${legacyWorkflowPreviewLimit} AND substr(${summaryBytes},1,${previewSize})=${previewBytes} THEN ${previewPrefix}
        WHEN ${previewSize}>=${legacyWorkflowPreviewLimit} AND ${nextScalar} BETWEEN 65536 AND 1114111
          AND substr(${summaryBytes},1,${previewSize}-3)=substr(${previewBytes},1,${previewSize}-3)
          AND (substr(${previewBytes},-3)=${expectedHigh} OR hex(substr(${previewBytes},-3))='EFBFBD') THEN ${splitPreview}
        ELSE 0 END,candidate.id FROM records candidate
        WHERE ${previewSize}>0 AND candidate.owner=${owner} AND candidate.kind='message'
          AND ${messageConversation('candidate.data')}=${host} AND ${hasWorkflowReceipt('candidate.data')}
          AND json_extract(candidate.data,'$.role')='assistant'
    ), ancestry(slot,id,conversationId) AS (
      SELECT ${reply},${assistant},${host}
      UNION SELECT slot,id,${host} FROM previewMatches WHERE slot<>0
      UNION SELECT step.slot,${anchorId},${anchorHost}
        FROM ancestry step
        JOIN records copy ON copy.id=step.id AND ${messageConversation('copy.data')}=step.conversationId
        JOIN records run ON run.id=${workflowRunMarker('copy.data')} AND run.owner=${owner} AND run.kind='workflow-run'
          AND ${workflowCopyBindingSql('run','copy')}
        JOIN json_each(run.data,'$.lineage.contextMessageRefs') ref ON ref.type='object'
        LEFT JOIN records original ON original.id=${anchorId}
        WHERE json_type(${anchor},'$.id')='text' AND ${anchorId}<>''
          AND json_type(${anchor},'$.conversationId')='text' AND ${anchorHost}<>''
          AND (original.id IS NULL OR (original.owner=${owner} AND original.kind='message' AND ${messageConversation('original.data')}=${anchorHost}))
    ) SELECT COALESCE(SUM(DISTINCT origin.slot),0) FROM ancestry origin
      WHERE origin.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM records original WHERE original.id=origin.id)
        AND EXISTS (SELECT 1 FROM records fence WHERE ${completedLegacyWorkflowEraseSql(owner,'fence')}
          AND json_extract(fence.data,'$.targetId')=origin.conversationId)) END`;
}

/** One completed legacy root that still has a proved directly copied assistant. */
export function legacyWorkflowOrphanRootSql(owner:string){
  const anchor=workflowContextAnchorSql;
  const target="json_extract(fence.data,'$.targetId')";
  // Drive lookups from workflow runs and their captured anchors. Starting from
  // tombstones lets SQLite rescan ordinary owner messages for each deleted chat.
  return `SELECT fence.id,${target} AS targetId FROM records run
    CROSS JOIN json_each(run.data,'$.lineage.contextMessageRefs') ref
    CROSS JOIN records fence
    WHERE run.owner=${owner} AND run.kind='workflow-run' AND ref.type='object'
      AND ${completedLegacyWorkflowEraseSql('run.owner','fence')}
      AND ${anchor}->>'$.conversationId'=${target} AND ${messageConversation('run.data')}<>${target}
      AND json_type(${anchor},'$.id')='text' AND ${anchor}->>'$.id'<>''
      AND NOT EXISTS (SELECT 1 FROM records original WHERE original.id=${anchor}->>'$.id')
      AND EXISTS (SELECT 1 FROM records copy WHERE ${workflowCopyBindingSql('run','copy')})
    ORDER BY fence.created_at,fence.id LIMIT 1`;
}

/** A null revision means that the owner has a committed but unfinished erase. */
export function workspacePrivacyRevisionSql(owner:string,revision:string) {
  return `CASE WHEN ${ownerErasePendingSql(owner)} THEN NULL ELSE COALESCE(${revision},0) END`;
}

/** Guard authenticated projections while a prior completed erase still has a proved copy. */
export function workspaceProjectionRevisionSql(owner:string,revision:string){
  const current=`COALESCE(${revision},0)`;
  return `CASE WHEN ${ownerErasePendingSql(owner)} THEN NULL
    WHEN ${legacyWorkflowReadCertifiedSql(owner,current)} THEN ${current}
    WHEN EXISTS (${legacyWorkflowOrphanRootSql(owner)}) THEN NULL ELSE ${current} END`;
}
