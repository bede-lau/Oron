/** SQL predicates for blocking reuse of forgotten records and retired vault evidence. */
export type PrivateContextReference={kind:string;id:string};

function ancestrySql(trackOrigin:boolean){
 const originColumn=trackOrigin?'origin,':'';
 const seedOrigin=trackOrigin?"json_extract(ref.value,'$.id'),":'';
 const parentOrigin=trackOrigin?'child.origin,':'';
 return `WITH RECURSIVE scope(owner,referencesJson) AS (VALUES (?,?)), ancestry(${originColumn}id,kind) AS (
    SELECT ${seedOrigin}json_extract(ref.value,'$.id'),json_extract(ref.value,'$.kind') FROM scope, json_each(scope.referencesJson) ref
    UNION
    SELECT ${parentOrigin}ref.value,CASE COALESCE(parent.key,node.key)
      WHEN 'memoryIds' THEN 'memory' WHEN 'wikiIds' THEN 'wiki-page' WHEN 'outcomeIds' THEN 'task-outcome'
      WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=(SELECT owner FROM scope) AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node LEFT JOIN json_tree(r.data) parent ON parent.id=node.parent
    JOIN json_tree(r.data) ref ON ref.parent=node.id
    WHERE node.type='array' AND ref.type NOT IN ('array','object','null')
      AND COALESCE(parent.key,node.key) IN ('memoryIds','wikiIds','outcomeIds')
    UNION
    SELECT ${parentOrigin}node.value,CASE node.key WHEN 'memoryId' THEN 'memory' WHEN 'approvedMemoryId' THEN 'memory' WHEN 'pageId' THEN 'wiki-page'
      WHEN 'proposalId' THEN 'skill-proposal' WHEN 'skillId' THEN 'skill' WHEN 'draftId' THEN 'draft'
      WHEN 'taskCaptureId' THEN 'task-capture' WHEN 'outcomeId' THEN 'task-outcome'
      WHEN 'messageId' THEN 'message' WHEN 'conversationId' THEN 'conversation' END
    FROM ancestry child JOIN records r ON r.owner=(SELECT owner FROM scope) AND r.id=child.id AND r.kind=child.kind
    JOIN json_tree(r.data) node WHERE node.type NOT IN ('array','object','null')
      AND node.key IN ('memoryId','approvedMemoryId','pageId','proposalId','skillId','draftId','taskCaptureId','outcomeId','messageId','conversationId')
    UNION
    SELECT ${parentOrigin}CASE WHEN field.key='sourceRevisions' THEN
      CASE WHEN ref.type='object' THEN ref.value->>'$.id' END ELSE ref.value END,'source'
    FROM ancestry child JOIN records r ON r.owner=(SELECT owner FROM scope) AND r.id=child.id AND r.kind=child.kind
    JOIN json_each(r.data) field JOIN json_each(CASE WHEN field.type='array' THEN field.value ELSE '[]' END) ref
    WHERE (field.key IN ('sourceIds','contextSourceIds') AND ref.type='text')
      OR (field.key='sourceRevisions' AND ref.type='object')
)`;
}

const matchingTombstone=`EXISTS (
 SELECT 1 FROM records f
 WHERE f.owner=(SELECT owner FROM scope) AND f.kind='forget-tombstone'
   AND json_type(f.data,'$.targetKind') IS NOT NULL AND json_type(f.data,'$.targetId') IS NOT NULL
   AND json_extract(f.data,'$.targetKind')=a.kind AND json_extract(f.data,'$.targetId')=a.id
)`;

const retiredSource=`s.kind='source' AND CASE WHEN json_valid(s.data) THEN s.data->>'$.vaultSyncRetired' END=1`;
const matchingRetiredSource=`a.kind='source' AND EXISTS (
 SELECT 1 FROM records s
 WHERE s.owner=(SELECT owner FROM scope) AND s.id=a.id AND ${retiredSource}
)`;
const fencedAncestor=`(${matchingTombstone} OR (${matchingRetiredSource}))`;

const revokingSource=`s.kind='source' AND CASE WHEN json_valid(s.data) THEN s.data->>'$.status'='revoking' END`;
const matchingSourceRevocation=`(a.kind='source' AND EXISTS (
 SELECT 1 FROM records s WHERE s.owner=(SELECT owner FROM scope) AND s.id=a.id AND ${revokingSource}
)) OR EXISTS (
 SELECT 1 FROM records plan JOIN records s ON s.owner=plan.owner AND s.id=(plan.data->>'$.operation')->>'$[1]'
 WHERE plan.owner=(SELECT owner FROM scope) AND plan.kind='source-revocation-target'
   AND plan.data->>'$.targetKind'=a.kind AND plan.data->>'$.targetId'=a.id AND ${revokingSource}
   AND s.data->>'$.revision'=(plan.data->>'$.operation')->>'$[2]'
   AND s.data->>'$.revokedConnectionId' IS (plan.data->>'$.operation')->>'$[3]'
)`;

export function forgottenContextGuard(owner:string,references:readonly PrivateContextReference[],includeSourceRevocation=false){
 if(!references.length)return {sql:'',bindings:[] as string[]};
 // Exact owner reads can keep unrelated records readable while a source is
 // being erased. Its saved target still applies if an intermediate row is gone.
 const pendingSource=includeSourceRevocation?`OR EXISTS (SELECT 1 FROM records s WHERE s.owner=scope.owner AND ${revokingSource})`:'';
 const pendingTarget=includeSourceRevocation?`OR ${matchingSourceRevocation}`:'';
 return {
  sql:`AND NOT EXISTS (${ancestrySql(false)}
   SELECT 1 FROM scope WHERE CASE
   WHEN EXISTS (SELECT 1 FROM records t WHERE t.owner=scope.owner AND t.kind='forget-tombstone')
     OR EXISTS (SELECT 1 FROM records s WHERE s.owner=scope.owner AND ${retiredSource}) ${pendingSource}
   THEN EXISTS (SELECT 1 FROM ancestry a WHERE ${fencedAncestor} ${pendingTarget}) ELSE 0 END)`,
  bindings:[owner,JSON.stringify(references)],
 };
}

/** Returns only input message IDs whose lineage reaches an owner tombstone or retired vault source. */
export function forgottenMessageIdsQuery(owner:string,ids:readonly string[]){
 return {
  sql:`${ancestrySql(true)} SELECT DISTINCT a.origin AS id FROM ancestry a WHERE ${fencedAncestor}`,
  bindings:[owner,JSON.stringify(ids.map(id=>({id,kind:'message'})))],
 };
}
