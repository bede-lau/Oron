import {sourceRevisionSql,type SourceRevisionRef} from './source-revision-proof';
import { directActionContract, type DirectActionTarget } from './commitment-action-contract';
import {contactInput} from './contact-create';
import type {ActionPayload,ActionRecord,ActionProviderReceipt,ActionReconcileOptions,AvailabilityCheck,EventIdentity,EvidenceRef} from './action-types';
import {forgottenContextGuard} from './private-context-guard.ts';
import {sourceContextGuard} from './source-context-guard.ts';
import type {GoogleConnectionGuard} from './conversations';
import {contextMessagesGuard,turnFenceGuard,type ContextMessageRef,type TurnFence} from './turn-guard.ts';
import {autoMemorySnapshots,filterEligibleAutoMemories} from './auto-memory.ts';
import {evidenceAnchorScopeSql} from './evidence-anchor-sql.ts';
import {isCalendarEventColorId} from './calendar-colors.ts';
import {isNoLocationWord} from './calendar-location';
import {eventIdentity as canonicalEventIdentity} from './calendar-evidence.ts';
import {calendarCancellationEventId,calendarCancellationTag,cancellationInterval} from './calendar-cancellation-provider';
import {validTimeZone} from './schedule-time';
import {activeCalendarSibling,CALENDAR_RESERVATION_HELD_MESSAGE,calendarReservationGuard,releaseUnclaimedCalendarIdentity,reservationRecordId,reserveCalendarIdentity,verifiedCalendarRemoval} from './calendar-reservations';

type EvidenceSnapshot={memoryId:string;kind:string;id:string;raw:string};
/** Durable, content-free evidence refs persisted on a draft (no raw source snapshot). */
type MemoryEvidenceRef={memoryId:string;anchorKind:string;anchorId:string;contentHash:string;quote:string;url:string};
function evidenceRefsOf(memories:Array<Record<string,unknown>&{id:string}>):MemoryEvidenceRef[]{
 return memories.flatMap(memory=>{
  const evidence=(memory.learned as {evidence?:Array<Record<string,unknown>>}|undefined)?.evidence?.[0];
  if(!evidence||typeof evidence.anchorId!=='string')return [];
  return [{memoryId:memory.id,anchorKind:evidence.kind==='chat'?'message':'source-document',anchorId:evidence.anchorId,contentHash:String(evidence.contentHash??''),quote:String(evidence.quote??''),url:String(evidence.url??'')}];
 }).sort((x,y)=>x.memoryId.localeCompare(y.memoryId));
}
/** Learned-memory evidence must be byte-identical in the same statement as the write
 * (compared only; raw snapshots are never persisted in action data). */
function evidenceGuard(owner:string,snapshots?:EvidenceSnapshot[]){
 return snapshots?.length?{sql:` AND NOT EXISTS (SELECT 1 FROM json_each(?) evidence_ref WHERE NOT EXISTS (SELECT 1 FROM records evidence_anchor WHERE evidence_anchor.owner=? AND evidence_anchor.kind=json_extract(evidence_ref.value,'$.kind') AND evidence_anchor.id=json_extract(evidence_ref.value,'$.id') AND evidence_anchor.data=json_extract(evidence_ref.value,'$.raw') AND ${evidenceAnchorScopeSql('evidence_anchor')}))`,bindings:[JSON.stringify(snapshots),owner]}:{sql:'',bindings:[] as string[]};
}
export class ActionError extends Error { status:number; constructor(status:number,message:string){super(message);this.status=status;} }
export type ActionConnection={fingerprint:string;accountId?:string;guards:{path:string;value:string}[];target?:{id:string;title:string;url:string;type:'page'|'account'}};
export type ActionReviewAuthority={sql:string;bindings:(string|number)[];expiresAt:number};
export type ActionDependencies={connection:(owner:string,payload:ActionPayload)=>Promise<ActionConnection>;execute:(owner:string,payload:ActionPayload,id:string,connection:ActionConnection)=>Promise<ActionProviderReceipt>;reconcile:(owner:string,payload:ActionPayload,id:string,connection:ActionConnection,options?:ActionReconcileOptions)=>Promise<ActionProviderReceipt|null>;recheckAvailability?:(owner:string,payload:ActionPayload,check:AvailabilityCheck)=>Promise<AvailabilityRecheck>;now?:()=>number;executionGuard?:(owner:string,action:ActionRecord)=>Promise<{sql:string;bindings:(string|number)[]}|undefined>;recheckDuplicate?:(owner:string,payload:ActionPayload,identity:EventIdentity)=>Promise<DuplicateRecheck>};
export type AvailabilityRecheck={status:'free'}|{status:'busy';detail:string}|{status:'unavailable';detail:string};
export type DuplicateRecheck={status:'clear'}|{status:'existing';detail:string;event:{id:string;url:string;title:string}}|{status:'ambiguous';detail:string;candidates:{id:string;url:string;title:string}[]}|{status:'unavailable';detail:string};
export const DUPLICATE_IDENTITY_MESSAGE='An open draft or booked copy of this event already exists. Review that one instead of creating another.';
const SUPERSEDED_MESSAGE='Superseded: its source context changed before approval, so a fresh identical draft replaced it.';
/** Access-fenced refs (saved Calendar collections an explicit booking only needs access to) match by id; snapshot refs must match exactly. */
function sameSourceRefs(left:SourceRevisionRef[]|undefined,right:SourceRevisionRef[]|undefined){
 const key=(ref:SourceRevisionRef)=>ref.gmailProof?[ref.id,ref.gmailProof]:[ref.id,ref.fence==='access'?'access':ref.revision];
 return JSON.stringify((left||[]).map(key))===JSON.stringify((right||[]).map(key));
}
export {reservationRecordId} from './calendar-reservations';
type Row={id:string;data:string;created_at:number;updated_at:number};
const text=(v:unknown,name:string,max:number,empty=false)=>{if(typeof v!=='string'||v.length>max||!empty&&!v.trim()||v.includes('\0'))throw new ActionError(400,`Provide ${name} under ${max} characters.`);return v.trim();};
function only(input:Record<string,unknown>,keys:string[]){if(Object.keys(input).some(k=>!keys.includes(k)))throw new ActionError(400,'Unsupported action fields. Review the exact supported fields.');}
export function normalizeAction(value:unknown):ActionPayload{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new ActionError(400,'Choose an action.');
 const x=value as Record<string,unknown>;
 if(x.kind==='contact'){
  only(x,['kind','name','email']);
  try{return contactInput(x.name,x.email);}catch(error){throw new ActionError(400,error instanceof Error?error.message:'Provide one name and email.');}
 }
 if(x.kind==='gmail-label'){
  only(x,['kind','name']);const name=text(x.name,'a label name',225);
  if(/[\x00-\x1f\x7f]/.test(name))throw new ActionError(400,'Use a single-line Gmail label name.');
  return {kind:'gmail-label',name};
 }
 if(x.kind==='email'){
  only(x,['kind','to','subject','body']);const to=text(x.to,'one recipient email address',254),subject=text(x.subject,'a subject',200),body=text(x.body,'an email body',20000);
  if(!/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(to)||/[\r\n]/.test(subject))throw new ActionError(400,'Use one plain email address and a single-line subject.');
  return {kind:'email',to,subject,body};
 }
 if(x.kind==='calendar'){
  only(x,['kind','calendarId','title','start','end','timeZone','description','location','allDay','colorId','meet','literalLocation','visibility']);
  if(x.visibility!==undefined&&x.visibility!=='private')throw new ActionError(400,'Choose private or default event visibility.');
  const visibility=x.visibility==='private'?{visibility:'private' as const}:{};
  if(x.literalLocation!==undefined&&typeof x.literalLocation!=='boolean')throw new ActionError(400,'Choose whether the location is a venue name.');
  if(x.meet!==undefined&&typeof x.meet!=='boolean')throw new ActionError(400,'Choose whether to add a Google Meet link.');
  if(x.meet===true&&x.allDay===true)throw new ActionError(400,'A Google Meet link needs a timed event.');
  if(x.colorId!==undefined&&x.colorId!==null&&x.colorId!==''&&!isCalendarEventColorId(x.colorId))throw new ActionError(400,'Choose a supported Google Calendar event colour.');
  const color=isCalendarEventColorId(x.colorId)?{colorId:x.colorId}:{};
  const calendarId=text(x.calendarId,'a calendar ID',254),title=text(x.title??'','an event title',200,true),start=text(x.start,x.allDay===true?'a start date':'an ISO start date with offset',40),end=text(x.end,x.allDay===true?'an exclusive end date':'an ISO end date with offset',40),timeZone=text(x.timeZone,'an IANA time zone',80),description=text(x.description??'','a description',8000,true),givenLocation=text(x.location??'','a location',500,true);
  // The stored location is never rewritten here, so drafts and receipts saved earlier keep their exact payload and hash.
  // Placeholder words are dropped where a draft is built (draftLocation); the provider write sends the stored value exactly.
  const literal=x.literalLocation===true&&!!givenLocation&&isNoLocationWord(givenLocation),location=givenLocation,named=literal?{literalLocation:true as const}:{};
  if(x.allDay===true){
   const validDate=(value:string)=>{if(!/^\d{4}-\d\d-\d\d$/.test(value))return false;const parsed=new Date(`${value}T00:00:00.000Z`);return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};
   if(!validDate(start)||!validDate(end)||end<=start||(Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`))>31*86400000)throw new ActionError(400,'Use valid all-day dates with an exclusive end date after the start, within 31 days.');
   if(typeof x.timeZone!=='string'||!x.timeZone.trim())throw new ActionError(400,'Choose a valid IANA time zone.');
   try{new Intl.DateTimeFormat('en',{timeZone}).format();}catch{throw new ActionError(400,'Choose a valid IANA time zone.');}
   if(/[\r\n]/.test(calendarId))throw new ActionError(400,'Choose a valid calendar ID.');
   return {kind:'calendar',calendarId,title,start,end,timeZone,description,location,...named,allDay:true,...color,...visibility};
  }
  const explicit=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
  if(!explicit.test(start)||!explicit.test(end)||!Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end))||Date.parse(end)<=Date.parse(start)||Date.parse(end)-Date.parse(start)>31*86400000)throw new ActionError(400,'Use an end after the start, explicit UTC offsets, and a duration under 31 days.');
  try{new Intl.DateTimeFormat('en',{timeZone}).format();}catch{throw new ActionError(400,'Choose a valid IANA time zone.');}
  if(/[\r\n]/.test(calendarId))throw new ActionError(400,'Choose a valid calendar ID.');
  return {kind:'calendar',calendarId,title,start:new Date(start).toISOString(),end:new Date(end).toISOString(),timeZone,description,location,...named,...color,...visibility,...(x.meet===true?{meet:true as const}:{})};
 }
 if(x.kind==='calendar-update'){
  only(x,['kind','calendarId','eventId','title','timeZone','start','end','location','previous','literalLocation']);
  if(x.literalLocation!==undefined&&typeof x.literalLocation!=='boolean')throw new ActionError(400,'Choose whether the location is a venue name.');
  const calendarId=text(x.calendarId,'a calendar ID',254),eventId=text(x.eventId,'a calendar event ID',1024),title=text(x.title,'an event title',200),timeZone=text(x.timeZone,'an IANA time zone',80),start=text(x.start,'an ISO start date with offset',40),end=text(x.end,'an ISO end date with offset',40),givenLocation=text(x.location??'','a location',500,true),literal=x.literalLocation===true&&!!givenLocation&&isNoLocationWord(givenLocation),location=givenLocation;
  const previous=x.previous&&typeof x.previous==='object'&&!Array.isArray(x.previous)?x.previous as Record<string,unknown>:null;
  if(!previous)throw new ActionError(400,'A fresh calendar event snapshot is required.');
  const priorStart=text(previous.start,'the prior ISO start date with offset',40),priorEnd=text(previous.end,'the prior ISO end date with offset',40),priorLocation=text(previous.location??'','the prior location',500,true),etag=text(previous.etag,'the calendar event version',500),updated=text(previous.updated,'the calendar event update time',80);
  const explicit=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;
  if(!/^[A-Za-z0-9_-]{1,1024}$/.test(eventId)||/[\r\n]/.test(calendarId)||!explicit.test(start)||!explicit.test(end)||!explicit.test(priorStart)||!explicit.test(priorEnd)||![start,end,priorStart,priorEnd].every(value=>Number.isFinite(Date.parse(value)))||Date.parse(end)<=Date.parse(start)||Date.parse(priorEnd)<=Date.parse(priorStart)||Date.parse(end)-Date.parse(start)>31*86400000)throw new ActionError(400,'Use one current timed calendar event with valid explicit offsets.');
  try{new Intl.DateTimeFormat('en',{timeZone}).format();}catch{throw new ActionError(400,'Choose a valid IANA time zone.');}
  if((start===new Date(priorStart).toISOString()&&end===new Date(priorEnd).toISOString()&&location===priorLocation)||/[\r\n]/.test(etag)||/[\r\n]/.test(updated))throw new ActionError(400,'Choose at least one calendar event change.');
  return {kind:'calendar-update',calendarId,eventId,title,timeZone,start:new Date(start).toISOString(),end:new Date(end).toISOString(),location,...(literal?{literalLocation:true as const}:{}),previous:{start:new Date(priorStart).toISOString(),end:new Date(priorEnd).toISOString(),location:priorLocation,etag,updated}};
 }
 if(x.kind==='calendar-cancel'){
  only(x,['kind','eventId','title','timeZone','start','end','allDay','etag']);
  const {eventId,etag,timeZone,allDay}=x;
  const interval=typeof allDay==='boolean'?cancellationInterval(x.start,x.end,allDay):null;
  const title=text(x.title,'an event title',200);
  if(!calendarCancellationEventId(eventId)||!calendarCancellationTag(etag)||typeof allDay!=='boolean'||!interval||!validTimeZone(timeZone)||/[\x00-\x1f\x7f]/.test(title))throw new ActionError(400,'Choose one verified Calendar event to cancel.');
  return {kind:'calendar-cancel',eventId,title,timeZone,...interval,allDay,etag};
 }
 if(x.kind==='task'){
  only(x,['kind','taskListId','title','notes','due']);const taskListId=text(x.taskListId,'a Google Tasks list ID',1024),title=text(x.title,'a task title',200),notes=text(x.notes??'','task notes',8000,true),due=x.due===null?null:text(x.due,'a due date',10);
  if(/[\r\n]/.test(taskListId))throw new ActionError(400,'Choose a valid Google Tasks list.');
  if(due!==null){const parsed=/^\d{4}-\d\d-\d\d$/.test(due)?new Date(`${due}T00:00:00.000Z`):new Date(NaN);if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==due)throw new ActionError(400,'Use a valid due date in YYYY-MM-DD format.');}
  return {kind:'task',taskListId,title,notes,due};
 }
 if(x.kind==='notion'){
  only(x,['kind','pageId','text']);let pageId=text(x.pageId,'a Notion page ID or URL',300);
  if(/^https:\/\//.test(pageId)){let url:URL;try{url=new URL(pageId);}catch{throw new ActionError(400,'Use a Notion page ID or notion.so URL.');}if(!/(^|\.)notion\.so$/.test(url.hostname)||url.username||url.password)throw new ActionError(400,'Use a notion.so page URL.');pageId=(url.pathname.match(/[a-f0-9]{32}$/i)||url.pathname.match(/[a-f0-9-]{36}$/i)||[])[0]||'';}
  const hex=pageId.replace(/-/g,'');if(!/^[a-f0-9]{32}$/i.test(hex))throw new ActionError(400,'Choose the exact shared Notion page ID.');pageId=`${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`.toLowerCase();
  return {kind:'notion',pageId,text:text(x.text,'text to append',12000)};
 }
 throw new ActionError(400,'Choose email, calendar, task, or Notion.');
}
export async function actionHash(value:unknown){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');}
const provenanceGuard=`AND NOT EXISTS(SELECT 1 FROM json_each(?) ref LEFT JOIN records s ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id') WHERE s.id IS NULL OR json_extract(s.data,'$.status') NOT IN ('ready','stale') OR COALESCE(json_extract(s.data,'$.accessStatus'),'') IN ('revoked','denied','disconnected','forgotten') OR (json_extract(s.data,'$.expiresAt') IS NOT NULL AND json_extract(s.data,'$.expiresAt')<=?) OR (json_extract(ref.value,'$.expiresAt') IS NOT NULL AND json_extract(ref.value,'$.expiresAt')<=?) OR NOT ${sourceRevisionSql('s','ref.value',"json_extract(ref.value,'$.revision')",true)}) AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS(SELECT 1 FROM records m WHERE m.owner=? AND m.kind='memory' AND m.id=json_extract(ref.value,'$.id') AND m.updated_at=json_extract(ref.value,'$.updatedAt'))) AND NOT EXISTS(SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS(SELECT 1 FROM records w WHERE w.owner=? AND w.kind='wiki-page' AND w.id=json_extract(ref.value,'$.id') AND w.updated_at=json_extract(ref.value,'$.updatedAt')))`;
const INSPECTION_WINDOW_MS=10*60_000;
export function actionsStore(database:D1Database,deps:ActionDependencies){
 const now=deps.now||Date.now;
 const findRow=(owner:string,id:string)=>database.prepare("SELECT * FROM records WHERE owner=? AND kind='action' AND id=?").bind(owner,id).first<Row>();
 async function row(owner:string,id:string){const r=await findRow(owner,id);if(!r)throw new ActionError(404,'Action not found.');return r;}
 const record=(r:Row):ActionRecord=>({...JSON.parse(r.data),id:r.id,createdAt:r.created_at,updatedAt:r.updated_at});
 const siblingPolicy=activeCalendarSibling('sibling');
 const calendarSiblingRow=(owner:string,key:string,except='')=>database.prepare(`SELECT sibling.* FROM records sibling WHERE ${siblingPolicy} ORDER BY sibling.updated_at,sibling.rowid LIMIT 1`).bind(owner,except,key,key).first<Row>();
 /** Durable recalled-message lineage of a draft (validated, never trusted blindly). */
 const lineageOf=(a:ActionRecord):ContextMessageRef[]=>{const value=(a as ActionRecord&{contextMessageRefs?:unknown}).contextMessageRefs;return Array.isArray(value)?value.flatMap(ref=>ref&&typeof ref==='object'&&typeof (ref as ContextMessageRef).id==='string'&&typeof (ref as ContextMessageRef).conversationId==='string'?[{id:(ref as ContextMessageRef).id,conversationId:(ref as ContextMessageRef).conversationId}]:[]):[];};
 const guards=(a:ActionRecord,owner:string)=>[JSON.stringify(a.sourceRevisions||[]),owner,now(),now(),JSON.stringify(a.memoryRevisions||[]),owner,JSON.stringify(a.wikiRevisions||[]),owner];
 const contextReferences=(a:ActionRecord)=>{
  const extended=a as ActionRecord&{sourceIds?:unknown;memoryIds?:unknown;wikiIds?:unknown;outcomeIds?:unknown;taskCaptureId?:unknown};
  const ids=(value:unknown)=>Array.isArray(value)?value.filter((id):id is string=>typeof id==='string'):[];
  return [
   ...[...new Set([...ids(extended.sourceIds),...(a.sourceRevisions||[]).map(ref=>ref.id)])].map(id=>({kind:'source',id})),
   ...[...new Set([...ids(extended.memoryIds),...(a.memoryRevisions||[]).map(ref=>ref.id)])].map(id=>({kind:'memory',id})),
   ...[...new Set([...ids(extended.wikiIds),...(a.wikiRevisions||[]).map(ref=>ref.id)])].map(id=>({kind:'wiki-page',id})),
   ...ids(extended.outcomeIds).map(id=>({kind:'task-outcome',id})),
   ...(typeof extended.taskCaptureId==='string'?[{kind:'task-capture',id:extended.taskCaptureId}]:[]),
   ...(typeof a.conversationId==='string'?[{kind:'conversation',id:a.conversationId}]:[]),
   ...lineageOf(a).map(ref=>({kind:'message',id:ref.id})),
  ];
 };
 function connectionGuard(connection?:ActionConnection){return connection?.guards.map(()=>`AND EXISTS(SELECT 1 FROM keys WHERE key=? AND json_extract(value,?)=?)`).join(' ')||'';}
 function connectionValues(owner:string,c?:ActionConnection){return c?.guards.flatMap(g=>['settings:'+owner,g.path,g.value])||[];}
 async function bindLookupConnection(owner:string,a:ActionRecord,c:ActionConnection):Promise<ActionConnection>{
  const lookup=(a as ActionRecord&{lookupIdentity?:{field:string;hash:string}}).lookupIdentity;
  if(!lookup)return c;
  if(!['googleAccessToken','googleRefreshToken'].includes(lookup.field))throw new ActionError(409,'The calendar lookup connection is invalid. Prepare a fresh draft.');
  const current=await database.prepare('SELECT value FROM keys WHERE key=?').bind('settings:'+owner).first<{value:string}>();
  const settings=current?JSON.parse(current.value):{};
  const value=settings[lookup.field];
  if(!settings.googleAccessToken||typeof value!=='string'||await actionHash(value)!==lookup.hash)throw new ActionError(409,a.commitmentTask?'Your Google account changed. Draft the task again':'The Google account used to check this event changed. Prepare a fresh calendar draft.');
  return {...c,guards:[...c.guards,{path:'$.'+lookup.field,value},{path:'$.googleAccessToken',value:settings.googleAccessToken}]};
 }
 /** Current eligibility + exact evidence of the draft's learned memories (at their saved revisions). */
 async function memoryEvidence(owner:string,a:ActionRecord):Promise<EvidenceSnapshot[]>{return (await memoryEvidenceChain(owner,a)).snapshots;}
 /** The exact current learned-memory evidence chain of an action: every referenced memory
  * exists, is eligible, its evidence anchor/hash/quote/URL still match (raw snapshots for
  * an atomic compare, never stored), and — for a stored draft — still equals the durable
  * refs captured at creation. Throws 409 otherwise. */
 async function memoryEvidenceChain(owner:string,a:ActionRecord):Promise<{snapshots:EvidenceSnapshot[];refs:MemoryEvidenceRef[]}>{
  const changed=()=>new ActionError(409,'Memory evidence for this action changed. Review a fresh draft.');
  const revisions=a.memoryRevisions||[];if(!revisions.length)return {snapshots:[],refs:[]};
  const rows=(await database.prepare("SELECT id,data,updated_at FROM records WHERE owner=? AND kind='memory' AND id IN (SELECT value FROM json_each(?))").bind(owner,JSON.stringify(revisions.map(ref=>ref.id))).all<{id:string;data:string;updated_at:number}>()).results||[];
  const memories=rows.map(row=>({...JSON.parse(row.data),id:row.id,updatedAt:row.updated_at}));
  if(memories.length!==revisions.length||(await filterEligibleAutoMemories(owner,memories)).length!==memories.length)throw changed();
  // autoMemorySnapshots reports changed/unavailable evidence as a 409; any other failure is an
  // operational read error and must stay one (never misclassified as definite invalidity).
  let snapshots:EvidenceSnapshot[];try{snapshots=await autoMemorySnapshots(owner,memories);}catch(error){if((error as {status?:unknown})?.status===409)throw changed();throw error;}
  const refs=evidenceRefsOf(memories);
  const stored=(a as ActionRecord&{memoryEvidenceRefs?:unknown}).memoryEvidenceRefs;
  if(Array.isArray(stored)&&JSON.stringify(stored)!==JSON.stringify(refs))throw changed();
  return {snapshots,refs};
 }
 /** An unattempted draft's evidence state: definite invalidity (ActionError from the chain
  * check) is distinguished from operational uncertainty (a failed read), which must never
  * trigger destructive cleanup. */
 async function evidenceState(owner:string,a:ActionRecord):Promise<'intact'|'invalid'|'unknown'>{
  if(!['draft','approved'].includes(a.status)||!(a.memoryRevisions||[]).length)return 'intact';
  try{await memoryEvidenceChain(owner,a);return 'intact';}catch(error){return error instanceof ActionError?'invalid':'unknown';}
 }
 /** Return the exact snapshot and a predicate for the caller to validate its lineage in the same statement. */
 async function directCompletionEvidence(owner:string,conversationId:string,id:string,target:DirectActionTarget,payloadHash?:string){
  let saved:Row;
  try{saved=await row(owner,id);}catch(error){if(error instanceof ActionError&&error.status===404)return null;throw error;}
  const action=record(saved);
  const contract=directActionContract(target);
  if(action.payload?.kind!==contract.kind||action.conversationId!==conversationId||action.workflowRunId||action.inviteCommitment||action.whatsAppMeeting)return null;
  const hash=await actionHash(action.payload);
  if(payloadHash&&hash!==payloadHash)return null;
  const refs=contextReferences(action);
  const lineage=lineageOf(action);
  const forget=forgottenContextGuard(owner,refs);
  const sources=sourceContextGuard(owner,refs,now());
  const messages=contextMessagesGuard(owner,lineage);
  let snapshots:EvidenceSnapshot[];
  try{snapshots=await memoryEvidence(owner,action);}catch(error){if(error instanceof ActionError&&error.status===409)return null;throw error;}
  const evidence=evidenceGuard(owner,snapshots);
  const guard={
   sql: ` AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='action' AND id=? AND data=? AND updated_at=?
     ${provenanceGuard} ${forget.sql} ${sources.sql} ${messages.sql} ${evidence.sql})`,
   bindings:[owner,id,saved.data,saved.updated_at,...guards(action,owner),...forget.bindings,...sources.bindings,...messages.bindings,...evidence.bindings],
  };
  const receipt=action.receipt;
  const verified=action.status==='succeeded'&&!!action.executionId&&action.approval?.hash===hash
   &&!!action.target&&JSON.stringify(action.approval.target)===JSON.stringify(action.target)&&receipt?.verified===true
   &&receipt.provider===contract.provider&&!!receipt.externalId&&!!receipt.url
   &&(contract.verifyReceipt?.(action,receipt)??true);
  return {action,hash,verified,guard};
 }
 async function update(owner:string,old:Row,data:Record<string,unknown>,connection?:ActionConnection,consume=false,checkProvenance=true,turn?:TurnFence|null,extra?:{sql:string;bindings:(string|number)[]}){
  const a=record(old),updated=now(),refs=contextReferences(a),forgetGuard=checkProvenance?forgottenContextGuard(owner,refs):{sql:'',bindings:[]},sourceGuard=checkProvenance?sourceContextGuard(owner,refs,updated):{sql:'',bindings:[]};
  // Recalled chat messages the draft was derived from must still exist for every edit/approval/execution,
  // and learned memories must still be eligible with byte-identical evidence in the same statement.
  const lineage=checkProvenance?contextMessagesGuard(owner,lineageOf(a)):{sql:'',bindings:[]};
  const evidence=checkProvenance?evidenceGuard(owner,await memoryEvidence(owner,a)):{sql:'',bindings:[] as string[]};
  // A chat-turn initiated transition (e.g. cancel from a control reply) also requires the turn fence.
  const fence=turnFenceGuard(owner,turn);
  const result=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='action' AND id=? AND data=? ${checkProvenance?provenanceGuard:''} ${forgetGuard.sql} ${sourceGuard.sql}${lineage.sql}${evidence.sql}${fence.sql} ${connectionGuard(connection)} ${consume?"AND json_extract(data,'$.approval.expiresAt')>?":''}${extra?.sql??''}`).bind(JSON.stringify(data),updated,owner,old.id,old.data,...(checkProvenance?guards(a,owner):[]),...forgetGuard.bindings,...sourceGuard.bindings,...lineage.bindings,...evidence.bindings,...fence.bindings,...connectionValues(owner,connection),...(consume?[now()]:[]),...(extra?.bindings??[])).run();
  if(!result.meta.changes)throw new ActionError(409,'The action, connection, or source context changed. Review a fresh draft.');return record({...old,data:JSON.stringify(data),updated_at:updated});
 }
 function revision(a:ActionRecord,v:unknown){if(!Number.isInteger(v)||v!==a.revision)throw new ActionError(409,'This action changed. Reload it before reviewing.');}
 /** True when a still-unattempted sibling fails its own provenance/lineage guards and was cancelled as superseded. */
 async function supersedeStale(owner:string,sibling:Row){
  const a=record(sibling);
  if(!['draft','approved'].includes(a.status))return false;
  const refs=contextReferences(a),forget=forgottenContextGuard(owner,refs),source=sourceContextGuard(owner,refs,now()),lineage=contextMessagesGuard(owner,lineageOf(a)),evidence=evidenceGuard(owner,(await memoryEvidenceChain(owner,a)).snapshots);
  const valid=await database.prepare(`SELECT 1 FROM records WHERE owner=? AND kind='action' AND id=? ${provenanceGuard} ${forget.sql} ${source.sql}${lineage.sql}${evidence.sql}`).bind(owner,a.id,...guards(a,owner),...forget.bindings,...source.bindings,...lineage.bindings,...evidence.bindings).first();
  if(valid)return false;
  const data=JSON.parse(sibling.data) as Record<string,unknown>;delete data.approval;
  const cancelled=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='action' AND id=? AND data=? AND json_extract(data,'$.status') IN ('draft','approved')`).bind(JSON.stringify({...data,status:'cancelled',error:SUPERSEDED_MESSAGE,revision:a.revision+1}),now(),owner,a.id,sibling.data).run();
  return !!cancelled.meta.changes;
 }
 async function create(owner:string,payload:unknown,context:(Pick<ActionRecord,'conversationId'|'sourceRevisions'|'memoryRevisions'|'wikiRevisions'|'inviteCommitment'|'whatsAppMeeting'|'commitmentTask'|'workflowRunId'>&{idempotencyKey?:string;lookupConnectionGuard?:GoogleConnectionGuard;turn?:TurnFence|null;contextMessageRefs?:ContextMessageRef[];autoMemoryGuards?:{memoryId:string;kind:string;id:string;raw:string}[];availabilityCheck?:AvailabilityCheck;
  /** Owner-scoped canonical event identity: at most one active draft/booking per identity (checked in the same insert). */
  eventIdentity?:EventIdentity;evidenceRefs?:EvidenceRef[];
  /** A caller-owned atomic guard (e.g. a live workflow-run fence), checked in the same insert. */
  extraGuard?:{sql:string;bindings:(string|number)[]}})={}){
  const {idempotencyKey,lookupConnectionGuard,turn,contextMessageRefs,autoMemoryGuards,availabilityCheck,eventIdentity:suppliedIdentity,evidenceRefs,extraGuard:callerGuard,...recordContext}=context;
  const normalizedPayload=normalizeAction(payload);
  if(normalizedPayload.kind==='calendar-cancel'&&(!turn||!lookupConnectionGuard||!recordContext.conversationId))throw new ActionError(400,'Ask Oron in chat to check the event and prepare a cancellation.');
  // Every calendar create carries an owner-scoped canonical identity, so no entry point (API, workflow,
  // model-prepared or booking) can hold two active copies of one event. Evidence-backed callers supply theirs.
  const eventIdentity=suppliedIdentity??(normalizedPayload.kind==='calendar'?{...(await canonicalEventIdentity(owner,{title:normalizedPayload.title,start:normalizedPayload.start,end:normalizedPayload.end,calendarId:normalizedPayload.calendarId,calendars:[normalizedPayload.calendarId],allDay:normalizedPayload.allDay,timeZone:normalizedPayload.timeZone})),source:'payload' as const}:undefined);
  const identityGuard=eventIdentity?{sql:` AND NOT EXISTS (SELECT 1 FROM records sibling WHERE ${siblingPolicy})`,bindings:[owner,'',eventIdentity.key,eventIdentity.key] as (string|number)[]}:null;
  const extraGuard=identityGuard||callerGuard?{sql:`${callerGuard?.sql??''}${identityGuard?.sql??''}`,bindings:[...(callerGuard?.bindings??[]),...(identityGuard?.bindings??[])]}:undefined;
  // Learned-memory evidence read for this draft must be byte-identical at insert time
  // (checked only, never persisted: the raw snapshots stay out of action data).
  // Snapshots taken at model preparation (catch changes during preparation) AND the current
  // eligibility/exact evidence of every learned memory in memoryRevisions (so no caller can
  // omit them), compared in the insert itself. memoryRevisions stays as the durable ref that
  // approval/execution re-validate the same way.
  const chain=await memoryEvidenceChain(owner,{memoryRevisions:recordContext.memoryRevisions} as ActionRecord);
  const evidence=evidenceGuard(owner,[...(autoMemoryGuards||[]),...chain.snapshots]);
  // A stale conversation-turn worker cannot create a draft after losing its fence.
  const fence=turnFenceGuard(owner,turn);
  // Nor can a draft be derived from a recalled chat message deleted mid-generation.
  const lineage=contextMessagesGuard(owner,contextMessageRefs);
  const key=idempotencyKey===undefined?undefined:text(idempotencyKey,'an action idempotency key',200);
  if(key!==undefined&&!recordContext.conversationId)throw new ActionError(400,'A conversation ID is required for keyed action creation.');
  const normalized=normalizedPayload,data={payload:normalized,keyedCreate:key!==undefined,initialPayloadHash:await actionHash(normalized),...(lookupConnectionGuard?{lookupIdentity:{field:lookupConnectionGuard.field,hash:await actionHash(lookupConnectionGuard.value)}}:{}),status:'draft',revision:1,...recordContext,...(availabilityCheck?{availabilityCheck}:{}),...(eventIdentity?{eventIdentity}:{}),...(evidenceRefs?.length?{evidenceRefs}:{}),...(contextMessageRefs?.length?{contextMessageRefs:contextMessageRefs.map(ref=>({id:ref.id,conversationId:ref.conversationId}))}:{}),...(chain.refs.length?{memoryEvidenceRefs:chain.refs}:{}),sourceIds:recordContext.sourceRevisions?.map(x=>x.id)||[],memoryIds:recordContext.memoryRevisions?.map(x=>x.id)||[],wikiIds:recordContext.wikiRevisions?.map(x=>x.id)||[]},id=key===undefined?crypto.randomUUID():'action-'+await actionHash({owner,conversationId:recordContext.conversationId,key}),t=now();
  const refs=[...(data.sourceIds||[]).map(id=>({kind:'source',id})),...(data.memoryIds||[]).map(id=>({kind:'memory',id})),...(data.wikiIds||[]).map(id=>({kind:'wiki-page',id})),...(typeof data.conversationId==='string'?[{kind:'conversation',id:data.conversationId}]:[])];
  const forgetGuard=forgottenContextGuard(owner,refs),sourceGuard=sourceContextGuard(owner,refs,t);
  const connectionSql=lookupConnectionGuard?` AND EXISTS (SELECT 1 FROM keys WHERE key=? AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>'' AND json_extract(value,?)=?)`:'';
  const connectionBindings=lookupConnectionGuard?[`settings:${owner}`,'$.'+lookupConnectionGuard.field,lookupConnectionGuard.value]:[];
  if(identityGuard&&extraGuard)extraGuard.bindings[extraGuard.bindings.length-3]=id;
  const insertSql=`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'action',?,?,? WHERE 1=1 ${provenanceGuard} ${forgetGuard.sql} ${sourceGuard.sql}${connectionSql}${fence.sql}${lineage.sql}${evidence.sql}${extraGuard?.sql??''}${key===undefined?'':' ON CONFLICT(id) DO NOTHING'}`;
  const insert=()=>database.prepare(insertSql).bind(id,owner,JSON.stringify(data),t,t,...guards({...data,id,createdAt:t,updatedAt:t} as ActionRecord,owner),...forgetGuard.bindings,...sourceGuard.bindings,...connectionBindings,...fence.bindings,...lineage.bindings,...evidence.bindings,...(extraGuard?.bindings??[])).run();
  const created=await insert();
  if(created.meta.changes)return record({id,data:JSON.stringify(data),created_at:t,updated_at:t});
  // A same-key retry replays its own matching draft first; only a distinct active sibling is a duplicate.
  const existing=key===undefined?null:await database.prepare("SELECT * FROM records WHERE owner=? AND kind='action' AND id=?").bind(owner,id).first<Row>();
  if(!existing&&eventIdentity){
   const sibling=await calendarSiblingRow(owner,eventIdentity.key,id);
   // An unattempted sibling whose own provenance no longer holds can never be approved; it is superseded
   // (cancelled with the reason, same conditional-write discipline) and the fresh draft is inserted once more.
   if(sibling&&await supersedeStale(owner,sibling)){const retried=await insert();if(retried.meta.changes)return record({id,data:JSON.stringify(data),created_at:t,updated_at:t});}
   if(sibling)throw new ActionError(409,DUPLICATE_IDENTITY_MESSAGE);
  }
  if(key===undefined)throw new ActionError(409,'Source context changed. Prepare a fresh action draft.');
  if(!existing)throw new ActionError(409,'Source context changed. Prepare a fresh action draft.');
  const saved=record(existing);
  if(saved.conversationId!==recordContext.conversationId||JSON.stringify(saved.payload)!==JSON.stringify(normalized)||!sameSourceRefs(saved.sourceRevisions as SourceRevisionRef[]|undefined,recordContext.sourceRevisions as SourceRevisionRef[]|undefined)||JSON.stringify(saved.memoryRevisions||[])!==JSON.stringify(recordContext.memoryRevisions||[])||JSON.stringify(saved.wikiRevisions||[])!==JSON.stringify(recordContext.wikiRevisions||[]))throw new ActionError(409,'This deduplicated action key belongs to a different request.');
  if(saved.status==='cancelled')throw new ActionError(409,'This action was cancelled. Prepare a new action draft.');
  const existingRefs=contextReferences(saved),existingForgetGuard=forgottenContextGuard(owner,existingRefs),existingSourceGuard=sourceContextGuard(owner,existingRefs,now()),existingLineage=contextMessagesGuard(owner,lineageOf(saved)),existingEvidence=evidenceGuard(owner,(await memoryEvidenceChain(owner,saved)).snapshots);
  const validated=await database.prepare(`SELECT * FROM records WHERE owner=? AND kind='action' AND id=? ${provenanceGuard} ${existingForgetGuard.sql} ${existingSourceGuard.sql}${existingLineage.sql}${existingEvidence.sql}${connectionSql}`).bind(owner,id,...guards(saved,owner),...existingForgetGuard.bindings,...existingSourceGuard.bindings,...existingLineage.bindings,...existingEvidence.bindings,...connectionBindings).first<Row>();
  if(!validated)throw new ActionError(409,'Source context changed. Prepare a fresh action draft.');
  return record(validated);
 }
 /** Direct reads follow the same recalled-message lineage policy as listing: an
  * unattempted draft whose source message/chat is gone is removed and reported as
  * not found, so a surviving link can never fetch its derived payload. Attempted
  * actions keep their receipt history regardless. */
 async function get(owner:string,id:string){
  const r=await row(owner,id),a=record(r),lineage=lineageOf(a);
  if(!['draft','approved'].includes(a.status))return a;
  const guard=contextMessagesGuard(owner,lineage);
  // A failed lineage read throws (no cleanup); only a definite answer is acted on.
  const lineageOk=!lineage.length||!!await database.prepare(`SELECT 1 AS ok WHERE 1=1${guard.sql}`).bind(...guard.bindings).first();
  const evidence=lineageOk?await evidenceState(owner,a):'invalid';
  if(evidence==='intact')return a;
  // Unknown: fail closed — the draft is not shown, and nothing is deleted.
  if(evidence==='unknown')throw new ActionError(503,'This action could not be verified right now. Try again shortly.');
  // Definitely invalid: remove only the exact row that was checked (same data and revision),
  // and for lineage loss only while that lineage is still missing. A concurrent edit,
  // approval or execution changes the row, so a stale check can never delete it.
  const stillMissing=lineageOk?'':` AND NOT (1=1${guard.sql})`;
  const removed=await database.prepare(`DELETE FROM records WHERE owner=? AND kind='action' AND id=? AND data=? AND updated_at=? AND json_extract(data,'$.status') IN ('draft','approved')${stillMissing}`).bind(owner,id,r.data,r.updated_at,...(lineageOk?[]:guard.bindings)).run();
  if(removed.meta.changes)throw new ActionError(404,'Action not found.');
  const remaining=await database.prepare("SELECT * FROM records WHERE owner=? AND kind='action' AND id=?").bind(owner,id).first<Row>();
  if(remaining&&!['draft','approved'].includes(record(remaining).status))return record(remaining); // Attempted meanwhile: history is kept.
  // Changed concurrently: never expose the stale (invalid) payload; the caller re-reads.
  throw new ActionError(remaining?409:404,remaining?'This action changed. Reload it before reviewing.':'Action not found.');
 }
 /** Drafts derived from a recalled chat message that no longer exists are not offered;
  * attempted actions keep their receipt history regardless. */
 async function list(owner:string){const r=await database.prepare(`SELECT * FROM records a WHERE a.owner=? AND a.kind='action'
   AND NOT (json_extract(a.data,'$.status') IN ('draft','approved') AND EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(a.data,'$.contextMessageRefs'),'[]')) ref WHERE NOT EXISTS (SELECT 1 FROM records m JOIN records c ON c.owner=m.owner AND c.kind='conversation' AND c.id=json_extract(m.data,'$.conversationId') WHERE m.owner=a.owner AND m.kind='message' AND m.id=json_extract(ref.value,'$.id') AND json_extract(m.data,'$.conversationId')=json_extract(ref.value,'$.conversationId'))))
   ORDER BY a.updated_at DESC LIMIT 100`).bind(owner).all<Row>();
  // Unattempted drafts whose learned-memory evidence chain broke are not offered either.
  const actions=(r.results||[]).map(record);
  // Only drafts whose evidence is confirmed intact are offered; unknown is hidden, never deleted.
  const states=await Promise.all(actions.map(action=>evidenceState(owner,action)));
  return actions.filter((_,index)=>states[index]==='intact');}
 async function cancelledGeneration(owner:string,conversationId:string,payload:unknown){
  const normalized=normalizeAction(payload);
  const eligible=normalized.kind==='calendar'?`OR ${verifiedCalendarRemoval('booked')}`:'';
  const result=await database.prepare(`SELECT COUNT(*) AS count FROM records booked WHERE owner=? AND kind='action' AND json_extract(data,'$.conversationId')=? AND (json_extract(data,'$.status')='cancelled' ${eligible}) AND json_extract(data,'$.keyedCreate')=1 AND (json_extract(data,'$.initialPayloadHash')=? OR (json_extract(data,'$.initialPayloadHash') IS NULL AND json_extract(data,'$.payload')=json(?)))`).bind(owner,conversationId,await actionHash(normalized),JSON.stringify(normalized)).first<{count:number}>();
  return Number(result?.count)||0;
 }
 async function edit(owner:string,id:string,v:unknown,payload:unknown,expectedStatus?:'draft',turn?:TurnFence|null){
  const old=await row(owner,id),a=record(old);revision(a,v);
  if(expectedStatus&&a.status!==expectedStatus||!['draft','approved'].includes(a.status))throw new ActionError(409,'This action has already been attempted, reviewed or cancelled.');
  const data=JSON.parse(old.data);delete data.approval;delete data.target;delete data.targetConnectionHash;delete data.targetInspectedAt;delete data.targetPayloadHash;
  const next=normalizeAction(payload);
  if(a.payload.kind==='calendar-cancel'||next.kind==='calendar-cancel')throw new ActionError(409,'Ask Oron for a fresh cancellation review to change the event.');
  if(a.commitmentTask&&await actionHash(next)!==await actionHash(a.payload))throw new ActionError(409,'This task uses the saved commitment. Cancel it and draft a separate task to change the details.');
  if(a.whatsAppMeeting&&a.whatsAppMeeting.payloadHash!==await actionHash(next))throw new ActionError(409,'Ask Oron to check the WhatsApp meeting again before changing its details.');
  const check=a.availabilityCheck;
  if(check?.allowOverlap&&(next.kind!=='calendar'||next.allDay===true||check.allowOverlap.calendarId!==next.calendarId||check.allowOverlap.timeZone!==next.timeZone||check.start!==Date.parse(next.start)||check.end!==Date.parse(next.end))){
   data.availabilityCheck={...check,allowOverlap:undefined};
  }
  // An edited calendar payload is a different canonical event: recompute the identity (evidence UID no longer
  // vouches for changed details) and keep the one-active-copy rule inside the same conditional write.
  let extra:{sql:string;bindings:(string|number)[]}|undefined;
  if(next.kind==='calendar'){
   const previous=a.payload.kind==='calendar'?a.payload:null;
   const same=!!previous&&previous.title===next.title&&previous.start===next.start&&previous.end===next.end&&previous.calendarId===next.calendarId&&(previous.allDay===true)===(next.allDay===true);
   if(!same||!a.eventIdentity){
    const identity={...(await canonicalEventIdentity(owner,{title:next.title,start:next.start,end:next.end,calendarId:next.calendarId,calendars:a.eventIdentity?.calendars??[next.calendarId],allDay:next.allDay,timeZone:next.timeZone})),source:'payload' as const};
    data.eventIdentity=identity;delete data.evidenceRefs;
    extra={sql:` AND NOT EXISTS (SELECT 1 FROM records sibling WHERE ${siblingPolicy})`,bindings:[owner,id,identity.key,identity.key]};
   }
  }else{delete data.eventIdentity;delete data.evidenceRefs;}
  try{return await update(owner,old,{...data,payload:next,status:'draft',revision:a.revision+1},undefined,false,true,turn,extra);}
  catch(error){if(extra&&error instanceof ActionError&&await calendarSiblingRow(owner,String(extra.bindings[2]),id))throw new ActionError(409,DUPLICATE_IDENTITY_MESSAGE);throw error;}
 }
 /**
  * Verify the destination for review. Passive re-inspection of an unchanged draft
  * (same payload hash, exact target, connection fingerprint, inspection still fresh)
  * is a no-op that keeps revision, status, a still-current exact approval and the
  * original inspection timestamp, while every CAS/lineage/source/privacy guard is
  * still applied in the write. Anything changed, expired or missing re-verifies and
  * invalidates as before.
  */
 async function inspect(owner:string,id:string,v:unknown){
  const old=await row(owner,id),a=record(old);revision(a,v);
  if(!['draft','approved'].includes(a.status))throw new ActionError(409,'Verify an unattempted action draft.');
  const c=await bindLookupConnection(owner,a,await deps.connection(owner,a.payload));if(!c.target)throw new ActionError(409,'The destination could not be verified.');
  const data=JSON.parse(old.data) as Record<string,unknown>,payloadHash=await actionHash(a.payload),at=now();
  const sameTarget=!!a.target&&JSON.stringify(a.target)===JSON.stringify(c.target);
  const fresh=typeof data.targetInspectedAt==='number'&&at-data.targetInspectedAt<=INSPECTION_WINDOW_MS;
  const unchanged=sameTarget&&data.targetConnectionHash===c.fingerprint&&data.targetPayloadHash===payloadHash&&fresh;
  const approvalCurrent=a.status==='approved'&&!!a.approval&&a.approval.expiresAt>at&&a.approval.hash===payloadHash&&a.approval.connectionHash===c.fingerprint&&(a.approval.accountId===undefined||a.approval.accountId===c.accountId)&&JSON.stringify(a.approval.target)===JSON.stringify(c.target);
  if(unchanged&&(a.status==='draft'||approvalCurrent))return update(owner,old,data,c);
  delete data.approval;
  return update(owner,old,{...data,status:'draft',target:c.target,targetConnectionHash:c.fingerprint,targetInspectedAt:at,targetPayloadHash:payloadHash,revision:a.revision+1},c);
 }
 async function approve(owner:string,id:string,v:unknown){
  const old=await row(owner,id),a=record(old);revision(a,v);
  if(!['draft','approved'].includes(a.status))throw new ActionError(409,'This action can no longer be approved.');
  const payload=normalizeAction(a.payload),data=JSON.parse(old.data) as Record<string,unknown>,hash=await actionHash(payload),connection=await bindLookupConnection(owner,a,await deps.connection(owner,payload));
  // Review authorizes the inspected connection as well as the destination.
  // A credential/account change cannot silently become a fresh approval.
  if(connection.target||a.target){
   if(!connection.target||!a.target||JSON.stringify(a.target)!==JSON.stringify(connection.target)||data.targetConnectionHash!==connection.fingerprint||data.targetPayloadHash!==hash||typeof data.targetInspectedAt!=='number'||now()-data.targetInspectedAt>INSPECTION_WINDOW_MS)throw new ActionError(409,'Verify and review the exact destination again. The connected account or inspection changed.');
  }
  // Legacy drafts saved without an identity derive one from the exact payload here, so no row skips the duplicate
  // check or the reservation. An unreadable calendar fails closed for every create: the reservation only stops Oron
  // racing itself, never an imported or manual copy.
  const identity=a.eventIdentity??(payload.kind==='calendar'?{...(await canonicalEventIdentity(owner,{title:payload.title,start:payload.start,end:payload.end,calendarId:payload.calendarId,calendars:[payload.calendarId],allDay:payload.allDay,timeZone:payload.timeZone})),source:'payload' as const}:undefined);
  if(identity&&deps.recheckDuplicate&&payload.kind==='calendar'){
   const duplicate=await deps.recheckDuplicate(owner,payload,identity);
   if(duplicate.status==='unavailable')throw new ActionError(409,duplicate.detail);
   if(duplicate.status==='existing'){await update(owner,old,{...data,payload,status:'cancelled',approval:undefined,error:duplicate.detail,duplicateOf:duplicate.event,revision:a.revision+1},connection);throw new ActionError(409,duplicate.detail);}
   // A merely similar event is an unresolved match: the draft stays a draft, with the candidates recorded for review.
   if(duplicate.status==='ambiguous'){await update(owner,old,{...data,payload,status:'draft',approval:undefined,unresolvedMatches:duplicate.candidates,revision:a.revision+1},connection);throw new ActionError(409,duplicate.detail);}
  }
  return update(owner,old,{...data,...(identity?{eventIdentity:identity}:{}),payload,status:'approved',revision:a.revision+1,approval:{id:crypto.randomUUID(),hash,connectionHash:connection.fingerprint,accountId:connection.accountId,target:connection.target,expiresAt:now()+10*60000}},connection);
 }
 // Use the concrete list from approval for the provider write and any outcome readback.
 function providerPayload(payload:ActionPayload,approval:ActionRecord['approval']):ActionPayload{
  if(payload.kind!=='task')return payload;
  const listId=approval?.target?.id;
  if(!approval?.accountId||approval.target?.type!=='account'||!listId||listId==='@default'||(payload.taskListId!=='@default'&&payload.taskListId!==listId)){
   throw new ActionError(409,'The approved Google Tasks list could not be verified.');
  }
  return {...payload,taskListId:listId};
 }
 const reviewAuthorityGuard=(authority?:ActionReviewAuthority)=>authority&&({
  sql:authority.sql+' AND ? > ?',bindings:[...authority.bindings,authority.expiresAt,now()],
 });
 async function execute(owner:string,id:string,v:unknown,authority?:ActionReviewAuthority,surface?:'web'){
  const old=await row(owner,id),a=record(old),payload=normalizeAction(a.payload);revision(a,v);
  if(a.status!=='approved'||!a.approval||a.approval.expiresAt<=now()||a.approval.hash!==await actionHash(payload))throw new ActionError(409,'A current approval of this exact action is required.');
  const connection=await bindLookupConnection(owner,a,await deps.connection(owner,a.payload));if(connection.fingerprint!==a.approval.connectionHash||(a.approval.accountId!==undefined&&connection.accountId!==a.approval.accountId)||a.payload.kind==='task'&&!a.approval.accountId||JSON.stringify(connection.target)!==JSON.stringify(a.approval.target))throw new ActionError(409,'The connected account changed. Review and approve again.');
  const actionForProvider=providerPayload(payload,a.approval);
  // Duplicate recheck runs FIRST: an invite that appeared after approval is "already present", never a clash.
  let executionId=a.approval.id;
  const identity=a.eventIdentity??(payload.kind==='calendar'?{...(await canonicalEventIdentity(owner,{title:payload.title,start:payload.start,end:payload.end,calendarId:payload.calendarId,calendars:[payload.calendarId],allDay:payload.allDay,timeZone:payload.timeZone})),source:'payload' as const}:undefined);
  if(identity&&payload.kind==='calendar'&&deps.recheckDuplicate){
   const duplicate=await deps.recheckDuplicate(owner,payload,identity);
   if(duplicate.status==='unavailable')throw new ActionError(409,duplicate.detail);
   if(duplicate.status==='existing'){await update(owner,old,{...JSON.parse(old.data),status:'cancelled',approval:undefined,error:duplicate.detail,duplicateOf:duplicate.event,revision:a.revision+1},connection,true,true,undefined,reviewAuthorityGuard(authority));return get(owner,id);}
   if(duplicate.status==='ambiguous')throw new ActionError(409,duplicate.detail);
  }
  // An availability-backed booking re-reads its current exact interval right before the
  // write. Busy now: the attempt fails with no provider call. Unreadable: nothing is claimed or sent.
  if(a.availabilityCheck&&deps.recheckAvailability&&payload.kind==='calendar'){
   const recheck=await deps.recheckAvailability(owner,payload,a.availabilityCheck);
   if(recheck.status==='unavailable')throw new ActionError(409,recheck.detail);
   if(recheck.status==='busy'){await update(owner,old,{...JSON.parse(old.data),status:'failed',approval:undefined,calendarBusyBeforeClaim:true,error:recheck.detail,revision:a.revision+1},connection,true,true,undefined,reviewAuthorityGuard(authority));return get(owner,id);}
  }
  const executionGuard=await deps.executionGuard?.(owner,a);
  const calendarGuard=identity&&payload.kind==='calendar'?calendarReservationGuard(owner,identity.key,id,a.revision):undefined;
  // Evidence-backed events: a live duplicate recheck, then the owner-scoped atomic reservation.
  // The reservation row (one per owner + canonical identity) is the cross-action race guard;
  // it binds the exact approved payload hash, target calendar and connection identity.
  if(identity&&payload.kind==='calendar'){
   const claim=await reserveCalendarIdentity(database,owner,{identityKey:identity.key,source:identity.source,actionId:id,approvalRevision:a.revision,payloadHash:a.approval.hash,calendarId:payload.calendarId,connectionHash:a.approval.connectionHash,accountId:a.approval.accountId,createdAt:now()});
   if(claim.status==='held'){await update(owner,old,{...JSON.parse(old.data),status:'failed',approval:undefined,error:CALENDAR_RESERVATION_HELD_MESSAGE,revision:a.revision+1},connection,true,true,undefined,reviewAuthorityGuard(authority));return get(owner,id);}
   if(claim.status!=='claimed')throw new ActionError(409,'This event’s reservation belongs to a different approved payload or connection. Review a fresh draft.');
   executionId=claim.executionId;
  }
  // Google requests per address book run sequentially. Distinct drafts for the same identity
  // stay fenced during uncertain execution and while Google's search index catches up.
  const contactKeys=payload.kind==='contact'?{contactNameKey:payload.name.normalize('NFKC').toLowerCase(),contactEmailKey:payload.email.toLowerCase()} : undefined;
  const contactGuard=contactKeys?{sql:` AND NOT EXISTS (SELECT 1 FROM records peer WHERE peer.owner=? AND peer.kind='action' AND peer.id<>? AND json_extract(peer.data,'$.payload.kind')='contact' AND json_extract(peer.data,'$.approval.accountId')=? AND (
    (json_extract(peer.data,'$.status')='executing' AND json_extract(peer.data,'$.executionStartedAt')>?) OR
    ((json_extract(peer.data,'$.status') IN ('unknown','executing') OR (json_extract(peer.data,'$.status')='succeeded' AND peer.updated_at>?)) AND
      (json_extract(peer.data,'$.contactNameKey')=? OR json_extract(peer.data,'$.contactEmailKey')=?))))`,
    bindings:[owner,id,connection.accountId??'',now()-120_000,now()-600_000,contactKeys.contactNameKey,contactKeys.contactEmailKey]}:undefined;
  const reviewGuard=reviewAuthorityGuard(authority);
  await update(owner,old,{...JSON.parse(old.data),...contactKeys,status:'executing',executionId,executionStartedAt:now(),executionSurface:surface,revision:a.revision+1},connection,true,true,undefined,{sql:(contactGuard?.sql??'')+(executionGuard?.sql??'')+(calendarGuard?.sql??'')+(reviewGuard?.sql??''),bindings:[...(contactGuard?.bindings??[]),...(executionGuard?.bindings??[]),...(calendarGuard?.bindings??[]),...(reviewGuard?.bindings??[])]}).catch(async error=>{
   if(calendarGuard&&identity&&error instanceof ActionError)await releaseUnclaimedCalendarIdentity(database,owner,identity.key,id,a.revision);
   if(contactGuard && !await database.prepare('SELECT 1 AS available WHERE 1=1'+contactGuard.sql).bind(...contactGuard.bindings).first()){
    throw new ActionError(409,'Another contact creation is in progress, or a matching name or email was already submitted. Check its status before trying again.');
   }
   throw error;
  });
  // Commit the one-use authorization before sending. A crash leaves executing,
  // which is reconciliation-only; no route can silently send it a second time.
  let receipt:ActionProviderReceipt|undefined,error:string|undefined,status:ActionRecord['status']='unknown';
  try{receipt=await deps.execute(owner,actionForProvider,executionId,connection);status=receipt.verified?'succeeded':'unknown';if(!receipt.verified)error='The provider response needs read-back verification. Reconcile without resending.';}catch(e){const failure=e as {outcome?:string;message?:string};status=failure.outcome==='failed'?'failed':'unknown';error=failure.outcome?'The provider '+(status==='failed'?'rejected this action. Check connection permissions and review a new draft.':'outcome could not be verified. Reconcile before taking any further action.'):'The result is uncertain. Reconcile; this action will not be sent again.';}
  // An inconclusive readback may already have moved this same attempt to unknown.
  // Merge into its latest revision while leaving any verified result from a parallel check intact.
  const receiptData=receipt?"json_set(data,'$.receipt',json(?))":status==='failed'?"json_remove(data,'$.receipt')":'data';
  const finalize=database.prepare(`UPDATE records SET data=json_set(json_patch(${receiptData},?),'$.revision',json_extract(data,'$.revision')+1),updated_at=?
    WHERE owner=? AND kind='action' AND id=? AND json_extract(data,'$.executionId')=? AND json_extract(data,'$.status') IN ('executing','unknown')`)
   .bind(...(receipt?[JSON.stringify(receipt)]:[]),JSON.stringify({status,error:error??null}),now(),owner,id,executionId);
  if(status==='failed'&&identity&&payload.kind==='calendar'){
   // Release the reservation in the same transaction, only if this exact attempt settled as failed.
   const release=database.prepare(`DELETE FROM records WHERE owner=? AND kind='calendar-reservation' AND id=?
     AND json_extract(data,'$.actionId')=? AND (json_extract(data,'$.executionId') IS NULL OR json_extract(data,'$.executionId')=?)
     AND EXISTS (SELECT 1 FROM records attempt WHERE attempt.owner=? AND attempt.kind='action' AND attempt.id=?
       AND json_extract(attempt.data,'$.executionId')=? AND json_extract(attempt.data,'$.status')='failed')`)
    .bind(owner,reservationRecordId(owner,identity.key),id,executionId,owner,id,executionId);
   await database.batch([finalize,release]);
  }else await finalize.run();
  return get(owner,id);
 }
 async function confirmAndExecute(owner:string,id:string,v:unknown,authority?:ActionReviewAuthority,surface?:'web'){
  const old=await row(owner,id),a=record(old);
  // A repeated chat click after completion is read-only and returns the saved proof.
  if(a.status==='succeeded'&&a.receipt?.verified)return a;
  revision(a,v);
  if(!['draft','approved'].includes(a.status))throw new ActionError(409,'This action has already been attempted. Check its saved receipt or reconcile the outcome.');
  const payload=normalizeAction(a.payload),data=JSON.parse(old.data) as Record<string,unknown>;
  if(!a.target||typeof data.targetInspectedAt!=='number'||now()-data.targetInspectedAt>INSPECTION_WINDOW_MS||data.targetPayloadHash!==await actionHash(payload))throw new ActionError(409,'Inspect this exact action again before confirming it.');
  const connection=await bindLookupConnection(owner,a,await deps.connection(owner,payload));
  if(!connection.target||JSON.stringify(connection.target)!==JSON.stringify(a.target)||data.targetConnectionHash!==connection.fingerprint)throw new ActionError(409,'The verified destination or connected account changed. Review this action again.');
  let approved:ActionRecord;
  if(a.status==='draft'){
   const next={...data,payload,status:'approved',revision:a.revision+1,approval:{id:crypto.randomUUID(),hash:await actionHash(payload),connectionHash:connection.fingerprint,accountId:connection.accountId,target:connection.target,expiresAt:now()+10*60_000}};
   approved=await update(owner,old,next,connection,false,true,undefined,reviewAuthorityGuard(authority));
  }else{
   if(!a.approval||a.approval.expiresAt<=now()||a.approval.hash!==await actionHash(payload)||a.approval.connectionHash!==connection.fingerprint||(a.approval.accountId!==undefined&&a.approval.accountId!==connection.accountId)||payload.kind==='task'&&!a.approval.accountId||JSON.stringify(a.approval.target)!==JSON.stringify(connection.target))throw new ActionError(409,'The approval expired or the connected account changed. Review this action again.');
   approved=a;
  }
  return execute(owner,id,approved.revision,authority,surface);
 }
 async function reconcile(owner:string,id:string,externalId?:unknown){
  const old=await row(owner,id),a=record(old);
  if(!['executing','unknown'].includes(a.status)||!a.executionId)return a;
  const actionForProvider=providerPayload(a.payload,a.approval);
  const connection=await deps.connection(owner,actionForProvider);
  const accountMatches=a.approval?.accountId===undefined||connection.accountId===a.approval.accountId;
  const sameTarget=!!connection.target&&connection.target.type===a.approval?.target?.type&&connection.target.id===a.approval?.target?.id;
  if(!accountMatches||(!sameTarget&&(a.payload.kind==='task'||connection.fingerprint!==a.approval?.connectionHash))){
   throw new ActionError(409,'Reconnect the same account before checking this outcome.');
  }
  let receipt:ActionProviderReceipt|null=null,candidate=a.receipt;
  const manual=externalId!==undefined;
  if(manual){
   if(a.payload.kind!=='email'||typeof externalId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(externalId))throw new ActionError(400,'Use the exact Gmail message ID for this email.');
   candidate={provider:'gmail',externalId,url:'https://mail.google.com/mail/u/0/#all/'+encodeURIComponent(externalId),verified:false,detail:'Owner supplied message ID for read-only reconciliation.'};
  }
  const executionStartedAt=a.executionStartedAt||Math.max(a.createdAt,a.updatedAt-60000);
  try{receipt=await deps.reconcile(owner,actionForProvider,a.executionId,connection,{receipt:candidate,notBefore:executionStartedAt,manual});}
  catch{throw new ActionError(502,'The provider could not be checked. This action was not resent.');}
  if(receipt?.verified){
   // A parallel read or write response may have advanced the revision of this same attempt.
   // Merge verified proof into the current unresolved row under the checked connection.
   const settled=await database.prepare(`UPDATE records SET data=json_set(json_remove(data,'$.error'),
     '$.executionStartedAt',COALESCE(NULLIF(json_extract(data,'$.executionStartedAt'),0),?),
     '$.status','succeeded','$.receipt',json(?),'$.revision',json_extract(data,'$.revision')+1),updated_at=?
     WHERE owner=? AND kind='action' AND id=? AND json_extract(data,'$.executionId')=?
       AND json_extract(data,'$.status') IN ('executing','unknown') ${connectionGuard(connection)}
     RETURNING id,data,created_at,updated_at`)
    .bind(executionStartedAt,JSON.stringify(receipt),now(),owner,id,a.executionId,...connectionValues(owner,connection)).first<Row>();
   const winner=settled??await findRow(owner,id);
   if(winner){
    const saved=record(winner);
    if(saved.executionId===a.executionId&&saved.status==='succeeded'&&saved.receipt?.verified)return saved;
   }
   throw new ActionError(409,'The action, connection, or source context changed. Review a fresh draft.');
  }
  const data={...JSON.parse(old.data),executionStartedAt,status:'unknown',receipt:receipt||a.receipt,error:'No verified result was found. This action will not be resent automatically.',revision:a.revision+1};
  return update(owner,old,data,connection,false,false);
 }
 async function cancel(owner:string,id:string,turn?:TurnFence|null,expectedRevision?:number){
  const old=await row(owner,id),a=record(old);
  if(expectedRevision!==undefined)revision(a,expectedRevision);
  if(!['draft','approved'].includes(a.status))throw new ActionError(409,'Attempted actions retain their receipt history.');
  return update(owner,old,{...JSON.parse(old.data),status:'cancelled',approval:undefined,revision:a.revision+1},undefined,false,false,turn);
 }
 async function findActiveCalendarSibling(owner:string,key:string){
  const sibling=await calendarSiblingRow(owner,key);
  if(!sibling)return null;
  try{return await get(owner,sibling.id);}
  catch(error){if(error instanceof ActionError&&[404,409,503].includes(error.status))return null;throw error;}
 }
 return {create,get,list,cancelledGeneration,edit,inspect,approve,execute,confirmAndExecute,reconcile,cancel,directCompletionEvidence,findActiveCalendarSibling};
}
