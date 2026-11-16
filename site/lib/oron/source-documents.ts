import {db,type Data,type RecordItem} from './store';
import {sourceConnectionSqlGuard} from './source-sync';
import {HttpError} from './auth';
import type {SourceDocument} from './providers';
import {isSourceEligible,knowledgeQueryTerms} from './knowledge';
import {directSourceTitleKey,isCanonicalDirectSourceUrl} from './direct-source-identity';
import {notionPageIdFromUrl} from './notion-page-reference';
import type {DirectSourceProvider} from './direct-source-reply';
import {assertOperation} from './integration-operations';

const MAX_DOCUMENTS=200;
const MAX_DOCUMENT_CHARS=60_000;
const MAX_INDEX_CHARS=6_000_000;
const MATCH_LIMIT=120;
const MATCH_BYTES=7_000_000;
const WIKI_DOCUMENTS_PER_SOURCE=8;

type IndexedDocument={
 id:string;
 data:Data;
};

export type LoadedSourceDocument={
 id:string;
 documentId?:string;
 title:string;
 url:string;
 content:string;
 sourceId:string;
 parentRevision:number;
 updatedAt?:number;
 capturedAt?:string|number;
 partial?:boolean;
 provider?:string;
};

function cleanContent(value:unknown){
 return String(value??'').slice(0,MAX_DOCUMENT_CHARS);
}
function cleanTitle(value:unknown){return String(value??'Untitled document').slice(0,160);}
function cleanUrl(value:unknown){return String(value??'').slice(0,2048);}
async function derivedId(sourceId:string,revision:number,syncToken:string,documentId:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${sourceId}\u0000${revision}\u0000${syncToken}\u0000${documentId}`));
 return `source-document-${Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('')}`;
}

/**
 * Keeps the full per-document corpus outside the aggregate source preview. The
 * parent source is advanced first in the same D1 batch as children; child
 * inserts can only succeed after that exact revision and nonce exist.
 */
export async function indexSourceDocuments(input:{owner:string;source:RecordItem;documents:SourceDocument[];parentData:Data;syncedAt:number;connectionGeneration?:string|null;onBatchPhase?:(phase:'uncertain'|'not-committed'|'committed')=>void}){
 const {owner,source,parentData,syncedAt}=input;
 const previousRevision=Number(source.revision||0);
 const parentRevision=previousRevision+1;
 const syncToken=crypto.randomUUID();
 let total=0;let truncated=input.documents.length>MAX_DOCUMENTS;
 const indexed:IndexedDocument[]=[];
 for(const document of input.documents.slice(0,MAX_DOCUMENTS)){
  const raw=String(document.content??'');const remaining=Math.max(0,MAX_INDEX_CHARS-total);
  const content=raw.slice(0,Math.min(MAX_DOCUMENT_CHARS,remaining));
  if(raw.length>content.length)truncated=true;
  if(!content.length&&raw.length){truncated=true;continue;}
  if(total+content.length>MAX_INDEX_CHARS){truncated=true;break;}
  total+=content.length;
  const id=await derivedId(source.id,parentRevision,syncToken,String(document.id));
  indexed.push({id,data:{
   sourceIds:[source.id],sourceId:source.id,parentRevision,syncToken,
   documentId:String(document.id).slice(0,512),title:cleanTitle(document.title),url:cleanUrl(document.url),content,
   capturedAt:syncedAt,providerUpdatedAt:document.updatedAt??null,provider:source.provider,contentTruncated:raw.length>content.length,
   partial:document.metadata?.partial===true||document.metadata?.truncated===true,
   ownerAuthored:source.provider==='gmail'&&Array.isArray(document.metadata?.labels)&&document.metadata.labels.includes('SENT')&&document.metadata.bodyCoverage==='plaintext',
   learningBody:source.provider==='gmail'?String(document.metadata?.learningBody??'').slice(0,MAX_DOCUMENT_CHARS):content,
   bodyCoverage:source.provider==='gmail'?document.metadata?.bodyCoverage:null,
  }});
  if(total>=MAX_INDEX_CHARS){truncated=true;break;}
 }
 const parent:RecordItem={...parentData,id:source.id,createdAt:source.createdAt,updatedAt:syncedAt,revision:parentRevision,partial:!!parentData.partial||truncated,docSyncToken:syncToken,indexedCount:indexed.length,indexedChars:total,indexTruncated:truncated};
 const clean:Data={...parent};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
 const connectionGuard=input.connectionGeneration===undefined?null:sourceConnectionSqlGuard(owner,String(source.provider||''),input.connectionGeneration);
 const parentStatement=db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.forgetRequested'),0)<>1${connectionGuard?.sql??''}`).bind(JSON.stringify(clean),syncedAt,owner,source.id,previousRevision,...(connectionGuard?.bindings??[]));
 const children=indexed.map(item=>db().prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'source-document',?,?,? WHERE EXISTS (SELECT 1 FROM records parent WHERE parent.owner=? AND parent.kind='source' AND parent.id=? AND COALESCE(json_extract(parent.data,'$.revision'),0)=? AND json_extract(parent.data,'$.docSyncToken')=? AND COALESCE(json_extract(parent.data,'$.status'),'')='ready' AND COALESCE(json_extract(parent.data,'$.accessStatus'),'available') NOT IN ('revoked','denied','disconnected','forgotten'))").bind(item.id,owner,JSON.stringify(item.data),syncedAt,syncedAt,owner,source.id,parentRevision,syncToken));
 // A rejected batch may already have committed; only an explicit zero-change
 // result proves this parent did not acquire the capture.
 input.onBatchPhase?.('uncertain');
 const result=await db().batch([parentStatement,...children]);
 const changes=result[0]?.meta?.changes;
 if(changes===0)input.onBatchPhase?.('not-committed');
 else if(changes)input.onBatchPhase?.('committed');
 if(!changes)throw new HttpError(409,'Source changed or connection settings changed during refresh.');
 // If a newer refresh won before this cleanup, leave stale children in place:
 // they are unreachable because loadSourceDocuments requires the current marker.
 await db().prepare("DELETE FROM records WHERE owner=? AND kind='source-document' AND json_extract(data,'$.sourceId')=? AND (COALESCE(json_extract(data,'$.parentRevision'),-1)<>? OR COALESCE(json_extract(data,'$.syncToken'),'')<>?) AND EXISTS (SELECT 1 FROM records parent WHERE parent.owner=? AND parent.kind='source' AND parent.id=? AND COALESCE(json_extract(parent.data,'$.revision'),0)=? AND json_extract(parent.data,'$.docSyncToken')=?)").bind(owner,source.id,parentRevision,syncToken,owner,source.id,parentRevision,syncToken).run();
 return {parent,indexedCount:indexed.length,indexTruncated:truncated};
}

type DocumentRow={id:string;data:string;updated_at:number;parent_data:string};
const DOCUMENT_JOIN="FROM records document JOIN records parent ON parent.owner=document.owner AND parent.kind='source' AND parent.id=json_extract(document.data,'$.sourceId') WHERE document.owner=? AND document.kind='source-document'";
const PARENT_GUARDS="AND COALESCE(json_extract(parent.data,'$.status'),'') IN ('ready','stale') AND COALESCE(json_extract(parent.data,'$.accessStatus'),'available') NOT IN ('revoked','denied','disconnected','forgotten') AND (json_type(parent.data,'$.expiresAt') IS NULL OR json_type(parent.data,'$.expiresAt')='null' OR (json_type(parent.data,'$.expiresAt') IN ('integer','real') AND CAST(json_extract(parent.data,'$.expiresAt') AS REAL)>?) OR (json_type(parent.data,'$.expiresAt')='text' AND ((length(json_extract(parent.data,'$.expiresAt'))>=20 AND json_extract(parent.data,'$.expiresAt')>?) OR (length(json_extract(parent.data,'$.expiresAt'))<20 AND CAST(json_extract(parent.data,'$.expiresAt') AS REAL)>?))))";
const DOCUMENT_GUARDS=`${PARENT_GUARDS} AND COALESCE(json_extract(parent.data,'$.revision'),-1)=COALESCE(json_extract(document.data,'$.parentRevision'),-2) AND COALESCE(json_extract(parent.data,'$.docSyncToken'),'')=COALESCE(json_extract(document.data,'$.syncToken'),'')`;
function expiryBindings():[number,string,number]{const now=Date.now();return [now,new Date(now).toISOString(),now];}
function isExpired(parentData:string){
 const expiresAt=(JSON.parse(parentData) as Data).expiresAt;
 const expiry=typeof expiresAt==='number'?expiresAt:typeof expiresAt==='string'?(Date.parse(expiresAt)||Number(expiresAt)):Infinity;
 return Number.isFinite(expiry)&&expiry<=Date.now();
}
function loadedDocument(row:DocumentRow):LoadedSourceDocument{
 const item=JSON.parse(row.data) as Data;const content=cleanContent(item.content);
 const clipped=String(item.content??'').length>content.length;
 const hasPartial=typeof item.partial==='boolean'||typeof item.contentTruncated==='boolean'||clipped;
 return {id:row.id,documentId:typeof item.documentId==='string'?item.documentId:undefined,title:cleanTitle(item.title),url:cleanUrl(item.url),content,sourceId:String(item.sourceId),parentRevision:Number(item.parentRevision),updatedAt:row.updated_at,capturedAt:typeof item.capturedAt==='string'||typeof item.capturedAt==='number'?item.capturedAt:undefined,partial:hasPartial?item.partial===true||item.contentTruncated===true||clipped:undefined,provider:typeof item.provider==='string'?item.provider:undefined};
}

/**
 * Loads only documents whose parent source is still owned, selected, eligible,
 * and on the exact revision/nonce that produced the child record.
 */
export async function loadSourceDocuments(owner:string,sources:RecordItem[],query:string):Promise<LoadedSourceDocument[]>{
 assertOperation('sources.read',{kind:'read',provider:'sources'});
 const eligible=sources.filter(source=>['ready','stale'].includes(String(source.status))&&!['revoked','denied','disconnected','forgotten'].includes(String(source.accessStatus??''))).slice(0,200);
 if(!eligible.length)return [];
 const ids=eligible.map(source=>source.id);const terms=knowledgeQueryTerms(query).filter(term=>term.length<=80).slice(0,8);
 const matches=terms.length?` AND (${terms.map(()=>"(instr(lower(json_extract(document.data,'$.title')),?)>0 OR instr(lower(json_extract(document.data,'$.content')),?)>0)").join(' OR ')})`:'';
 const reads:Promise<{results?:DocumentRow[]}>[]=[];
 // D1's binding ceiling is intentionally kept below 100 even with query terms.
 for(let start=0;start<ids.length;start+=70){
  const group=ids.slice(start,start+70);const placeholders=group.map(()=>'?').join(',');
  const sql=`SELECT document.id,document.data,document.updated_at,json_object('expiresAt',json_extract(parent.data,'$.expiresAt')) AS parent_data ${DOCUMENT_JOIN} AND parent.id IN (${placeholders}) ${DOCUMENT_GUARDS}${matches} ORDER BY document.updated_at DESC LIMIT ?`;
  const values:(string|number)[]=[owner,...group,...expiryBindings()];for(const term of terms)values.push(term,term);values.push(MATCH_LIMIT);
  reads.push(db().prepare(sql).bind(...values).all<DocumentRow>());
 }
 const rows=(await Promise.all(reads)).flatMap(result=>result.results??[]);
 rows.sort((a,b)=>b.updated_at-a.updated_at);
 let size=0;const output:LoadedSourceDocument[]=[];
 for(const row of rows.slice(0,MATCH_LIMIT)){
  if(isExpired(row.parent_data))continue;
  const item=loadedDocument(row);
  if(size+item.content.length>MATCH_BYTES)break;size+=item.content.length;
  output.push(item);
 }
 return output;
}

/** Load a small current-revision sample from every eligible source for wiki compilation. */
export async function loadWikiSourceDocuments(owner:string,sources:RecordItem[]):Promise<LoadedSourceDocument[]>{
 const eligible=sources.filter(source=>isSourceEligible(source));
 if(!eligible.length)return [];
 const ids=[...new Set(eligible.map(source=>source.id))];
 const reads:Promise<{results?:DocumentRow[]}>[]=[];
 const countReads:Promise<{results?:{source_id:string;count:number}[]}>[]=[];
 // Keep binding counts comfortably below D1's limit. The window gives each
 // parent a bounded share before the caller applies its character budget.
 for(let start=0;start<ids.length;start+=70){
  const group=ids.slice(start,start+70),placeholders=group.map(()=>'?').join(',');
  const sql=`WITH ranked AS (
    SELECT document.id,CASE WHEN length(json_extract(document.data,'$.content'))>4000
      THEN json_set(document.data,'$.content',substr(json_extract(document.data,'$.content'),1,4000),'$.contentTruncated',json('true'))
      ELSE document.data END AS data,document.updated_at,
      json_object('expiresAt',json_extract(parent.data,'$.expiresAt')) AS parent_data,
      ROW_NUMBER() OVER (PARTITION BY parent.id ORDER BY document.updated_at DESC,document.id) AS position
    ${DOCUMENT_JOIN} AND parent.id IN (${placeholders}) ${DOCUMENT_GUARDS}
  ) SELECT id,data,updated_at,parent_data FROM ranked WHERE position<=? ORDER BY id`;
  const countSql=`SELECT parent.id AS source_id,COUNT(*) AS count ${DOCUMENT_JOIN} AND parent.id IN (${placeholders}) ${DOCUMENT_GUARDS} GROUP BY parent.id`;
  reads.push(db().prepare(sql).bind(owner,...group,...expiryBindings(),WIKI_DOCUMENTS_PER_SOURCE).all<DocumentRow>());
  countReads.push(db().prepare(countSql).bind(owner,...group,...expiryBindings()).all<{source_id:string;count:number}>());
 }
 const [rowGroups,countGroups]=await Promise.all([Promise.all(reads),Promise.all(countReads)]);
 const rows=rowGroups.flatMap(result=>result.results??[]);
 const counts=new Map(countGroups.flatMap(result=>result.results??[]).map(item=>[item.source_id,Number(item.count)]));
 const expected=new Map(eligible.map(source=>[source.id,Number(source.indexedCount)||0]));
 for(const [sourceId,count] of expected){
  // A changed, expired or incomplete index is never replaced with a stale
  // parent preview. The caller can retry after the source is refreshed.
  if((counts.get(sourceId)??0)!==count)throw new HttpError(409,'A saved source index changed or expired during wiki compilation. Refresh sources and compile again.');
 }
 rows.sort((a,b)=>a.id.localeCompare(b.id));
 return rows.filter(row=>!isExpired(row.parent_data)).map(loadedDocument);
}

/** Resolve identity across guarded metadata before loading any named artifact bodies. */
export async function loadNamedSourceDocuments(owner:string,sources:RecordItem[],request:{provider:DirectSourceProvider;artifactName:string}):Promise<{status:'resolved'|'missing'|'ambiguous'|'bounded';documents:LoadedSourceDocument[]}>{
 // The named read runs only under its registered typed operation for exactly this provider.
 assertOperation(`${request.provider}.read`,{kind:'read',provider:request.provider});
 const empty=(status:'missing'|'ambiguous'|'bounded')=>({status,documents:[]});
 const title=directSourceTitleKey(request.artifactName);
 if(!title)return empty('missing');
 const eligible=sources.filter(source=>source.provider===request.provider&&isSourceEligible(source));
 if(eligible.length>200||eligible.some(source=>source.indexTruncated!==false))return empty('bounded');
 const ids=[...new Set(eligible.map(source=>source.id))];
 if(!ids.length)return empty('missing');
 const hasIncompleteParent=async()=>{
  const checks:Promise<{results?:{id:string}[]}>[]=[];
  for(let start=0;start<ids.length;start+=70){
   const group=ids.slice(start,start+70);const placeholders=group.map(()=>'?').join(',');
   const sql=`SELECT parent.id FROM records parent WHERE parent.owner=? AND parent.kind='source' AND parent.id IN (${placeholders}) ${PARENT_GUARDS} AND json_extract(parent.data,'$.provider')=? AND COALESCE(json_type(parent.data,'$.indexTruncated'),'')<>'false' LIMIT 1`;
   checks.push(db().prepare(sql).bind(owner,...group,...expiryBindings(),request.provider).all<{id:string}>());
  }
  return (await Promise.all(checks)).some(result=>(result.results??[]).length>0);
 };
 if(await hasIncompleteParent())return empty('bounded');
 type Metadata={id:string;title:unknown;url:unknown;source_id:string;updated_at:number;parent_data:string};
 const metadataReads:Promise<{results?:Metadata[]}>[]=[];
 for(let start=0;start<ids.length;start+=70){
  const group=ids.slice(start,start+70);const placeholders=group.map(()=>'?').join(',');
  const sql=`SELECT document.id,json_extract(document.data,'$.title') AS title,json_extract(document.data,'$.url') AS url,json_extract(document.data,'$.sourceId') AS source_id,document.updated_at,json_object('expiresAt',json_extract(parent.data,'$.expiresAt')) AS parent_data ${DOCUMENT_JOIN} AND parent.id IN (${placeholders}) ${DOCUMENT_GUARDS} AND json_extract(parent.data,'$.provider')=? ORDER BY document.updated_at DESC LIMIT ?`;
  metadataReads.push(db().prepare(sql).bind(owner,...group,...expiryBindings(),request.provider,5001).all<Metadata>());
 }
 const metadata=(await Promise.all(metadataReads)).flatMap(result=>result.results??[]);
 // Never assert uniqueness from a partial enumeration.
 if(metadata.length>5000||await hasIncompleteParent())return empty('bounded');
 const pageId=request.provider==='notion'?notionPageIdFromUrl(request.artifactName):null;
 const matching=metadata.filter(row=>!isExpired(row.parent_data)&&(pageId?notionPageIdFromUrl(row.url)===pageId:typeof row.title==='string'&&directSourceTitleKey(row.title)===title));
 if(!matching.length||matching.some(row=>!isCanonicalDirectSourceUrl(row.url)))return empty('missing');
 if(new Set(matching.map(row=>row.url)).size!==1)return empty('ambiguous');
 // Once identity is unique, retain all chunks for that same canonical URL,
 // including chunks whose own title is a section or appendix name.
 const selected=metadata.filter(row=>!isExpired(row.parent_data)&&row.url===matching[0].url);
 if(matching.some(row=>!selected.includes(row)))return empty('missing');
 if(selected.length>MATCH_LIMIT)return empty('bounded');
 const reads:Promise<{results?:DocumentRow[]}>[]=[];
 for(let start=0;start<selected.length;start+=70){
  const group=selected.slice(start,start+70).map(row=>row.id);const placeholders=group.map(()=>'?').join(',');
  const sql=`SELECT document.id,document.data,document.updated_at,json_object('expiresAt',json_extract(parent.data,'$.expiresAt')) AS parent_data ${DOCUMENT_JOIN} AND parent.id IN (SELECT value FROM json_each(?)) AND document.id IN (${placeholders}) ${DOCUMENT_GUARDS} AND json_extract(parent.data,'$.provider')=? LIMIT ?`;
  reads.push(db().prepare(sql).bind(owner,JSON.stringify(ids),...group,...expiryBindings(),request.provider,group.length).all<DocumentRow>());
 }
 const rows=(await Promise.all(reads)).flatMap(result=>result.results??[]);
 if(await hasIncompleteParent())return empty('bounded');
 if(rows.length!==selected.length||rows.some(row=>isExpired(row.parent_data)))return empty('missing');
 const byId=new Map(rows.map(row=>[row.id,loadedDocument(row)]));
 const documents:LoadedSourceDocument[]=[];let size=0;
 for(const metadataRow of selected){
  const item=byId.get(metadataRow.id);
  if(!item||item.sourceId!==metadataRow.source_id||item.url!==metadataRow.url||item.title!==cleanTitle(metadataRow.title))return empty('missing');
  size+=item.content.length;
  if(size>MATCH_BYTES)return empty('bounded');
  documents.push(item);
 }
 return {status:'resolved',documents};
}
