/** SQL predicate for blocking reuse of forgotten records and retired vault evidence. */
export type PrivateContextReference={kind:string;id:string};
export function forgottenContextGuard(owner:string,references:readonly PrivateContextReference[]){
 if(!references.length)return {sql:'',bindings:[] as string[]};
 return {
  sql:`AND NOT EXISTS (WITH RECURSIVE ancestry(id,kind) AS (
    SELECT json_extract(ref.value,'$.id'),json_extract(ref.value,'$.kind') FROM json_each(?) ref
    UNION
    SELECT ref.value,CASE COALESCE(parent.key,node.key)
      WHEN 'memoryIds' THEN 'memory' WHEN 'wikiIds' THEN 'wiki-page' WHEN 'outcomeIds' THEN 'task-outcome'
      WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=? AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node LEFT JOIN json_tree(r.data) parent ON parent.id=node.parent
    JOIN json_tree(r.data) ref ON ref.parent=node.id
    WHERE node.type='array' AND ref.type NOT IN ('array','object','null')
      AND COALESCE(parent.key,node.key) IN ('memoryIds','wikiIds','outcomeIds')
    UNION
    SELECT node.value,CASE node.key WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=? AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node WHERE node.type NOT IN ('array','object','null')
      AND node.key IN ('memoryId','approvedMemoryId','pageId','proposalId','skillId','draftId','taskCaptureId','outcomeId','messageId','conversationId')
    UNION
    SELECT CASE WHEN field.key='sourceRevisions' THEN CASE WHEN ref.type='object' THEN ref.value->>'$.id' END ELSE ref.value END,'source'
    FROM ancestry child JOIN records r ON r.owner=? AND r.id=child.id AND r.kind=child.kind
    JOIN json_each(r.data) field JOIN json_each(CASE WHEN field.type='array' THEN field.value ELSE '[]' END) ref
    WHERE (field.key IN ('sourceIds','contextSourceIds') AND ref.type='text') OR (field.key='sourceRevisions' AND ref.type='object')
  ) SELECT 1 FROM ancestry a JOIN records f ON f.owner=? AND f.kind='forget-tombstone'
    WHERE json_extract(f.data,'$.targetId')=a.id AND json_extract(f.data,'$.targetKind')=a.kind
    UNION ALL
    SELECT 1 FROM ancestry a JOIN records f ON f.owner=? AND f.kind='source' AND f.id=a.id
    WHERE a.kind='source' AND f.data->>'$.vaultSyncRetired'=1)`,
  bindings:[JSON.stringify(references),owner,owner,owner,owner,owner],
 };
}
