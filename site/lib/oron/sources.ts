import {NotionClient,GoogleClient,ProviderApiError,type SourceDocument} from './providers';
import {googleToken} from './google';
import {GitHubClient,validateRepo} from './github';
import {get,list,put,remove,settings,saveSettings,seal,unseal,capture,deleteCaptures,db,runtime,keyGet,keySet,type Data} from './store';
import {HttpError} from './auth';
import {selectSyncBatch} from './sync-queue';
import {memoryIndexSweepStatement,memoryIndexTablePresent} from './memory-index';
import {evidenceCardSweepStatement} from './temporal-planner';
import {normalizeSourceSelection,normalizeNotionReference,sourceFailureKind,type SourceSelection} from './source-selection';
import {provenanceIds} from './knowledge';
import {conversationStore} from './conversations';
import {indexSourceDocuments} from './source-documents';
export {normalizeSourceSelection} from './source-selection';
async function referenceTombstoneKey(owner:string,reference:string){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(reference));return 'forgotten-source-reference:'+owner+':'+Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');}

export async function createSource(owner:string,data:Data):Promise<Data & {id:string}>{
 let selection:SourceSelection,pageId:string|undefined,repo:string|undefined;
 try{selection=normalizeSourceSelection(data.provider,data.selection??{});if(data.provider==='notion')pageId=normalizeNotionReference(data.repo??data.pageId);if(data.provider==='github')repo=validateRepo(String(data.repo||'')).fullName;}catch(error){throw new HttpError(400,error instanceof Error?error.message:'Invalid source selection.');}
 if(['github','notion'].includes(data.provider)&&data.token){const token=String(data.token).trim();if(token.length>4096||/[\r\n\0]/.test(token))throw new HttpError(400,'Invalid integration token.');const cfg=await settings(owner);cfg[data.provider+'Token']=await seal(token,owner);await saveSettings(owner,cfg);}
 if(data.provider==='note'||data.provider==='manual'){
  if(typeof data.title!=='string'||!data.title.trim()||typeof data.content!=='string'||!data.content.trim())throw new HttpError(400,'Add a title and some source text.');
  if(data.content.length>60000)throw new HttpError(400,'Use a source under 60,000 characters.');
  const reference=data.reference===undefined?null:String(data.reference);if(reference&&(reference.length>1024||/[\r\n\0]/.test(reference)))throw new HttpError(400,'Invalid source reference.');
  const tombstoneKey=reference?await referenceTombstoneKey(owner,reference):'unused-source-reference:'+crypto.randomUUID();
  const forgotten=reference?await keyGet(tombstoneKey):null;
  if(forgotten&&data.restore!==true)return {id:forgotten,ignored:true,status:'forgotten'};
  if(forgotten&&data.restore===true)await db().prepare('DELETE FROM keys WHERE key=?').bind(tombstoneKey).run();
  const prior=reference?(await db().prepare("SELECT id FROM records WHERE owner=? AND kind='source' AND json_extract(data,'$.reference')=?").bind(owner,reference).first<{id:string}>()):null;
  const existing=prior?await get(owner,'source',prior.id):null;
  if(existing?.content===data.content&&existing.title===data.title&&existing.status==='ready')return existing;
  const syncedAt=Date.now();const id=existing?.id??crypto.randomUUID();const revision=Number(existing?.revision||0)+1;
  const clean:Data={...existing,provider:'note',origin:data.provider==='manual'?'vault':existing?.origin??'note',reference,title:data.title.slice(0,160),content:data.content,status:'ready',accessStatus:'available',revision,url:'',syncMode:'manual',syncedAt};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
  const written=await db().prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'source',?,?,? WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind AND COALESCE(json_extract(records.data,'$.revision'),0)=? AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)").bind(id,owner,JSON.stringify(clean),syncedAt,syncedAt,tombstoneKey,Number(existing?.revision||0),tombstoneKey).run();
  if(!written.meta.changes){const forgotten=await keyGet(tombstoneKey);if(forgotten)return {id:forgotten,ignored:true,status:'forgotten'};throw new HttpError(409,'Source changed during import. Retry with current permissions.');}
  const captureKey=await capture(owner,id,data.content);
  if(captureKey){const saved=await db().prepare("UPDATE records SET data=json_set(data,'$.captureKey',?) WHERE owner=? AND kind='source' AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.status')='ready'").bind(captureKey,owner,id,revision).run();if(!saved.meta.changes)await runtime().BUCKET?.delete(captureKey);}
  const result=await get(owner,'source',id);if(!result)throw new HttpError(409,'Source was forgotten during import.');return result;
 }
 if(!['github','notion','gmail','drive','calendar'].includes(data.provider))throw new HttpError(400,'Choose a supported source.');
 const title=data.title?String(data.title).slice(0,160):({github:repo,notion:'Notion page',gmail:'Selected Gmail messages',drive:'Selected Drive files',calendar:'Calendar events'} as Data)[data.provider];
 const url=({github:`https://github.com/${repo}`,notion:'',gmail:'https://mail.google.com/',drive:'https://drive.google.com/',calendar:'https://calendar.google.com/'} as Data)[data.provider];
 const source=await put(owner,'source',{provider:data.provider,pageId,repo,selection,title,url,content:'',status:'syncing',revision:0});return syncSource(owner,source.id);
}

/** Shared token adapter for saved OAuth and visitor-bound Sites connectors. */
export async function readSelectedSource(provider:string,selection:SourceSelection,token:string,reference?:string):Promise<{documents:SourceDocument[];coverage:string}> {
 if(provider==='notion'){const document=await new NotionClient(token,{maxContentChars:60000}).readPage(String(reference));return {documents:[document],coverage:document.metadata.databaseId?`Database row properties from data sources queried within the request budget; row page bodies, comments and attachments are excluded.${document.metadata.partial?' Results are partial.':''}`:'Recursive page text; up to 10 child requests and 8 nesting levels. Attachments and embedded media are excluded.'};}
 if(provider==='gmail')return {documents:await new GoogleClient(token).listGmail(selection.query??'',selection.limit,selection),coverage:`Up to ${selection.limit} matching messages, paginated; plaintext MIME bodies and snippets, no attachments.`};
 if(provider==='drive'){
  const client=new GoogleClient(token);const files=await client.listDrive(selection.limit,selection);const documents:SourceDocument[]=[];
  let skipped=0;
  // Read a small wave at a time so a large selection doesn't spend one provider
  // round-trip per file in sequence. Promise.allSettled preserves the listing
  // order and lets the whole active wave finish before a fatal error is raised.
  for(let offset=0;offset<files.length;offset+=DRIVE_READ_CONCURRENCY){
   const batch=files.slice(offset,offset+DRIVE_READ_CONCURRENCY);
   const results=await Promise.allSettled(batch.map(async file=>{
    try{
     const doc=await client.readDrive(String(file.metadata.fileId));doc.metadata.partial=!!file.metadata.partial||!!doc.metadata.truncated;return doc;
    }catch(error){
     // A listing can become stale between list and read. Only the known per-file
     // representation limits are safe to omit; authorization loss still revokes
     // the complete Google connection through syncSource's normal lifecycle path.
     if(isSkippableDriveDocumentError(error)){skipped++;return null;}
     throw error;
    }
   }));
   const fatal=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected').sort((left,right)=>driveFatalPriority(right.reason)-driveFatalPriority(left.reason))[0];
   if(fatal)throw fatal.reason;
   for(const result of results)if(result.status==='fulfilled'&&result.value)documents.push(result.value);
  }
  if(!documents.length)throw new ProviderApiError('Google','No readable Drive files could be imported from the selected scope.',415);
  if(skipped)for(const document of documents)document.metadata.partial=true;
  const skippedCoverage=skipped?` ${skipped} listed file${skipped===1?' was':'s were'} skipped because it could not be exported as bounded plaintext.`:'';
  return {documents,coverage:`Up to ${selection.limit} text files in the selected folder (direct children) and types; Google Docs exports and text files. Binary files excluded.${skippedCoverage}`};
 }
 if(provider==='calendar')return {documents:await new GoogleClient(token).listCalendarEvents(selection),coverage:`Up to ${selection.limit} events in the selected time range; expanded recurring events, cancelled events excluded.`};
 if(provider==='github'){
  const client=new GitHubClient({token});const repo=String(reference);const documents:SourceDocument[]=[await client.readRepository(repo)];
  if(selection.includeIssues)documents.push(...await client.listIssues(repo,selection.limit));
  if(selection.includePulls)documents.push(...await client.listPulls(repo,selection.limit));
  if(selection.includeReleases)documents.push(...await client.listReleases(repo,selection.limit));
  for(const path of selection.paths??[])documents.push(await client.readFile(repo,path,String(documents[0].metadata.commit)));
  if(selection.codeQuery)documents.push(...await client.searchInRepository(repo,selection.codeQuery,selection.limit));
  return {documents,coverage:`Repository description and README.md when present at a pinned commit; selected issues, pull requests, releases and files (up to ${selection.limit} each). Code search returns default-branch fragments; comments, diffs and full repository enumeration excluded.`};
 }
 throw new HttpError(400,'Unsupported source provider.');
}

export async function saveSourceDocuments(owner:string,source:Data,documents:SourceDocument[],coverage:string){
 const combined=documents.map(d=>`## ${d.title}\n${d.url}\nUpdated: ${d.updatedAt||'unknown'}\n${d.content}`).join('\n\n');
 const content=combined.slice(0,60000);const partial=combined.length>60000||documents.some(d=>d.metadata.partial||d.metadata.truncated);const syncedAt=Date.now();
 // A deleted source must not be recreated by a refresh that was already running.
 const current=await get(owner,'source',source.id);if(!current)throw new HttpError(404,'Source was deleted during refresh.');
 if(Number(current.revision||0)!==Number(source.revision||0))throw new HttpError(409,'Source changed during refresh. Retry with current permissions.');
 const captureKey=await capture(owner,source.id,content);const revision=Number(current.revision||0)+1;
 const title=current.provider==='notion'&&current.title==='Notion page'&&documents[0]?.title?documents[0].title.slice(0,160):current.title;
 const updated={...current,title,content,status:'ready',accessStatus:'available',error:null,syncError:null,syncedAt,syncAttemptAt:syncedAt,captureKey,revision,partial,syncMode:'manual',coverage,documentCount:documents.length,links:documents.map(d=>({title:d.title,url:d.url})),documents:documents.map(d=>{const metadata={...d.metadata};delete metadata.learningBody;return {id:d.id,title:d.title,url:d.url,updatedAt:d.updatedAt,metadata};}),commit:documents[0]?.metadata.commit??null};
 try{
  const indexed=await indexSourceDocuments({owner,source:current,documents,parentData:updated,syncedAt});
  const enqueue=import('./auto-memory').then(async({enqueueMemorySource,refreshAutoMemory})=>{await enqueueMemorySource(owner,current.id);await refreshAutoMemory(owner,{limit:1,budgetMs:15000});}).catch(()=>undefined);try{const workers=await import('cloudflare:workers');workers.waitUntil(enqueue);}catch{void enqueue;}
  // Only changed content is an event: an unchanged scheduled sync must not churn digests or cancel in-flight analysts.
  if(String(current.content??'')!==content){try{const {emitEvent}=await import('./events');await emitEvent(owner,{type:'source.revision.changed',key:`${source.id}:${revision}`,note:'content changed'});}catch{/* telemetry never blocks a refresh */}}
  return {...indexed.parent,updatedAt:syncedAt};
 }catch(error){
  if(captureKey)await runtime().BUCKET?.delete(captureKey);
  throw error;
 }
}

function isSkippableDriveDocumentError(error:unknown):boolean {
 return error instanceof ProviderApiError&&error.provider==='Google'&&(error.status===415||/response exceeded the configured size limit\.$/i.test(error.message));
}
const DRIVE_READ_CONCURRENCY=4;
function driveFatalPriority(error:unknown):number {
 if(error instanceof ProviderApiError&&error.status===401)return 3;
 const kind=sourceFailureKind(error);
 if(kind==='revoked')return 2;
 if(kind==='invalid')return 1;
 return 0;
}
export async function syncSource(owner:string,id:string){
 const source=await get(owner,'source',id);if(!source)throw new HttpError(404,'Source not found.');if(source.provider==='note')return source;
 // Native connector sources must refresh with the current visitor's connector context.
 if(source.connectionMode==='sites')throw new HttpError(409,'Refresh this source while signed in through its connected app.');
 try{
  const config=await settings(owner);const selection=normalizeSourceSelection(source.provider,source.selection??{});
  const token=['gmail','drive','calendar'].includes(source.provider)?await googleToken(owner):await unseal(config[source.provider+'Token'],owner);
  if(source.provider==='notion'&&!token)throw new HttpError(401,'Reconnect Notion and share this page with the integration.');
  const {documents,coverage}=await readSelectedSource(source.provider,selection,token,source.repo||source.pageId);
  return await saveSourceDocuments(owner,source,documents,coverage);
 }catch(error){
  if(error instanceof HttpError&&error.status===409&&/Source (changed|was deleted)/.test(error.message))throw error;
  const message=error instanceof Error?error.message:'Source sync failed.';const kind=sourceFailureKind(error);
  const current=await get(owner,'source',id);if(!current)throw new HttpError(404,'Source was deleted during refresh.');
  if(kind==='revoked'){if(['gmail','drive','calendar'].includes(source.provider)&&(error as {status?:number}).status===401)await invalidateProviderSources(owner,['gmail','drive','calendar'],message);else await invalidateSource(owner,id,message);}
  else {
   const attemptAt=Date.now();const tombstoneKey=typeof current.reference==='string'&&current.reference?await referenceTombstoneKey(owner,current.reference):'unused-source-reference:'+owner+':'+id;
   // A failed older refresh cannot recreate a deleted record or overwrite newer access/revision state.
   await db().prepare("UPDATE records SET data=json_set(data,'$.status',?,'$.error',?,'$.syncError',?,'$.syncAttemptAt',?),updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.accessStatus'),'available') NOT IN ('revoked','denied','disconnected','forgotten') AND COALESCE(json_extract(data,'$.status'),'')!='revoked' AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)").bind(kind==='transient'&&current.content?.trim()?'stale':'error',message,message,attemptAt,attemptAt,owner,id,Number(source.revision||0),tombstoneKey).run();
  }
  throw new HttpError(kind==='revoked'?409:502,message);
 }
}

/** Invalidate derived evidence first; denied sources become empty, ineligible records. */
export async function invalidateSource(owner:string,id:string,reason='Source access was revoked.') {
 const source=await get(owner,'source',id);if(!source)return;
 const clean:Data={...source,status:'revoked',accessStatus:'revoked',content:'',links:[],documents:[],captureKey:null,revision:Number(source.revision||0)+1,error:reason,syncError:reason,syncAttemptAt:Date.now()};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
 await db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=?").bind(JSON.stringify(clean),Date.now(),owner,id).run();
 await purgeSourceDependents(owner,[id]);await deleteCaptures(owner,id);
 try{const {emitEvent}=await import('./events');await emitEvent(owner,{type:'source.revision.changed',key:`${id}:${clean.revision}`,note:'revoked'});}catch{/* telemetry never blocks revocation */}
}
export async function forgetSource(owner:string,id:string){
 const source=await get(owner,'source',id);if(!source)throw new HttpError(404,'Source not found.');
 if(typeof source.reference==='string'&&source.reference)await keySet(await referenceTombstoneKey(owner,source.reference),source.id);
 await invalidateSource(owner,id,'Source forgotten.');await remove(owner,'source',id);
 return {ok:true};
}
export async function invalidateProviderSources(owner:string,providers:string[],reason='Connection was removed.'){
 const rows=(await db().prepare("SELECT id,data FROM records WHERE owner=? AND kind='source'").bind(owner).all<{id:string;data:string}>()).results??[];
 for(const row of rows)if(providers.includes(JSON.parse(row.data).provider))await invalidateSource(owner,row.id,reason);
}
async function purgeSourceDependents(owner:string,ids:string[]){
 const rows=(await db().prepare("SELECT id,kind,data FROM records WHERE owner=? AND kind NOT IN ('source','message','conversation') AND kind<>'evidence-card'").bind(owner).all<{id:string;kind:string;data:string}>()).results??[];
 const deleted=new Set<string>();let changed=true;
 while(changed){changed=false;for(const row of rows){
  if(deleted.has(row.id))continue;const data=JSON.parse(row.data);
  const refs=[...(Array.isArray(data.memoryIds)?data.memoryIds:[]),...(Array.isArray(data.wikiIds)?data.wikiIds:[]),...(Array.isArray(data.outcomeIds)?data.outcomeIds:[]),data.memoryId,data.pageId,data.proposalId,data.skillId,data.taskCaptureId,data.draftId].filter(Boolean);
  // Workflow runs keep their provenance nested in lineage; their dependent step output is purged too.
  const nested=Array.isArray(data.lineage?.sourceRevisions)?data.lineage.sourceRevisions.map((ref:Data)=>ref?.id).filter((id:unknown):id is string=>typeof id==='string'):[];
  if(provenanceIds(data).some(id=>ids.includes(id))||nested.some((id:string)=>ids.includes(id))||refs.some(id=>deleted.has(id))){deleted.add(row.id);changed=true;}
 }}
 const dependentWikiIds=rows.filter(row=>row.kind==='wiki-page'&&deleted.has(row.id)).map(row=>row.id);
 const dependentMemoryIds=rows.filter(row=>row.kind==='memory'&&deleted.has(row.id)).map(row=>row.id);
 const removals=rows.filter(row=>deleted.has(row.id));
 if(removals.length){const database=db();const statements=removals.map(row=>database.prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,row.kind,row.id));statements.push(evidenceCardSweepStatement(database,owner));if(await memoryIndexTablePresent(database))statements.push(memoryIndexSweepStatement(database,owner));await database.batch(statements);}
 const chats=conversationStore(db());await chats.forgetSources(owner,ids);
 if(dependentWikiIds.length)await chats.forgetWiki(owner,dependentWikiIds);
 if(dependentMemoryIds.length)await chats.forgetMemories(owner,dependentMemoryIds);
}
const BULK_SYNC_LIMIT=10;const BULK_SYNC_CONCURRENCY=3;
export async function syncAllSources(owner:string,afterId?:string){
 const all=await list(owner,'source',200);const {batch,total,remaining,nextCursor}=selectSyncBatch(all.filter(source=>source.connectionMode!=='sites'),afterId,BULK_SYNC_LIMIT);
 const results:{id:string;title:string;ok:boolean;error?:string}[]=new Array(batch.length);let workerIndex=0;
 const worker=async()=>{while(true){const index=workerIndex++;if(index>=batch.length)return;const source=batch[index];try{await syncSource(owner,source.id);results[index]={id:source.id,title:source.title,ok:true};}catch(error){results[index]={id:source.id,title:source.title,ok:false,error:error instanceof Error?error.message:'Sync failed.'};}}};
 await Promise.all(Array.from({length:Math.min(BULK_SYNC_CONCURRENCY,batch.length)},worker));const synced=results.filter(result=>result.ok).length;
 return {total,attempted:batch.length,synced,failed:results.length-synced,remaining,hasMore:remaining>0,nextCursor,notes:all.filter(source=>source.provider==='note').length,results};
}
