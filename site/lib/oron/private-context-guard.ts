/** SQL predicate for blocking writes that depend on a forgotten private record. */
export type PrivateContextReference={kind:string;id:string};
export function forgottenContextGuard(owner:string,references:readonly PrivateContextReference[]){
 if(!references.length)return {sql:'',bindings:[] as string[]};
 return {
  sql:`AND NOT EXISTS (WITH RECURSIVE ancestry(id,kind) AS (
    SELECT json_extract(ref.value,'$.id'),json_extract(ref.value,'$.kind') FROM json_each(?) ref
    UNION
    SELECT ref.value,CASE COALESCE(parent.key,node.key)
      WHEN 'memoryIds' THEN 'memory' WHEN 'wikiIds' THEN 'wiki-page' WHEN 'outcomeIds' THEN 'task-outcome' WHEN 'memoryVersionIds' THEN 'memory-version'
      WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=? AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node LEFT JOIN json_tree(r.data) parent ON parent.id=node.parent
    JOIN json_tree(r.data) ref ON ref.parent=node.id
    WHERE node.type='array' AND ref.type NOT IN ('array','object','null')
      AND COALESCE(parent.key,node.key) IN ('memoryIds','wikiIds','outcomeIds','memoryVersionIds')
    UNION
    SELECT node.value,CASE node.key WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'memoryVersionId' THEN 'memory-version' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=? AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node WHERE node.type NOT IN ('array','object','null')
      AND node.key IN ('memoryId','approvedMemoryId','memoryVersionId','pageId','proposalId','skillId','draftId','taskCaptureId','outcomeId','messageId','conversationId')
  ) SELECT 1 FROM ancestry a JOIN records f ON f.owner=? AND f.kind='forget-tombstone'
    WHERE json_extract(f.data,'$.targetId')=a.id AND json_extract(f.data,'$.targetKind')=a.kind)`,
  bindings:[JSON.stringify(references),owner,owner,owner],
 };
}
