import {isSourceEligible} from './knowledge';
import {sourceExpiryIsCurrentSql} from './source-expiry';
import {sourceRevisionMatches,sourceRevisionSql} from './source-revision-proof';
import {currentPrivacyRevisionSql} from './turn-guard';
import {db,getRecordGroups,settings,type Data,type RecordItem} from './store';
import {HttpError} from './auth';
import {assertOperation} from './integration-operations';
import {emitEvent,redactNote} from './events';
import {sha256Hex} from './workflow-contracts';

/**
 * Joined specialist tasks (B4). One parent task runs a few independent read-only specialists in
 * parallel, each with ONLY its own context slice: a public query, a fixed list of selected
 * sources, or one bounded calendar range. The parent owns reconciliation and the final
 * synthesis; a child's output is evidence for the owner to read, never an approval and never an
 * instruction. Cancellation, a privacy revision change or revocation of a sliced source aborts
 * the active calls; partial failures stay labelled; the total budget is fenced by the parent.
 */
export const SPECIALIST_TASK_KIND='specialist-task';
export const SPECIALIST_CHILD_KIND='specialist-child';
export const TASK_LIMITS={maxSpecialists:4,maxTotalMs:60_000,maxChildMs:20_000,minChildMs:1_000,maxSources:6,maxCalendarDays:7,maxEvidence:16,maxSnippetChars:400,maxRequestChars:600,maxQueryChars:200,watchMs:1000 as number,listLimit:20} as const;

export type SliceSpec={kind:'public';query:string}|{kind:'selected_sources';sourceIds:string[];query:string}|{kind:'calendar_agenda';date:string;endDate?:string;timeZone:string};
export type AnalystProfile={id:string;label:string;purpose:string;operation:'research.subtask'|'sources.read'|'calendar.agenda.read';slice:SliceSpec['kind'];maxChildren:number;budgetMs:number;maxCitations:number};
export const ANALYST_PROFILES:Readonly<Record<string,AnalystProfile>>=Object.freeze({
 'public-researcher':{id:'public-researcher',label:'Public researcher',purpose:'Parallel public web reads for a research step.',operation:'research.subtask',slice:'public',maxChildren:4,budgetMs:20_000,maxCitations:8},
 'document-analyst':{id:'document-analyst',label:'Document analyst',purpose:'Reads only the documents you select for this task and reports what they say.',operation:'sources.read',slice:'selected_sources',maxChildren:3,budgetMs:15_000,maxCitations:8},
 'calendar-analyst':{id:'calendar-analyst',label:'Calendar analyst',purpose:'Reads one bounded range of your connected calendars; never creates or changes events.',operation:'calendar.agenda.read',slice:'calendar_agenda',maxChildren:1,budgetMs:15_000,maxCitations:12},
});
export function validateAnalystProfile(profile:AnalystProfile){
 const op=assertOperation(profile.operation,{kind:'read',approval:'none'});
 if((op as {kind?:string}).kind&&(op as {kind:string}).kind!=='read')throw new HttpError(403,'Specialists are read-only.');
 if(!Number.isInteger(profile.maxChildren)||profile.maxChildren<1||profile.maxChildren>4)throw new HttpError(400,'A specialist profile allows 1 to 4 children.');
 if(profile.budgetMs<TASK_LIMITS.minChildMs||profile.budgetMs>TASK_LIMITS.maxChildMs)throw new HttpError(400,'Specialist budgets are out of range.');
 return profile;
}
for(const profile of Object.values(ANALYST_PROFILES))validateAnalystProfile(profile);

export type Evidence={id:string;specialist:string;title:string;reference:string;snippet:string;kind:'public'|'document'|'calendar';fetchedAt:number};
export type ChildStatus='queued'|'running'|'done'|'failed'|'cancelled'|'expired';
type DocumentRef={id:string;revision:number|string};
export type SpecialistChild={sourceRevisions?:DocumentRef[];id:string;owner:string;taskId:string;profileId:string;slice:SliceSpec;status:ChildStatus;evidence:Evidence[];budget:{budgetMs:number;deadlineAt:number};privacyRevision:number;detail?:string;createdAt:number;updatedAt:number};
export type TaskStatus='queued'|'running'|'complete'|'partial'|'failed'|'cancelled';
export type SpecialistTask={sourceRevisions?:DocumentRef[];id:string;owner:string;requestText:string;parentRunId?:string;fence:number;privacyRevision:number;status:TaskStatus;childIds:string[];budget:{totalMs:number;deadlineAt:number};synthesis?:{summary:string;evidence:Evidence[];limitations:string[];perSpecialist:Array<{childId:string;profileId:string;status:ChildStatus;evidence:number;detail?:string}>};evidenceOnly:true;approval:false;createdAt:number;updatedAt:number};

type Row={id:string;data:string;created_at:number;updated_at:number};
const decode=<T,>(row:Row):T=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}) as T;
async function load<T>(owner:string,kind:string,id:string){const row=await db().prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();return row?decode<T>(row):null;}
// Check the document snapshots and privacy revision in the same statement that exposes their evidence.
function evidenceGuard(item:SpecialistTask|SpecialistChild){
 const check='slice' in item?item.status==='done':item.synthesis?.perSpecialist.some(p=>p.status==='done');
 if(!check)return {sql:'',bindings:[]};
 const sql=` AND ${currentPrivacyRevisionSql('records.owner')}=?`;
 if(!item.sourceRevisions?.length)return {sql,bindings:[item.privacyRevision]};
 return {sql:sql+` AND NOT EXISTS (
  SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=records.owner AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
  WHERE s.id IS NULL OR COALESCE(json_extract(s.data,'$.status'),'') NOT IN ('ready','stale')
   OR json_extract(s.data,'$.accessStatus') IN ('revoked','denied','disconnected','forgotten')
   OR NOT ${sourceExpiryIsCurrentSql("json_extract(s.data,'$.expiresAt')")}
   OR NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')")})`,bindings:[item.privacyRevision,JSON.stringify(item.sourceRevisions)]};
}
async function save<T extends SpecialistTask|SpecialistChild>(kind:string,item:T,expected:{status:string;updatedAt:number}|null):Promise<T>{
 const {id,owner,createdAt,updatedAt,...body}=item as unknown as Data;void updatedAt;const now=Date.now();
 const guard=evidenceGuard(item);
 const result=expected===null
  ?await db().prepare('INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify({...body,owner}),createdAt,now).run()
  :await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND updated_at=? AND json_extract(data,\'$.status\')=?'+guard.sql).bind(JSON.stringify({...body,owner}),now,owner,kind,id,expected.updatedAt,expected.status,...guard.bindings).run();
 if(!result.meta.changes)throw new HttpError(409,'The specialist record changed concurrently.');
 return {...item,updatedAt:now};
}
async function visibleTask(owner:string,task:SpecialistTask|null){
 if(!task?.synthesis?.evidence.length)return task;
 if(task.privacyRevision!==await privacyRevision(owner))return null;
 const refs=task.sourceRevisions;
 if(!refs?.length){
  // Earlier tasks kept the selection on each child. Never attribute old evidence to a later refresh.
  const docs=task.synthesis.evidence.filter(e=>e.kind==='document');
  if(!docs.length)return task;
  const ids=task.childIds.filter(id=>docs.some(e=>e.id.startsWith(id+':')));
  if(!docs.every(e=>ids.some(id=>e.id.startsWith(id+':'))))return null;
  const [children]=await getRecordGroups(owner,[SPECIALIST_CHILD_KIND,ids]);
  if(!children.every(c=>c?.taskId===task.id&&c.status==='done'&&c.slice?.kind==='selected_sources'&&Array.isArray(c.slice.sourceIds)&&c.slice.sourceIds.length))return null;
  const sources=await selectedSources(owner,children.flatMap(c=>c?.slice.sourceIds));
  return sources.length&&sources.every(s=>s.updatedAt<=task.createdAt)?task:null;
 }
 const sources=await selectedSources(owner,refs.map(ref=>ref.id));
 return sources.length&&sources.every((source,i)=>sourceRevisionMatches(source,refs[i]))?task:null;
}
export const getTask=async(owner:string,id:string)=>visibleTask(owner,await load<SpecialistTask>(owner,SPECIALIST_TASK_KIND,id));
export const getChild=(owner:string,id:string)=>load<SpecialistChild>(owner,SPECIALIST_CHILD_KIND,id);
export async function listTasks(owner:string,limit=TASK_LIMITS.listLimit){
 const rows=(await db().prepare('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY created_at DESC LIMIT ?').bind(owner,SPECIALIST_TASK_KIND,Math.min(limit,TASK_LIMITS.listLimit)).all<Row>()).results||[];
 return (await Promise.all(rows.map(row=>visibleTask(owner,decode<SpecialistTask>(row))))).filter((task):task is SpecialistTask=>!!task);
}
async function privacyRevision(owner:string){const row=await db().prepare("SELECT json_extract(data,'$.revision') AS revision FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1").bind(owner).first<{revision:number|null}>();return Number(row?.revision??0);}

export type SpecialistRequest={profileId:string;query?:unknown;sourceIds?:unknown;date?:unknown;endDate?:unknown};
const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value).toJSON()?.slice(0,10)===value;
function readable(source:RecordItem|null):source is RecordItem{
 return !!source&&isSourceEligible(source);
}
async function selectedSources(owner:string,ids:string[]){
 const [sources]=await getRecordGroups(owner,['source',ids]);
 return sources.every(readable)?sources:[];
}
function dayCount(date:string,endDate?:string){if(!endDate)return 1;return Math.round((Date.parse(endDate+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86_400_000)+1;}
function cleanText(value:unknown,max:number,label:string){const text=String(value??'').replace(/\s+/g,' ').trim();if(!text||text.length>max)throw new HttpError(400,`${label} must be 1 to ${max} characters.`);return text;}

/** Validate every slice before any row or provider call; a source outside the owner's ready sources is rejected, not silently dropped. */
export async function planSlices(owner:string,requestText:string,specialists:SpecialistRequest[],timeZone:string):Promise<Array<{profile:AnalystProfile;slice:SliceSpec}>>{
 if(!Array.isArray(specialists)||!specialists.length||specialists.length>TASK_LIMITS.maxSpecialists)throw new HttpError(400,`Choose 1 to ${TASK_LIMITS.maxSpecialists} specialists.`);
 const planned:Array<{profile:AnalystProfile;slice:SliceSpec}>=[];
 for(const item of specialists){
  const profile=ANALYST_PROFILES[String(item?.profileId)];
  if(!profile)throw new HttpError(404,'Unknown specialist profile.');
  validateAnalystProfile(profile);
  if(planned.filter(p=>p.profile.id===profile.id).length>=profile.maxChildren)throw new HttpError(429,`The ${profile.label} profile allows ${profile.maxChildren} specialist${profile.maxChildren===1?'':'s'} per task.`);
  if(profile.slice==='public'){
   const query=cleanText(item.query??requestText,TASK_LIMITS.maxQueryChars,'The public query');
   const {publicQueryProblem}=await import('./workflow-contracts');
   const problem=publicQueryProblem(query,requestText);if(problem)throw new HttpError(400,problem);
   planned.push({profile,slice:{kind:'public',query}});
  }else if(profile.slice==='selected_sources'){
   const ids=[...new Set((Array.isArray(item.sourceIds)?item.sourceIds:[]).map(id=>String(id)))];
   if(!ids.length||ids.length>TASK_LIMITS.maxSources)throw new HttpError(400,`Select 1 to ${TASK_LIMITS.maxSources} sources for the document analyst.`);
   if(!(await selectedSources(owner,ids)).length)throw new HttpError(409,'A selected source is not available to read.');
   planned.push({profile,slice:{kind:'selected_sources',sourceIds:ids,query:cleanText(item.query??requestText,TASK_LIMITS.maxQueryChars,'The document question')}});
  }else{
   const date=String(item.date??'');const endDate=item.endDate===undefined||item.endDate===null||item.endDate===''?undefined:String(item.endDate);
   if(!validDay(date)||endDate!==undefined&&!validDay(endDate))throw new HttpError(400,'Give the calendar analyst a date as YYYY-MM-DD.');
   const days=dayCount(date,endDate);if(days<1||days>TASK_LIMITS.maxCalendarDays)throw new HttpError(400,`The calendar analyst reads 1 to ${TASK_LIMITS.maxCalendarDays} days.`);
   planned.push({profile,slice:{kind:'calendar_agenda',date,...(endDate?{endDate}:{}),timeZone}});
  }
 }
 return planned;
}

export type SpecialistAdapters={
 public:(query:string,signal:AbortSignal)=>Promise<Array<{title:string;url:string;snippet:string}>>;
 sources:(owner:string,sourceIds:string[],query:string,signal:AbortSignal)=>Promise<Array<{id:string;sourceId:string;title:string;url:string|null;snippet:string}>>;
 calendar:(owner:string,slice:{date:string;endDate?:string;timeZone:string},signal:AbortSignal)=>Promise<Array<{id:string;title:string;when:string;url:string}>>;
};

/** Production adapters: each receives exactly the slice named on the child and nothing else. */
export async function defaultAdapters():Promise<SpecialistAdapters>{
 return {
  public:async(query,signal)=>{const {researchWeb}=await import('./web-research');const research=await researchWeb(query,signal);return research.citations.slice(0,8).map(c=>({title:c.title,url:c.url,snippet:c.modelClaimContext?`Model claim context (not a fetched source quote): ${c.modelClaimContext}`:'Limited summary (no usable citation span was supplied).'}));},
  sources:async(owner,sourceIds,query)=>{
   const {loadSourceDocuments}=await import('./source-documents');const {rankKnowledgeRecords}=await import('./knowledge');const {sourceCitationUrl}=await import('./source-links');const {runtime}=await import('./store');
   const scoped=await selectedSources(owner,sourceIds);
   if(!scoped.length)return [];
   // The owner chose these exact documents: when the request shares no words with them, report what they say instead of nothing.
   let documents=await loadSourceDocuments(owner,scoped,query);
   if(!documents.length)documents=await loadSourceDocuments(owner,scoped,'');
   if(!documents.length)documents=scoped.filter(readable).filter(s=>typeof s.content==='string'&&String(s.content).trim()).map(s=>({id:`source:${s.id}`,sourceId:s.id,documentId:s.id,title:String(s.title||'Saved source'),url:typeof s.url==='string'?s.url:'',content:String(s.content).slice(0,4000),provider:String(s.provider||'source'),updatedAt:null,sourceRevision:Number(s.revision||0)} as unknown as typeof documents[number]));
   const ranked=rankKnowledgeRecords(documents as Array<typeof documents[number]&{id:string}>,query,8,true);
   const chosen=(ranked.length?ranked:documents.slice(0,8)) as Array<typeof documents[number]&{id:string}>;
   return chosen.filter(doc=>sourceIds.includes(String(doc.sourceId))).map(doc=>({id:doc.id,sourceId:String(doc.sourceId),title:String(doc.title||scoped.find(s=>s.id===doc.sourceId)?.title||'Saved source'),url:sourceCitationUrl({id:String(doc.sourceId),url:doc.url},runtime().SITE_ORIGIN),snippet:String(doc.content||'').slice(0,TASK_LIMITS.maxSnippetChars)}));
  },
  calendar:async(owner,slice)=>{
   const {readCalendarAgenda}=await import('./calendar-agenda');const {list}=await import('./store');
   const sources=(await list(owner,'source',200)).filter(s=>s.provider==='calendar');
   const calendarIds=[...new Set(['primary',...sources.map(s=>typeof s.selection?.calendarId==='string'?String(s.selection.calendarId):'primary')])];
   const read=await readCalendarAgenda(owner,calendarIds,slice.date,slice.timeZone,slice.endDate?{endDate:slice.endDate}:{});
   if(read.status!=='complete')throw new Error(read.reason);
   const format=(value:number|null)=>value===null?'':new Date(value).toLocaleString('en-GB',{timeZone:slice.timeZone,dateStyle:'medium',timeStyle:'short'});
   return read.events.slice(0,TASK_LIMITS.maxEvidence).map(e=>({id:e.id,title:e.title,when:e.allDay?`${e.day||slice.date} (all day)`:`${format(e.start)} to ${format(e.end)}`,url:e.url}));
  },
 };
}

const terminal=(status:ChildStatus)=>['done','failed','cancelled','expired'].includes(status);
const CANCEL_DETAIL='Cancelled by the owner.';

async function childStillLive(owner:string,child:SpecialistChild,task:SpecialistTask){
 const ids=child.slice.kind==='selected_sources'?child.slice.sourceIds:[];
 const [[current],[stored],sources]=await getRecordGroups(owner,[SPECIALIST_TASK_KIND,[task.id]],[SPECIALIST_CHILD_KIND,[child.id]],['source',ids]);
 if(current?.status!=='running'||stored?.status!==child.status||stored.taskId!==task.id||!sources.every(readable)||await privacyRevision(owner)!==child.privacyRevision)return null;
 return sources.map(source=>({id:source.id,revision:source.revision??source.syncedAt??source.updatedAt}));
}

async function runChild(owner:string,task:SpecialistTask,queued:SpecialistChild,adapters:SpecialistAdapters,signal:AbortSignal,watchMs=TASK_LIMITS.watchMs){
 const finish=async(child:SpecialistChild,patch:Partial<SpecialistChild>)=>{await save(SPECIALIST_CHILD_KIND,{...child,...patch},child);};
 const elapsed={status:'expired' as const,detail:'The specialist budget elapsed.'};
 if(Date.now()>=queued.budget.deadlineAt)return finish(queued,elapsed);
 const refs=await childStillLive(owner,queued,task);
 if(!refs)return finish(queued,{status:'cancelled',detail:'The task, privacy state or a selected source changed before the read.'});
 const child=await save<SpecialistChild>(SPECIALIST_CHILD_KIND,{...queued,status:'running'},queued);
 if(Date.now()>=child.budget.deadlineAt)return finish(child,elapsed);
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort('budget'),Math.max(1,child.budget.deadlineAt-Date.now()));
 const onParentAbort=()=>controller.abort(signal.reason==='budget'?'budget':'parent');
 if(signal.aborted)onParentAbort();else signal.addEventListener('abort',onParentAbort,{once:true});
 let polling=false;
 const watcher=setInterval(()=>{if(polling||controller.signal.aborted)return;polling=true;childStillLive(owner,child,task).then(live=>{if(!live)controller.abort('parent');}).catch(()=>undefined).finally(()=>{polling=false;});},Math.max(50,watchMs));
 try{
  if(controller.signal.aborted)throw new Error('aborted before dispatch');
  // Some read-only adapters do not accept a signal. Stop waiting even if they never settle.
  const stopped=new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(new Error('Read stopped')),{once:true}));
  const bounded=<T,>(read:Promise<T>)=>Promise.race([read,stopped]);
  const fetchedAt=Date.now();let evidence:Evidence[]=[];
  if(child.slice.kind==='public'){const results=await bounded(adapters.public(child.slice.query,controller.signal));evidence=results.filter(r=>/^https:\/\//.test(String(r.url))).map((r,i)=>({id:`${child.id}:${i}`,specialist:child.profileId,title:String(r.title).slice(0,160),reference:String(r.url),snippet:String(r.snippet).slice(0,TASK_LIMITS.maxSnippetChars),kind:'public' as const,fetchedAt}));}
  else if(child.slice.kind==='selected_sources'){const allowed=new Set(child.slice.sourceIds);const results=await bounded(adapters.sources(owner,[...child.slice.sourceIds],child.slice.query,controller.signal));evidence=results.filter(r=>allowed.has(String(r.sourceId))).map((r,i)=>({id:`${child.id}:${i}`,specialist:child.profileId,title:String(r.title).slice(0,160),reference:String(r.url||r.sourceId),snippet:String(r.snippet).slice(0,TASK_LIMITS.maxSnippetChars),kind:'document' as const,fetchedAt}));}
  else{const slice=child.slice;const results=await bounded(adapters.calendar(owner,{date:slice.date,...(slice.endDate?{endDate:slice.endDate}:{}),timeZone:slice.timeZone},controller.signal));evidence=results.map((r,i)=>({id:`${child.id}:${i}`,specialist:child.profileId,title:String(r.title).slice(0,160),reference:String(r.url||r.id),snippet:String(r.when).slice(0,TASK_LIMITS.maxSnippetChars),kind:'calendar' as const,fetchedAt}));}
  const profile=ANALYST_PROFILES[child.profileId];
  evidence=evidence.slice(0,profile?.maxCitations??8);
  const live=await childStillLive(owner,child,task);
  if(!live||controller.signal.reason==='parent')return finish(child,{status:'cancelled',detail:'The task changed during the read; its result was discarded.'});
  if(controller.signal.aborted||Date.now()>=child.budget.deadlineAt)return finish(child,elapsed);
  try{await finish(child,{status:'done',evidence,...(refs.length?{sourceRevisions:refs}:{})});}
  catch(error){
   if(!(error instanceof HttpError&&error.status===409))throw error;
   return finish(child,{status:'cancelled',detail:'The task or its evidence changed before saving.'});
  }
 }catch(error){
  if(controller.signal.reason==='parent')return finish(child,{status:'cancelled',detail:'The read was cancelled.'});
  const expired=controller.signal.aborted||Date.now()>=child.budget.deadlineAt;
  return finish(child,{status:expired?'expired':'failed',detail:expired?'The specialist budget elapsed.':`The read was unavailable${error instanceof Error&&error.message?': '+(redactNote(error.message.replace(/[\u0000-\u001f]/g,' '))||'').slice(0,120):'.'}`});
 }finally{clearTimeout(timer);clearInterval(watcher);signal.removeEventListener('abort',onParentAbort);}
}

/** Parent synthesis: deterministic, cited, labelled; never a claim beyond what the children returned. */
type ReadResult=Pick<SpecialistChild,'sourceRevisions'|'id'|'profileId'|'status'|'evidence'|'detail'>;
export function synthesize(task:SpecialistTask,children:ReadResult[]):NonNullable<SpecialistTask['synthesis']>{
 const evidence:Evidence[]=[];const seen=new Set<string>();
 const perSpecialist=children.map(child=>{let count=0;for(const item of child.status==='done'?child.evidence:[]){const key=`${item.kind}:${item.reference}`;if(seen.has(key)||evidence.length>=TASK_LIMITS.maxEvidence)continue;seen.add(key);evidence.push(item);count++;}return {childId:child.id,profileId:child.profileId,status:child.status,evidence:count,...(child.detail?{detail:child.detail}:{})};});
 const done=children.filter(c=>c.status==='done').length;
 const limitations:string[]=[];
 if(done&&done<children.length)limitations.push(`${children.length-done} of ${children.length} specialists did not complete, so this evidence is partial`);
 if(!done)limitations.push('No specialist completed, so there is no evidence to report');
 if(children.some(c=>c.status==='cancelled'))limitations.push('Cancelled reads were discarded and are not reflected here');
 limitations.push('Specialist output is evidence for you to read. It cannot approve, send or change anything');
 const label=(id:string)=>ANALYST_PROFILES[id]?.label??id;
 const parts=perSpecialist.map(child=>{const n=child.evidence;return child.status==='done'?`${label(child.profileId)} found ${n} item${n===1?'':'s'}`:`${label(child.profileId)} ${child.status}`;});
 const summary=`${parts.join(', ')}${evidence.length?`. Top: ${evidence.slice(0,3).map(e=>e.title).join('; ')}`:''}`;
 return {summary,evidence,limitations,perSpecialist};
}

/** Create and run one joined task; children run in parallel, each inside its own slice and budget. */
export async function runJoinedTask(owner:string,input:{requestText:unknown;specialists:unknown;budgetMs?:unknown;parentRunId?:string;fence?:number;now?:number},options:{adapters?:SpecialistAdapters;signal?:AbortSignal;watchMs?:number}={}):Promise<SpecialistTask>{
 const requestText=cleanText(input.requestText,TASK_LIMITS.maxRequestChars,'The request');
 const prefs=await settings(owner);
 const timeZone=typeof prefs.timeZone==='string'&&prefs.timeZone?String(prefs.timeZone):'Europe/London';
 const planned=await planSlices(owner,requestText,(Array.isArray(input.specialists)?input.specialists:[]) as SpecialistRequest[],timeZone);
 const totalMs=Math.min(Math.max(TASK_LIMITS.minChildMs,Number(input.budgetMs)||TASK_LIMITS.maxTotalMs),TASK_LIMITS.maxTotalMs);
 const now=input.now??Date.now();
 const revision=await privacyRevision(owner);
 const id=`sptask-${(await sha256Hex(`${owner}\u0000${now}\u0000${requestText}\u0000${JSON.stringify(planned.map(p=>p.slice))}`)).slice(0,40)}`;
 // Parallel children share the wall-clock budget; each child's own cap is the smaller of its profile budget and the task budget.
 const children:SpecialistChild[]=[];
 for(const [index,{profile,slice}] of planned.entries()){
  const budgetMs=Math.min(profile.budgetMs,totalMs);
  const child:SpecialistChild={id:`${id}:${index}:${profile.id}`,owner,taskId:id,profileId:profile.id,slice,status:'queued',evidence:[],budget:{budgetMs,deadlineAt:now+budgetMs},privacyRevision:revision,createdAt:now,updatedAt:now};
  children.push(await save(SPECIALIST_CHILD_KIND,child,null) as SpecialistChild);
 }
 let task:SpecialistTask={id,owner,requestText,...(input.parentRunId?{parentRunId:input.parentRunId}:{}),fence:Number(input.fence)||0,privacyRevision:revision,status:'running',childIds:children.map(c=>c.id),budget:{totalMs,deadlineAt:now+totalMs},evidenceOnly:true,approval:false,createdAt:now,updatedAt:now};
 task=await save(SPECIALIST_TASK_KIND,task,null) as SpecialistTask;
 const adapters=options.adapters??await defaultAdapters();
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort('budget'),Math.max(1,task.budget.deadlineAt-Date.now()));
 const onAbort=()=>controller.abort('parent');
 if(options.signal?.aborted)onAbort();else options.signal?.addEventListener('abort',onAbort,{once:true});
 try{await Promise.all(children.map(child=>runChild(owner,task,child,adapters,controller.signal,options.watchMs).catch(()=>null)));}
 finally{clearTimeout(timer);options.signal?.removeEventListener('abort',onAbort);}
 return finalizeTask(owner,id);
}

export async function finalizeTask(owner:string,id:string):Promise<SpecialistTask>{
 const task=await getTask(owner,id);
 if(!task)throw new HttpError(404,'Unknown specialist task.');
 const [rows]=await getRecordGroups(owner,[SPECIALIST_CHILD_KIND,task.childIds]);
 const revision=await privacyRevision(owner);
 const children:ReadResult[]=await Promise.all(rows.map(async(row,index):Promise<ReadResult>=>{
  const childId=task.childIds[index],profileId=childId.split(':').at(-1)??'unknown';
  if(row?.taskId===id&&row.profileId===profileId&&terminal(row.status)){
   const child=row as SpecialistChild;
   if(child.status==='done'&&(child.privacyRevision!==revision||
    (child.slice.kind==='selected_sources'&&!(await selectedSources(owner,child.slice.sourceIds)).length))){
    return {id:childId,profileId,status:'cancelled',evidence:[],detail:'The privacy state or a source changed before synthesis.'};
   }
   return child;
  }
  return {id:childId,profileId,status:'failed',evidence:[],detail:'No completed specialist record was available.'};
 }));
 const synthesis=synthesize(task,children);
 const done=children.filter(c=>c.status==='done').length;
 const status:TaskStatus=task.status==='cancelled'||(children.length>0&&children.every(c=>c.status==='cancelled'))?'cancelled':done===children.length&&children.length?'complete':done>0?'partial':'failed';
 // A concurrent cancel wins the row; the caller still gets a synthesis so the reply can say what was read before the stop.
 let saved:SpecialistTask;
 const sourceRevisions=children.flatMap(child=>child.status==='done'?child.sourceRevisions??[]:[]);
 try{saved=await save<SpecialistTask>(SPECIALIST_TASK_KIND,{...task,status,synthesis,sourceRevisions},task);}
 catch(error){
  if(!(error instanceof HttpError&&error.status===409))throw error;
  const current=await getTask(owner,id);
  if(!current)throw error;
  if(current.status==='running'||current.status==='queued'){
   const discarded=synthesize(current,children.map(c=>({...c,status:'cancelled',evidence:[]})));
   saved=await save<SpecialistTask>(SPECIALIST_TASK_KIND,{...current,status:'cancelled',synthesis:discarded,sourceRevisions:[]},current);
  }else saved=current;
 }
 await emitEvent(owner,{type:'specialist.completed',key:`${id}:${saved.status}`,note:saved.status});
 return saved;
}

/** Owner cancellation: the task and every live child flip to cancelled; active watchers abort their calls. */
export async function cancelTask(owner:string,id:string,reason=CANCEL_DETAIL){
 const task=await getTask(owner,id);
 if(!task)throw new HttpError(404,'Unknown specialist task.');
 if(task.status!=='cancelled'){try{await save(SPECIALIST_TASK_KIND,{...task,status:'cancelled'},task);}catch{/* a concurrent finalize is overwritten below */}}
 await db().prepare(`UPDATE records SET data=json_set(data,'$.status','cancelled','$.detail',?),updated_at=? WHERE owner=? AND kind='${SPECIALIST_CHILD_KIND}' AND json_extract(data,'$.taskId')=? AND json_extract(data,'$.status') IN ('queued','running')`).bind(reason,Date.now(),owner,id).run();
 await db().prepare(`UPDATE records SET data=json_set(data,'$.status','cancelled'),updated_at=? WHERE owner=? AND kind='${SPECIALIST_TASK_KIND}' AND id=?`).bind(Date.now(),owner,id).run();
 const cancelled=await getTask(owner,id);
 if(!cancelled)throw new HttpError(404,'Unknown specialist task.');
 return cancelled;
}

export function taskView(task:SpecialistTask){
 const {owner,sourceRevisions,...rest}=task;void owner;void sourceRevisions;return {...rest,profiles:task.childIds.map(id=>id.split(':').at(-1))};
}
export function analystProfilesData():Data[]{return Object.values(ANALYST_PROFILES).map(p=>({id:p.id,label:p.label,purpose:p.purpose,operation:p.operation,privacySlice:p.slice,maxChildren:p.maxChildren,budgetMs:p.budgetMs,maxCitations:p.maxCitations,writes:false}));}
