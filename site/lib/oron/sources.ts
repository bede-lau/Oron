import {NotionClient,GoogleClient,ProviderApiError,type SourceDocument} from './providers';
import {googleToken} from './google';
import {GitHubClient,validateRepo} from './github';
import {get,listSourceMetadata,put,settings,saveSettings,seal,unseal,capture,deleteCaptures,db,runtime,keyGet,keySet,type Data} from './store';
import {HttpError} from './auth';
import {isOverloadError} from './d1-errors';
import {selectSyncBatch} from './sync-queue';
import {normalizeSourceSelection,normalizeNotionReference,sourceFailureKind,type SourceSelection} from './source-selection';
import {provenanceIds} from './knowledge';
import {conversationStore} from './conversations';
import {indexSourceDocuments} from './source-documents';
import {isRevokedSourceCoolingDown,sourceConnectionGeneration,sourceConnectionSqlGuard} from './source-sync';
import {sha256Hex} from './workflow-contracts';
import {GMAIL_PROOF_CONTENT_CHARS,gmailDocumentDigest} from './source-revision-proof';
import {pendingWorkspaceForgetKind,pendingWorkspaceForgetPrefix} from './workspace-privacy';
export {normalizeSourceSelection} from './source-selection';
export async function referenceTombstoneKey(owner:string,reference:string){return 'forgotten-source-reference:'+owner+':'+await sha256Hex(reference);}
function hasForgetIntent(source:Data){return source.forgetRequested===true||source.forgetRequested===1;}

export async function createSource(owner:string,data:Data):Promise<Data & {id:string}>{
 let selection:SourceSelection,pageId:string|undefined,repo:string|undefined;
 try{selection=normalizeSourceSelection(data.provider,data.selection??{});if(data.provider==='notion')pageId=normalizeNotionReference(data.repo??data.pageId);if(data.provider==='github')repo=validateRepo(String(data.repo||'')).fullName;}catch(error){throw new HttpError(400,error instanceof Error?error.message:'Invalid source selection.');}
 if(['github','notion'].includes(data.provider)&&data.token){const token=String(data.token).trim();if(token.length>4096||/[\r\n\0]/.test(token))throw new HttpError(400,'Invalid integration token.');const cfg=await settings(owner);cfg[data.provider+'Token']=await seal(token,owner);cfg[data.provider+'ConnectionId']=crypto.randomUUID();await saveSettings(owner,cfg);}
 if(data.provider==='note'||data.provider==='manual'){
  if(typeof data.title!=='string'||!data.title.trim()||typeof data.content!=='string'||!data.content.trim())throw new HttpError(400,'Add a title and some source text.');
  if(data.content.length>60000)throw new HttpError(400,'Use a source under 60,000 characters.');
  const reference=data.reference===undefined?null:String(data.reference);if(reference&&(reference.length>1024||/[\r\n\0]/.test(reference)))throw new HttpError(400,'Invalid source reference.');
  const vaultPath=reference?.startsWith('vault:Desktop/2nd Brain/');
  const vaultWriteGuard=vaultPath?" AND NOT EXISTS (SELECT 1 FROM keys WHERE key=? OR (key=? AND value->>'$.expiresAt'>?))":'';
  const vaultBindings=vaultPath?['vault-snapshot-current:'+owner,'vault-snapshot-lease:'+owner,Date.now()]:[];
  if(vaultPath&&!await db().prepare('SELECT 1 WHERE 1=1'+vaultWriteGuard).bind(...vaultBindings).first())
   throw new HttpError(409,'Use the current vault bridge to sync this path.');
  const tombstoneKey=reference?await referenceTombstoneKey(owner,reference):'unused-source-reference:'+crypto.randomUUID();
  const forgotten=reference?await keyGet(tombstoneKey):null;
  if(forgotten&&data.restore!==true)return {id:forgotten,ignored:true,status:'forgotten'};
  if(forgotten&&data.restore===true){
   const restored=await db().prepare('DELETE FROM keys WHERE key=?'+vaultWriteGuard).bind(tombstoneKey,...vaultBindings).run();
   if(!restored.meta.changes&&vaultPath)throw new HttpError(409,'Use the current vault bridge to sync this path.');
  }
  const prior=reference?(await db().prepare("SELECT id FROM records WHERE owner=? AND kind='source' AND json_extract(data,'$.reference')=?").bind(owner,reference).first<{id:string}>()):null;
  const existing=prior?await get(owner,'source',prior.id):null;
  if(existing?.content===data.content&&existing.title===data.title&&existing.status==='ready')return existing;
  const syncedAt=Date.now();const id=existing?.id??crypto.randomUUID();const revision=Number(existing?.revision||0)+1;
  const clean:Data={...existing,provider:'note',origin:data.provider==='manual'?'vault':existing?.origin??'note',reference,title:data.title.slice(0,160),content:data.content,status:'ready',accessStatus:'available',revision,url:'',syncMode:'manual',syncedAt};delete clean.id;delete clean.createdAt;delete clean.updatedAt;
  const written=await db().prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'source',?,?,? WHERE NOT EXISTS (SELECT 1 FROM keys WHERE key=?)"+vaultWriteGuard+" ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind AND COALESCE(json_extract(records.data,'$.revision'),0)=? AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)").bind(id,owner,JSON.stringify(clean),syncedAt,syncedAt,tombstoneKey,...vaultBindings,Number(existing?.revision||0),tombstoneKey).run();
  if(!written.meta.changes){const forgotten=await keyGet(tombstoneKey);if(forgotten)return {id:forgotten,ignored:true,status:'forgotten'};throw new HttpError(409,'Source changed during import. Retry with current permissions.');}
  const captureKey=await capture(owner,id,data.content,revision);
  if(captureKey){const saved=await db().prepare("UPDATE records SET data=json_set(data,'$.captureKey',?) WHERE owner=? AND kind='source' AND id=? AND json_extract(data,'$.revision')=? AND json_extract(data,'$.status')='ready'").bind(captureKey,owner,id,revision).run();if(!saved.meta.changes)await runtime().BUCKET?.delete(captureKey);}
  const result=await get(owner,'source',id);if(!result)throw new HttpError(409,'Source was forgotten during import.');return result;
 }
 if(!['github','notion','gmail','drive','calendar'].includes(data.provider))throw new HttpError(400,'Choose a supported source.');
 const title=data.title?String(data.title).slice(0,160):({github:repo,notion:'Notion page',gmail:'Selected Gmail messages',drive:'Selected Drive files',calendar:'Calendar events'} as Data)[data.provider];
 const url=({github:`https://github.com/${repo}`,notion:'',gmail:'https://mail.google.com/',drive:'https://drive.google.com/',calendar:'https://calendar.google.com/'} as Data)[data.provider];
 const source=await put(owner,'source',{provider:data.provider,pageId,repo,selection,title,url,content:'',status:'syncing',revision:0});return syncSource(owner,source.id);
}

/** Shared token adapter for saved OAuth and visitor-bound Sites connectors. */
export async function readSelectedSource(provider:string,selection:SourceSelection,token:string,reference?:string,options:{signal?:AbortSignal}={}):Promise<{documents:SourceDocument[];coverage:string}> {
 if(provider==='notion'){const document=await new NotionClient(token,{maxContentChars:60000,signal:options.signal}).readPage(String(reference));return {documents:[document],coverage:document.metadata.databaseId?`Database row properties from data sources queried within the request budget; row page bodies, comments and attachments are excluded.${document.metadata.partial?' Results are partial.':''}`:'Recursive page text; up to 10 child requests and 8 nesting levels. Attachments and embedded media are excluded.'};}
 if(provider==='gmail')return {documents:await new GoogleClient(token,{signal:options.signal,maxContentChars:GMAIL_PROOF_CONTENT_CHARS}).listGmail(selection.query??'',selection.limit,selection),coverage:`Up to ${selection.limit} matching messages, paginated; plaintext MIME bodies and snippets, no attachments.`};
 if(provider==='drive'){
  const client=new GoogleClient(token,{signal:options.signal});const files=await client.listDrive(selection.limit,selection);const documents:SourceDocument[]=[];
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
 if(provider==='calendar')return {documents:await new GoogleClient(token,{signal:options.signal}).listCalendarEvents(selection),coverage:`Up to ${selection.limit} events in the selected time range; expanded recurring events, cancelled events excluded.`};
 if(provider==='github'){
  const client=new GitHubClient({token,signal:options.signal});const repo=String(reference);const documents:SourceDocument[]=[await client.readRepository(repo)];
  if(selection.includeIssues)documents.push(...await client.listIssues(repo,selection.limit));
  if(selection.includePulls)documents.push(...await client.listPulls(repo,selection.limit));
  if(selection.includeReleases)documents.push(...await client.listReleases(repo,selection.limit));
  for(const path of selection.paths??[])documents.push(await client.readFile(repo,path,String(documents[0].metadata.commit)));
  if(selection.codeQuery)documents.push(...await client.searchInRepository(repo,selection.codeQuery,selection.limit));
  return {documents,coverage:`Repository description and README.md when present at a pinned commit; selected issues, pull requests, releases and files (up to ${selection.limit} each). Code search returns default-branch fragments; comments, diffs and full repository enumeration excluded.`};
 }
 throw new HttpError(400,'Unsupported source provider.');
}

function documentSnapshots(documents: unknown) {
 if(!Array.isArray(documents))return documents;
 return documents.map(document=>{
  if(!document?.metadata||typeof document.metadata!=='object'||Array.isArray(document.metadata))return document;
  const metadata={...document.metadata};
  // This is the time of observation, not a revision of the source evidence.
  delete metadata.retrievedAt;
  // A derived evidence hash can be backfilled without changing the snapshot.
  delete metadata.workflowEvidenceDigest;
  return {...document,metadata};
 });
}

export async function saveSourceDocuments(owner:string,source:Data,documents:SourceDocument[],coverage:string,connectionGeneration?:string|null,options:{automatic?:boolean}={}):Promise<Data & {id:string}>{
 const combined=documents.map(d=>`## ${d.title}\n${d.url}\nUpdated: ${d.updatedAt||'unknown'}\n${d.content}`).join('\n\n');
 const clipped=combined.length>60000;
 const content=combined.slice(0,60000);const partial=clipped||documents.some(d=>d.metadata.partial||d.metadata.truncated);const syncedAt=Date.now();
 const refreshContentHash=await sha256Hex(JSON.stringify(documents.map(document=>document.content)));
 // A deleted source must not be recreated by a refresh that was already running.
 const current=await get(owner,'source',source.id);if(!current)throw new HttpError(404,'Source was deleted during refresh.');
 if(hasForgetIntent(current))throw new HttpError(409,'Source was forgotten during refresh.');
 if(Number(current.revision||0)!==Number(source.revision||0))throw new HttpError(409,'Source changed during refresh. Retry with current permissions.');
 const title=current.provider==='notion'&&current.title==='Notion page'&&documents[0]?.title?documents[0].title.slice(0,160):current.title;
 const gmailDocumentGrant=current.provider==='gmail'?await sha256Hex(JSON.stringify([owner,current.id,current.createdAt,current.selection,connectionGeneration])):undefined;
 const savedDocuments=await Promise.all(documents.map(async d=>{
  const metadata={...d.metadata};
  delete metadata.learningBody;
  if(gmailDocumentGrant)metadata.workflowEvidenceDigest=await gmailDocumentDigest(d);
  return {id:d.id,title:d.title,url:d.url,updatedAt:d.updatedAt,metadata};
 }));
 const gmailProofFields=gmailDocumentGrant?{gmailDocumentGrant,gmailDocumentConnectionId:connectionGeneration??null,documents:savedDocuments}:{};
 const same=(a:unknown,b:unknown):boolean=>{if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((item,index)=>same(item,b[index]));if(a&&b&&typeof a==='object'&&typeof b==='object'){const left=a as Data,right=b as Data,keys=Object.keys(left).sort(),other=Object.keys(right).sort();return keys.length===other.length&&keys.every((key,index)=>key===other[index]&&same(left[key],right[key]));}return a===b;};
 const ready=current.status==='ready'&&current.accessStatus==='available';
 const sameBody=current.content===content&&(current.refreshContentHash
  ? current.refreshContentHash===refreshContentHash : !clipped);
 const sameSnapshot=ready&&Number(current.revision)>0&&!!current.docSyncToken&&current.indexTruncated!==true
  &&sameBody&&current.title===title&&current.partial===partial&&current.coverage===coverage
  &&current.documentCount===documents.length&&current.commit===(documents[0]?.metadata.commit??null)
  &&same(documentSnapshots(current.documents),documentSnapshots(savedDocuments));
 if(sameSnapshot){
  const refreshed:Data={...current,...gmailProofFields,refreshContentHash,syncedAt,syncAttemptAt:syncedAt,error:null,syncError:null};delete refreshed.revokedConnectionId;delete refreshed.id;delete refreshed.createdAt;delete refreshed.updatedAt;
  const connectionGuard=connectionGeneration===undefined?null:sourceConnectionSqlGuard(owner,String(current.provider||''),connectionGeneration);
  const saved=await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.status'),'')='ready' AND COALESCE(json_extract(data,'$.accessStatus'),'available')='available' AND COALESCE(json_extract(data,'$.forgetRequested'),0)<>1${connectionGuard?.sql??''}`).bind(JSON.stringify(refreshed),syncedAt,owner,source.id,Number(current.revision),...(connectionGuard?.bindings??[])).run();
  if(!saved.meta.changes)throw new HttpError(409,'Source changed during refresh. Retry with current permissions.');
  return {...refreshed,id:current.id,createdAt:current.createdAt,updatedAt:syncedAt};
 }
 const revision=Number(current.revision||0)+1;const captureKey=await capture(owner,source.id,content,revision);
 const updated:Data={...current,...gmailProofFields,title,content,refreshContentHash,status:'ready',accessStatus:'available',error:null,syncError:null,syncedAt,syncAttemptAt:syncedAt,captureKey,revision,partial,syncMode:'manual',coverage,documentCount:documents.length,links:documents.map(d=>({title:d.title,url:d.url})),documents:savedDocuments,commit:documents[0]?.metadata.commit??null};delete updated.revokedConnectionId;
 let captureMayBeReferenced=false;
 try{
  // An upload can finish after a concurrent Forget or revocation scanned the
  // bucket. Fence it before dispatch, while deleting this unique key is safe.
  if(captureKey){const latest=await get(owner,'source',source.id);if(!latest||hasForgetIntent(latest)||Number(latest.revision||0)!==Number(current.revision||0)||latest.status!==current.status||latest.accessStatus!==current.accessStatus)throw new HttpError(409,'Source changed during refresh. Retry with current permissions.');}
  const indexed=await indexSourceDocuments({owner,source:current,documents,parentData:updated,syncedAt,connectionGeneration,onBatchPhase:phase=>{captureMayBeReferenced=phase!=='not-committed';}});
  if(options.automatic){
   // Persist identifier-only learning jobs before returning. The scheduled learning
   // segment handles extraction; do not spawn one model run per refreshed source.
   // Backfill can recover ordinary enqueue failures without failing a committed sync.
   try{await (await import('./auto-memory')).enqueueMemorySource(owner,current.id);}catch(error){if(isOverloadError(error))throw error;/* scheduled backfill retries eligible anchors */}
  }else{
   const enqueue=import('./auto-memory').then(async({enqueueMemorySource,refreshAutoMemory})=>{await enqueueMemorySource(owner,current.id);await refreshAutoMemory(owner,{limit:1,budgetMs:15000});}).catch(()=>undefined);try{const workers=await import('cloudflare:workers');workers.waitUntil(enqueue);}catch{void enqueue;}
  }
  // Only changed content is an event: an unchanged scheduled sync must not churn digests or cancel in-flight analysts.
  if(String(current.content??'')!==content){try{const {recordEvent}=await import('./events');await recordEvent(owner,{type:'source.revision.changed',key:`${source.id}:${revision}`,note:'content changed'});}catch(error){if(isOverloadError(error))throw error;/* ordinary telemetry failure never blocks a refresh */}}
  return {...indexed.parent,updatedAt:syncedAt};
 }catch(error){
  if(captureKey&&!captureMayBeReferenced){try{await runtime().BUCKET?.delete(captureKey);}catch(cleanupError){if(!isOverloadError(error))throw cleanupError;}}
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
export async function syncSource(owner:string,id:string,options:{automatic?:boolean;signal?:AbortSignal}={}){
 let source=await get(owner,'source',id);if(!source||source.internalOnly)throw new HttpError(404,'Source not found.');
 if(hasForgetIntent(source)){await completeSourceForget(owner,source);throw new HttpError(404,'Source not found.');}
 if(source.status==='revoking'){const cleaned=await finishSourceRevocation(owner,source);if(!cleaned)throw new HttpError(409,'Source revocation cleanup is still in progress. Retry the sync.');source=await get(owner,'source',id);if(!source)throw new HttpError(404,'Source not found.');if(options.automatic&&source.status==='revoked')return source;}
 if(source.provider==='note')return source;
 // Native connector sources must refresh with the current visitor's connector context.
 if(source.connectionMode==='sites')throw new HttpError(409,'Refresh this source while signed in through its connected app.');
 // Social watch refreshes must run through the watch so delivery and progress stay coordinated.
 if(['mastodon-account','bluesky-account'].includes(source.provider))throw new HttpError(409,'Refresh this source through its watch.');
 let connectionGeneration:string|null=null;
 try{
  if(['public-page','apple-price','gov-news','web-search-watch','publisher-feed'].includes(source.provider))return await (await import('./public-watch-store')).refreshPublicWatchSource(owner,source);
  const config=await settings(owner);connectionGeneration=sourceConnectionGeneration(config,String(source.provider||''));const selection=normalizeSourceSelection(source.provider,source.selection??{});
  const token=['gmail','drive','calendar'].includes(source.provider)?await googleToken(owner,options.signal):await unseal(config[source.provider+'Token'],owner);
  if(source.provider==='notion'&&!token)throw new HttpError(401,'Reconnect Notion and share this page with the integration.');
  const {documents,coverage}=await readSelectedSource(source.provider,selection,token,source.repo||source.pageId,{signal:options.signal});
  if(options.signal?.aborted)throw new HttpError(502,'Scheduled source refresh reached its read deadline.');
  return await saveSourceDocuments(owner,source,documents,coverage,connectionGeneration,options);
 }catch(error){
  if(isOverloadError(error))throw error;
  if(error instanceof HttpError&&error.status===409)throw error;
  const message=error instanceof Error?error.message:'Source sync failed.';const kind=sourceFailureKind(error);
  const current=await get(owner,'source',id);if(!current)throw new HttpError(404,'Source was deleted during refresh.');
  if(kind==='revoked'){
   let invalidated:boolean|number;
   if(['gmail','drive','calendar'].includes(source.provider)&&(error as {status?:number}).status===401){const generations={gmail:connectionGeneration,drive:connectionGeneration,calendar:connectionGeneration};await invalidateProviderSources(owner,['gmail','drive','calendar'],message,generations,{id,revision:Number(source.revision||0)});const after=await get(owner,'source',id);invalidated=!!after&&after.status==='revoked'&&Number(after.revision)===Number(source.revision||0)+1;}
   else invalidated=!!(await invalidateSource(owner,id,message,connectionGeneration,Number(source.revision||0)));
   if(!invalidated)throw new HttpError(409,'Connection settings or source changed during refresh. Retry with current permissions.');
  }
  else {
   const attemptAt=Date.now();const tombstoneKey=typeof current.reference==='string'&&current.reference?await referenceTombstoneKey(owner,current.reference):'unused-source-reference:'+owner+':'+id;
   // A failed older refresh cannot recreate a deleted record or overwrite newer access/revision state.
   const connectionGuard=sourceConnectionSqlGuard(owner,String(source.provider||''),connectionGeneration);
   const updated=await db().prepare(`UPDATE records SET data=json_set(data,'$.status',?,'$.error',?,'$.syncError',?,'$.syncAttemptAt',?),updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.accessStatus'),'available') NOT IN ('revoked','denied','disconnected','forgotten') AND COALESCE(json_extract(data,'$.status'),'')!='revoked' AND COALESCE(json_extract(data,'$.forgetRequested'),0)<>1 AND NOT EXISTS (SELECT 1 FROM keys WHERE key=?)${connectionGuard?.sql??''}`).bind(kind==='transient'&&current.content?.trim()?'stale':'error',message,message,attemptAt,attemptAt,owner,id,Number(source.revision||0),tombstoneKey,...(connectionGuard?.bindings??[])).run();
   if(!updated.meta.changes)throw new HttpError(409,'Connection settings or source changed during refresh. Retry with current permissions.');
  }
  throw new HttpError(kind==='revoked'?409:502,message);
 }
}

/** Invalidate derived evidence first; denied sources become empty, ineligible records. */
export async function invalidateSource(owner:string,id:string,reason='Source access was revoked.',connectionGeneration?:string|null,expectedRevision?:number,guardGeneration=true) {
 const source=await get(owner,'source',id);if(!source)return;
 if(source.status==='revoking')return finishSourceRevocation(owner,source);
 if(source.status==='revoked')return true;
 const generation=connectionGeneration===undefined?sourceConnectionGeneration(await settings(owner),String(source.provider||'')):connectionGeneration;
 const clean:Data={...source,status:'revoking',accessStatus:'revoked',content:'',links:[],documents:[],captureKey:null,revision:Number(source.revision||0)+1,error:reason,syncError:reason,syncAttemptAt:Date.now(),revokedConnectionId:generation};delete clean.refreshContentHash;delete clean.id;delete clean.createdAt;delete clean.updatedAt;
 clean.revokedConnectionId=generation;
 const connectionGuard=guardGeneration?sourceConnectionSqlGuard(owner,String(source.provider||''),generation):null,revision=expectedRevision??Number(source.revision||0),updatedAt=Date.now();
 const database=db(),fence=sourceRevocationFence({...clean,id});
 const [saved]=await database.batch([
  database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=?${connectionGuard?.sql??''}`)
   .bind(JSON.stringify(clean),updatedAt,owner,id,revision,...(connectionGuard?.bindings??[])),
  pendingSourceRevocation(database,owner,fence,updatedAt),
 ]);
 if(!saved.meta.changes)return false;
 return finishSourceRevocation(owner,{...clean,id});
}
async function finishSourceRevocation(owner:string,source:Data,captureThroughRevision=Number(source.revision||0)){
 const database=db(),fence=sourceRevocationFence(source),operation=sourceRevocationOperation(owner,fence);
 // Backfill the gate if this source was already revoking before deployment.
 await pendingSourceRevocation(database,owner,fence,Date.now()).run();
 await purgeSourceDependents(owner,fence,operation);
 await deleteCaptures(owner,fence.sourceId,captureThroughRevision);
 await conversationStore(database).forgetSources(owner,[fence.sourceId],fence);
 const [finalized]=await database.batch([
  database.prepare("UPDATE records SET data=json_set(data,'$.status','revoked'),updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.status'),'')='revoking' AND COALESCE(json_extract(data,'$.revokedConnectionId'),NULL) IS ?").bind(Date.now(),owner,fence.sourceId,fence.revision,fence.generation),
  clearSourceRevocation(database,owner,fence),
 ]);
 if(finalized.meta.changes){try{const {recordEvent}=await import('./events');await recordEvent(owner,{type:'source.revision.changed',key:`${fence.sourceId}:${fence.revision}`,note:'revoked'});}catch(error){if(isOverloadError(error))throw error;/* ordinary telemetry failure never blocks revocation */}return hasForgetIntent(source)?removeForgottenSource(owner,source):true;}
 const current=await get(owner,'source',fence.sourceId);if(current&&hasForgetIntent(current)&&current.status==='revoked')return removeForgottenSource(owner,current);return !!current&&current.status==='revoked'&&Number(current.revision)===fence.revision;
}
/** Resume the already authorized revision without consulting the provider or revoking a newer revision. */
export async function resumeSourceRevocation(owner:string,sourceId:string,revision:number,generation:string|null){
 const source=await get(owner,'source',sourceId);
 if(source?.status==='revoking'&&Number(source.revision)===revision&&sourceRevocationFence(source).generation===generation){
  await finishSourceRevocation(owner,source);
  return;
 }
 const database=db();
 await clearSourceRevocation(database,owner,{sourceId,revision,generation,status:'revoking'}).run();
}
async function removeForgottenSource(owner:string,source:Data){
 const removed=await db().prepare("DELETE FROM records WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=? AND COALESCE(json_extract(data,'$.status'),'')='revoked' AND COALESCE(json_extract(data,'$.forgetRequested'),0)=1").bind(owner,String(source.id),Number(source.revision||0)).run();
 if(removed.meta.changes)return true;
 return !(await get(owner,'source',String(source.id)));
}
async function completeSourceForget(owner:string,source:Data){
 if(source.status==='revoking')return finishSourceRevocation(owner,source);
 if(source.status==='revoked')return removeForgottenSource(owner,source);
 const revoked=await invalidateSource(owner,String(source.id),'Source forgotten.',undefined,Number(source.revision||0),false);
 const current=await get(owner,'source',String(source.id));
 if(!revoked||!current)return !current;
 if(current.status==='revoking')return finishSourceRevocation(owner,current);
 if(current.status==='revoked')return removeForgottenSource(owner,current);
 return false;
}
export async function forgetSource(owner:string,id:string){
 const source=await get(owner,'source',id);if(!source||source.vaultSyncRetired===1)throw new HttpError(404,'Source not found.');
 if(typeof source.reference==='string'&&source.reference)await keySet(await referenceTombstoneKey(owner,source.reference),source.id);
 const requested=await db().prepare("UPDATE records SET data=json_set(data,'$.forgetRequested',1),updated_at=? WHERE owner=? AND kind='source' AND id=? AND COALESCE(json_extract(data,'$.revision'),0)=?").bind(Date.now(),owner,id,Number(source.revision||0)).run();
 if(!requested.meta.changes){const current=await get(owner,'source',id);if(!current)throw new HttpError(404,'Source not found.');if(!hasForgetIntent(current))throw new HttpError(409,'Source changed during Forget. Retry with current permissions.');}
 const current=await get(owner,'source',id);if(!current)throw new HttpError(404,'Source not found.');
 if(!await completeSourceForget(owner,current))throw new HttpError(409,'Source cleanup is still in progress. Retry Forget.');
 return {ok:true};
}
export async function invalidateProviderSources(owner:string,providers:string[],reason:string,expectedGenerations:Record<string,string|null>,expectedSource?:{id:string;revision:number}){
 const rows=(await db().prepare("SELECT id,data FROM records WHERE owner=? AND kind='source'").bind(owner).all<{id:string;data:string}>()).results??[];
 let invalidated=0;
 for(const row of rows){const data=JSON.parse(row.data) as Data,provider=String(data.provider||'');if(providers.includes(provider)&&Object.hasOwn(expectedGenerations,provider)){const revision=expectedSource?.id===row.id?expectedSource.revision:Number(data.revision||0);if(await invalidateSource(owner,row.id,reason,expectedGenerations[provider],revision))invalidated++;}}
 return invalidated;
}
type RevokedSourceFence={sourceId:string;revision:number;generation:string|null;status:'revoking'};
const revokedTargetKind='source-revocation-target';
function sourceRevocationFence(source:Data):RevokedSourceFence{
 return {sourceId:String(source.id),revision:Number(source.revision||0),generation:typeof source.revokedConnectionId==='string'?source.revokedConnectionId:null,status:'revoking'};
}
function sourceRevocationOperation(owner:string,fence:RevokedSourceFence){return JSON.stringify([owner,fence.sourceId,fence.revision,fence.generation]);}
function revokedSourceFenceSql(){return "EXISTS (SELECT 1 FROM records revoked_source WHERE revoked_source.owner=? AND revoked_source.kind='source' AND revoked_source.id=? AND COALESCE(json_extract(revoked_source.data,'$.revision'),0)=? AND COALESCE(json_extract(revoked_source.data,'$.status'),'')=? AND COALESCE(json_extract(revoked_source.data,'$.revokedConnectionId'),NULL) IS ?)";}
function revokedSourceFenceBindings(owner:string,fence:RevokedSourceFence){return [owner,fence.sourceId,fence.revision,fence.status,fence.generation] as const;}
function pendingSourceRevocation(database:D1Database,owner:string,fence:RevokedSourceFence,now:number){
 const id=pendingWorkspaceForgetPrefix+'source:'+sourceRevocationOperation(owner,fence);
 const target=JSON.stringify({targetKind:'source',targetId:fence.sourceId,revision:fence.revision,generation:fence.generation});
 return database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
  SELECT ?,?,'${pendingWorkspaceForgetKind}',?,?,? WHERE ${revokedSourceFenceSql()}`)
  .bind(id,owner,target,now,now,...revokedSourceFenceBindings(owner,fence));
}
function clearSourceRevocation(database:D1Database,owner:string,fence:RevokedSourceFence){
 const operation=sourceRevocationOperation(owner,fence),pendingId=pendingWorkspaceForgetPrefix+'source:'+operation;
 return database.prepare(`DELETE FROM records WHERE owner=? AND ((kind='${pendingWorkspaceForgetKind}' AND id=?)
  OR (kind='${revokedTargetKind}' AND data->>'$.operation'=?)) AND NOT ${revokedSourceFenceSql()}`)
  .bind(owner,pendingId,operation,...revokedSourceFenceBindings(owner,fence));
}
async function purgeSourceDependents(owner:string,fence:RevokedSourceFence,operation:string){
 const database=db(),bindings=revokedSourceFenceBindings(owner,fence);
 // Read current edges and already persisted targets in one snapshot. Once a
 // derivative is gone, the target remains available to seed the next attempt.
 const snapshot=(await database.prepare(`SELECT id,kind,data FROM records WHERE owner=? AND kind NOT IN ('source','message','conversation')
  AND (kind<>'${revokedTargetKind}' OR data->>'$.operation'=?) AND ${revokedSourceFenceSql()}`)
  .bind(owner,operation,...bindings).all<{id:string;kind:string;data:string}>()).results??[];
 const rows=snapshot.filter(row=>row.kind!==revokedTargetKind);
 const targets=new Map<string,string>();
 for(const row of snapshot){
  if(row.kind!==revokedTargetKind)continue;
  const {targetId,targetKind}=JSON.parse(row.data);
  if(typeof targetId==='string'&&typeof targetKind==='string')targets.set(targetId,targetKind);
 }
 const discovered:Array<{id:string;kind:string}>=[];
 let changed=true;
 while(changed){changed=false;for(const row of rows){
  if(targets.has(row.id))continue;const data=JSON.parse(row.data);
  const refs=[...(Array.isArray(data.memoryIds)?data.memoryIds:[]),...(Array.isArray(data.wikiIds)?data.wikiIds:[]),...(Array.isArray(data.outcomeIds)?data.outcomeIds:[]),data.memoryId,data.pageId,data.proposalId,data.skillId,data.taskCaptureId,data.draftId].filter(Boolean);
  // Workflow runs keep their provenance nested in lineage; their dependent step output is purged too.
  const nested=Array.isArray(data.lineage?.sourceRevisions)?data.lineage.sourceRevisions.map((ref:Data)=>ref?.id).filter((id:unknown)=>typeof id==='string'):[];
  // Earlier specialist results stored provenance on the completed child's slice.
  if(row.kind==='specialist-child'&&data.status==='done'&&Array.isArray(data.slice?.sourceIds))nested.push(...data.slice.sourceIds);
  if(row.kind==='specialist-task'&&data.synthesis&&!data.sourceRevisions&&Array.isArray(data.childIds))refs.push(...data.childIds);
  if(provenanceIds(data).includes(fence.sourceId)||nested.includes(fence.sourceId)||refs.some(id=>targets.has(id))){
   targets.set(row.id,row.kind);discovered.push({id:row.id,kind:row.kind});changed=true;
  }
 }}
 // Persist every discovered ID before deleting any row. Chunking bounds each
 // JSON binding; concurrent attempts only add IDs to the same operation.
 const now=Date.now(),chunkSize=128;
 for(let offset=0;offset<discovered.length;offset+=chunkSize){
  await database.prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at)
   SELECT ?||(target.value->>'$.id'),?,'${revokedTargetKind}',
    json_object('operation',?,'targetId',target.value->>'$.id','targetKind',target.value->>'$.kind'),?,?
   FROM json_each(?) target WHERE ${revokedSourceFenceSql()}`)
   .bind(revokedTargetKind+':'+operation+':',owner,operation,now,now,JSON.stringify(discovered.slice(offset,offset+chunkSize)),...bindings).run();
 }
 const dependentWikiIds=[...targets].filter(([,kind])=>kind==='wiki-page').map(([id])=>id);
 const dependentMemoryIds=[...targets].filter(([,kind])=>kind==='memory').map(([id])=>id);
 const chats=conversationStore(database);
 for(const row of rows)if(targets.get(row.id)===row.kind)await database.prepare(`DELETE FROM records WHERE owner=? AND kind=? AND id=? AND ${revokedSourceFenceSql()}`).bind(owner,row.kind,row.id,...bindings).run();
 if(dependentWikiIds.length)await chats.forgetWiki(owner,dependentWikiIds,undefined,fence);
 if(dependentMemoryIds.length)await chats.forgetMemories(owner,dependentMemoryIds,undefined,fence);
}
const BULK_SYNC_LIMIT=10;const BULK_SYNC_CONCURRENCY=3;
// Automatic ticks run one wave; interactive bulk refresh retains its larger batch.
// A single source can still take multiple provider requests and exceed the tick budget.
const AUTOMATIC_SYNC_LIMIT=BULK_SYNC_CONCURRENCY;
export async function syncAllSources(owner:string,afterId?:string,options:{automatic?:boolean;signal?:AbortSignal}={}){
 const all=await listSourceMetadata(owner,200);let candidates=all.filter(source=>source.internalOnly!==true&&source.connectionMode!=='sites'&&!['public-page','apple-price','gov-news','web-search-watch','publisher-feed'].includes(source.provider)&&(!['mastodon-account','bluesky-account'].includes(source.provider)||hasForgetIntent(source)||source.status==='revoking'));
 if(options.automatic&&candidates.some(source=>source.status==='revoked'||source.accessStatus==='revoked')){
  const config=await settings(owner);
  candidates=candidates.filter(source=>(source.status==='revoked'&&hasForgetIntent(source))||!isRevokedSourceCoolingDown(source,sourceConnectionGeneration(config,String(source.provider||''))));
 }
 const {batch,total,remaining,nextCursor}=selectSyncBatch(candidates,afterId,options.automatic?AUTOMATIC_SYNC_LIMIT:BULK_SYNC_LIMIT);
 const results:{id:string;title:string;ok:boolean;error?:string}[]=new Array(batch.length);let workerIndex=0;
 const fatal:{overload:boolean;error:unknown}={overload:false,error:undefined};
 const worker=async()=>{while(!fatal.overload){const index=workerIndex++;if(index>=batch.length)return;const source=batch[index];try{await syncSource(owner,source.id,{automatic:options.automatic,signal:options.signal});results[index]={id:source.id,title:source.title,ok:true};}catch(error){if(isOverloadError(error)){if(!fatal.overload){fatal.overload=true;fatal.error=error;}return;}results[index]={id:source.id,title:source.title,ok:false,error:error instanceof Error?error.message:'Sync failed.'};}}};
 // A rejected batch has no usable cursor: drain started workers before propagating, so callers retry their prior cursor.
 await Promise.all(Array.from({length:Math.min(BULK_SYNC_CONCURRENCY,batch.length)},worker));if(fatal.overload)throw fatal.error;const synced=results.filter(result=>result.ok).length;
 return {total,attempted:batch.length,synced,failed:results.length-synced,remaining,hasMore:remaining>0,nextCursor,notes:all.filter(source=>source.provider==='note').length,results};
}
