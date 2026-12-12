import {HttpError} from './auth';
import {sourceContextQuery,type SourceContextReference} from './source-context-guard';
import {sourceExpiryIsCurrentSql} from './source-expiry';
import {sourceRevisionSql,type GmailDocumentProof} from './source-revision-proof';

const maxEntries = 128;
const maxBytes = 32 * 1024;
const unavailable = () => new HttpError(409,'Inherited source evidence changed or could not be checked. Ask again using current sources.');

type Deadline = string | number | null;
type Leaf = {
  id: string;
  revision: string | number;
  expiresAt: Deadline;
  sourceExpiresAt: Deadline;
  fence?: 'access';
  gmailProof?: GmailDocumentProof;
};
export type InheritedSourceProof = {v:1;sources:Leaf[]};
export const messageSourceProofKind = 'inherited-source-proof';
export const messageSourceProofId = (id:string) => messageSourceProofKind + '-' + id;
type RootStamp = { updatedAt:number; version:number|null; learnedVersion:number|null };
type Root = SourceContextReference & {stamp?:RootStamp};

export function sourceRootStamp(value: {updatedAt:number;version?:unknown;learned?:{version?:unknown}|null}):RootStamp {
  return {
    updatedAt:value.updatedAt,
    version:typeof value.version === 'number' ? value.version : null,
    learnedVersion:typeof value.learned?.version === 'number' ? value.learned.version : null,
  };
}

type SourceRow = {group:'source';id:string;kind:null;stamp:null;learnedStamp:null;updatedAt:null;
  revision:string|number;expiresAt:Deadline;sourceExpiresAt:Deadline;rawRef:string|null;eligible:number};
type NodeRow = {group:'node';id:string;kind:string;stamp:number|null;learnedStamp:number|null;updatedAt:number|null};
const usableStatus = (source:string) => `COALESCE(json_extract(${source}.data,'$.status'),'') IN ('ready','stale')
  AND COALESCE(json_extract(${source}.data,'$.accessStatus'),'') NOT IN ('revoked','denied','disconnected','forgotten')
  AND COALESCE(json_extract(${source}.data,'$.vaultSyncRetired'),0)<>1`;

function leaf(row:SourceRow):Leaf {
  const raw = row.rawRef ? JSON.parse(row.rawRef) : null;
  const ref:Leaf = {id:row.id,revision:row.revision,expiresAt:row.expiresAt,sourceExpiresAt:row.sourceExpiresAt};
  if (raw?.fence === 'access') ref.fence = 'access';
  if (raw?.gmailProof) {
    const {grant,documents} = raw.gmailProof as GmailDocumentProof;
    ref.gmailProof = {grant,documents:documents.map(({id,digest})=>({id,digest}))};
  }
  return ref;
}

export async function captureInheritedSources(database:D1Database,owner:string,roots:readonly Root[]):Promise<InheritedSourceProof|undefined> {
  if (!roots.length) return;
  if (roots.length>maxEntries) throw unavailable();
  const graph = sourceContextQuery(owner,roots.map(({kind,id})=>({kind,id})),maxEntries+1);
  const result=await database.prepare(`${graph.sql},
    inherited AS (
      SELECT DISTINCT ref.id,COALESCE(ref.revision,json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at) AS revision,
        ref.expires_at AS expiresAt,json_extract(s.data,'$.expiresAt') AS sourceExpiresAt,
        CASE WHEN length(CAST(ref.source_ref AS BLOB))<=${maxBytes} THEN ref.source_ref END AS rawRef,
        CASE WHEN COALESCE(length(CAST(ref.source_ref AS BLOB)),0)>${maxBytes} THEN 0
          WHEN ${usableStatus('s')}
          AND ${sourceExpiryIsCurrentSql("json_extract(s.data,'$.expiresAt')")}
          AND ${sourceExpiryIsCurrentSql('ref.expires_at')}
          AND ${sourceRevisionSql('s','ref.source_ref','ref.revision',true)} THEN 1 ELSE 0 END AS eligible
      FROM source_refs ref LEFT JOIN records s ON s.id=ref.id AND s.owner=ref.owner AND s.kind='source'
      WHERE ref.source_ref IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM source_refs exact WHERE exact.context_kind=ref.context_kind AND exact.context_id=ref.context_id
          AND exact.id=ref.id AND exact.source_ref IS NOT NULL
      )
      LIMIT ${maxEntries+1}
    )
    SELECT 'node' AS "group",id,kind,updated_at AS updatedAt,
      CASE WHEN json_type(data,'$.version') IN ('integer','real') THEN json_extract(data,'$.version') END AS stamp,
      CASE WHEN json_type(data,'$.learned.version') IN ('integer','real') THEN json_extract(data,'$.learned.version') END AS learnedStamp,
      NULL AS revision,NULL AS expiresAt,NULL AS sourceExpiresAt,NULL AS rawRef,NULL AS eligible FROM contexts
    UNION ALL
    SELECT 'source',id,NULL,NULL,NULL,NULL,revision,expiresAt,sourceExpiresAt,rawRef,eligible FROM inherited`)
    .bind(...graph.bindings).all<NodeRow|SourceRow>();
  const nodes=new Map<string,NodeRow>();
  const sources:Leaf[]=[];
  for(const row of result.results||[]){
    if(row.group==='node'){
      if(row.updatedAt===null) throw unavailable();
      nodes.set(JSON.stringify([row.kind,row.id]),row);
    }else{
      if(!row.eligible||sources.length===maxEntries) throw unavailable();
      sources.push(leaf(row));
    }
  }
  if(nodes.size>maxEntries) throw unavailable();
  for(const {kind,id,stamp} of roots){
    const fresh=nodes.get(JSON.stringify([kind,id]));
    if(!fresh||stamp&&(fresh.updatedAt!==stamp.updatedAt||fresh.stamp!==stamp.version||fresh.learnedStamp!==stamp.learnedVersion))throw unavailable();
  }
  if(!sources.length)return;
  const proof:InheritedSourceProof={v:1,sources};
  if(new TextEncoder().encode(JSON.stringify(proof)).length>maxBytes)throw unavailable();
  return proof;
}

/** Keep different constraints on the same leaf: an access grant and an exact revision can both matter. */
export function mergeInheritedSourceProofs(proofs:Iterable<InheritedSourceProof|undefined>) {
  const leaves=new Map<string,Leaf>();
  for(const proof of proofs)for(const leaf of proof?.sources??[])leaves.set(JSON.stringify(leaf),leaf);
  if(!leaves.size)return;
  const proof:InheritedSourceProof={v:1,sources:[...leaves.values()]};
  if(leaves.size>maxEntries||new TextEncoder().encode(JSON.stringify(proof)).length>maxBytes)throw unavailable();
  return proof;
}

function invalidInheritedSourcesSql(owner:string,proof:string,cutoff:string) {
  return `CASE
    WHEN json_extract(${proof},'$.v') IS NOT 1 OR json_type(${proof},'$.sources') IS NOT 'array' THEN 1
    WHEN json_array_length(${proof},'$.sources') NOT BETWEEN 1 AND ${maxEntries} THEN 1
    WHEN EXISTS (
      SELECT 1 FROM json_each(${proof},'$.sources') ref
      LEFT JOIN records s ON s.id=json_extract(ref.value,'$.id') AND s.owner=${owner} AND s.kind='source'
      WHERE CASE
        WHEN s.id IS NULL OR (${usableStatus('s')}) IS NOT TRUE THEN 1
        WHEN json_type(ref.value,'$.revision') IS NULL THEN 1
        WHEN NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')",true)} THEN 1
        WHEN NOT ${sourceExpiryIsCurrentSql("json_extract(s.data,'$.expiresAt')",cutoff)} THEN 1
        WHEN NOT ${sourceExpiryIsCurrentSql("json_extract(ref.value,'$.expiresAt')",cutoff)} THEN 1
        WHEN NOT ${sourceExpiryIsCurrentSql("json_extract(ref.value,'$.sourceExpiresAt')",cutoff)} THEN 1
        WHEN EXISTS (SELECT 1 FROM records t WHERE t.owner=${owner} AND t.kind='forget-tombstone'
          AND json_extract(t.data,'$.targetKind')='source' AND json_extract(t.data,'$.targetId')=s.id) THEN 1
        ELSE 0 END
    ) THEN 1 ELSE 0 END`;
}

/** A null value marks a recorded but invalid proof. No map entry preserves older unversioned history. */
export async function readMessageSourceProofs(database:D1Database,owner:string,ids:readonly string[],now?:number) {
  const unique=[...new Set(ids)];
  const proofs=new Map<string,InheritedSourceProof|null>();
  for(let offset=0;offset<unique.length;offset+=100){
    const rows=await database.prepare(`WITH wanted(id,cutoff) AS (
      SELECT value,${now===undefined?"round(unixepoch('subsec')*1000)":'?'} FROM json_each(?)
    ), saved AS (
      SELECT wanted.id,wanted.cutoff,p.owner,json_extract(p.data,'$.proof') AS proof FROM wanted
      CROSS JOIN records p ON p.id='${messageSourceProofKind}-'||wanted.id AND p.owner=? AND p.kind='${messageSourceProofKind}'
    )
    SELECT id,CASE WHEN NOT (${invalidInheritedSourcesSql('saved.owner','saved.proof','saved.cutoff')}) THEN proof END AS proof FROM saved`)
      .bind(...(now===undefined?[]:[now]),JSON.stringify(unique.slice(offset,offset+100)),owner)
      .all<{id:string;proof:string|null}>();
    for(const row of rows.results??[])proofs.set(row.id,row.proof===null?null:JSON.parse(row.proof) as InheritedSourceProof);
  }
  return proofs;
}

export function inheritedSourceGuard(owner:string,proof:unknown,now?:number) {
  if(proof===undefined)return {sql:'',bindings:[] as (string|number)[]};
  const encoded=JSON.stringify(proof);
  if(!encoded||new TextEncoder().encode(encoded).length>maxBytes)return {sql:' AND 0',bindings:[] as (string|number)[]};
  return {
    sql:` AND NOT EXISTS (
      WITH original(owner,proof,cutoff) AS (VALUES (?,?,${now===undefined?"round(unixepoch('subsec')*1000)":'?'}))
      SELECT 1 FROM original WHERE ${invalidInheritedSourcesSql('original.owner','original.proof','original.cutoff')}
    )`,
    bindings:[owner,encoded,...(now===undefined?[]:[now])],
  };
}
