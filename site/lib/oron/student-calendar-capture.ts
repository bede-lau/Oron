import {noticeDraft,noticeAction} from './student-notice-commitment';
import type {CommitmentFields} from './student-commitment-capture';
import {claimStudentModelSlot} from './student-model-quota';
import {normalizeAction} from './actions-store';
import type {CalendarAction} from './action-types';
import {extractAttachmentEvent} from './attachment-calendar';
import {chatAttachmentMimeType,validateChatAttachments,validateChatAttachmentBytes} from './attachment-types';
import {calendarLines,calendarText,calendarTimestamp} from './calendar-file';
import {HttpError} from './auth';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentCaptureGrantEnabled,studentGmailContentEnabled,studentGrantCurrent,studentMutationGuard,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';
import {studentReadBinding} from './student-google-calendar';
import {localDateTime,validTimeZone} from './schedule-time';
import {readPublicEventSnapshot} from './calendar-event-link';
import {studentPublicEventUrl} from './student-public-event-url';
import {openStudentGmailCalendarProof,verifyStudentGmailCalendarProof} from './student-gmail-content';

export type CaptureFields={title:string;start:string;end:string;timeZone:string;location:string;allDay:boolean};
type GmailBinding={version:string;metadataVersion:string};
type CaptureSource={name:string;fingerprint:string;sheet?:string;row?:number;url?:string;checkedAt?:number;provider?:'gmail'};
export type WorkbookInspection={kind:'workbook';source:CaptureSource;expires:number;token:string;rows:{sheet:string;row:number;title:string;start:string;end:string;token:string}[]};
export type CapturePreview={commitmentDraft?:CommitmentFields;draft?:Partial<CaptureFields>;fields:CaptureFields|null;question:string|null;source:CaptureSource;expires:number;token:string;canCorrect:boolean};
type DeadlineTicket={kind:'deadline-inspection'|'deadline-row'|'deadline-review';revision:string;expires:number;source:CaptureSource;due?:string;title?:string;reviewId?:string;rows?:{id:string;sheet:string;row:number;source:{name:string;fingerprint:string;sheet:string;row:number};fields:Awaited<ReturnType<typeof import('./student-study-goals').reviewStudyGoal>>['fields'];nextDueAt:number}[]};
export type NoticeTicket=Ticket;
type Ticket=Omit<CapturePreview,'token'|'canCorrect'|'commitmentDraft'>&{kind?:'inspection'|'row';selectionRevision?:string;revision:string;eventId:string;stamp:number;readable:boolean;gmail?:GmailBinding};
const types=new Map([['image/jpeg','jpg'],['image/png','png'],['application/pdf','pdf'],['text/plain','txt'],['text/csv','csv']]);
const currentKey=(g:StudentGrant)=>'student-calendar-capture-review:'+g.scope;
const aad=(g:StudentGrant)=>JSON.stringify(['student-calendar-file',g.scope,g.generation,...(g.invitation?[g.invitation]:[])]);
const stale=()=>new HttpError(409,'This review expired or changed. Select the attachment again.');
async function permitted(g:StudentGrant){
 if(!studentCaptureGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student calendar capture unavailable.');
}
async function marker(g:StudentGrant,previous:string|null,next:string,unlessSavedId?:string){
 const guard=studentMutationGuard(g);
 if(!studentCaptureGrantEnabled(g))throw stale();
 const result=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${unlessSavedId?' AND NOT EXISTS (SELECT 1 FROM records WHERE id=?)':''}${guard.sql} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
  .bind(currentKey(g),next,Date.now(),currentKey(g),previous,...(unlessSavedId?[unlessSavedId]:[]),...guard.bindings).run();
 if(!result.meta.changes)throw stale();
}
async function claimCaptureQuota(g:StudentGrant,now:number){
 if(!await claimStudentModelSlot('student-calendar-limit:'+g.scope,now,studentMutationGuard(g)))throw new HttpError(429,'Extraction is unavailable or the eight-per-quarter-hour limit was reached.');
}
function fieldsOf(input:Data):CaptureFields{
 if(typeof input?.title!=='string'||!input.title.trim()||typeof input.allDay!=='boolean'||typeof input.location!=='string')throw new HttpError(400,'Enter an event title and choose timed or all-day.');
 for(const value of [input.title,input.location])if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))throw new HttpError(400,'Remove control characters from the event.');
 if(!input.allDay){
  for(const stamp of [input.start,input.end]){
   if(typeof stamp!=='string'||!/^\d{4}-\d\d-\d\dT/.test(stamp)||!Number.isFinite(Date.parse(stamp)))throw new HttpError(400,'Use a timed start and end with explicit UTC offsets.');
   const date=stamp.slice(0,10),utc=Date.parse(date+'T00:00:00Z');
   if(!Number.isFinite(utc)||new Date(utc).toISOString().slice(0,10)!==date||/T24:/.test(stamp)||new Date(stamp).getUTCMilliseconds()!==0)throw new HttpError(400,'Choose valid dates and times.');
  }
 }
 try{
  const action=normalizeAction({kind:'calendar',calendarId:'primary',title:input.title,start:input.start,end:input.end,
   timeZone:input.allDay?'UTC':input.timeZone,allDay:input.allDay,location:input.location,description:''}) as CalendarAction;
  return {title:action.title,start:action.start,end:action.end,timeZone:action.timeZone,allDay:!!action.allDay,location:action.location};
 }catch{throw new HttpError(400,'Check the title, time zone and event dates. The end must follow the start within 31 days. All-day end dates are exclusive.');}
}
async function preview(g:StudentGrant,ticket:Ticket):Promise<CapturePreview>{
 const commitmentDraft=noticeDraft(g,ticket);
 const {fields,question,source,expires,draft}=ticket;return {...(commitmentDraft?{commitmentDraft}:{}),fields,question,source,expires,...(draft?{draft}:{}),canCorrect:ticket.readable,token:await seal(JSON.stringify(ticket),aad(g))};
}
async function current(g:StudentGrant,token:unknown){
 await permitted(g);
 let t:Ticket;
 try{if(typeof token!=='string'||token.length>15_000)throw stale();t=JSON.parse(await unseal(token,aad(g)));}catch{throw stale();}
 const active=await keyGet(currentKey(g));
 if(typeof t.kind==='string'&&t.kind.startsWith('deadline-'))throw stale();
 if(t.expires<=Date.now()||active!==t.revision&&!(t.kind==='row'&&t.selectionRevision===active))throw stale();
 if(t.gmail){
  if(!studentGmailContentEnabled(g.actor)||!studentCaptureGrantEnabled(g))throw stale();
  const [content,metadata]=await Promise.all([
   studentReadBinding({...g,readService:'gmail-content'},t.gmail.version),
   studentReadBinding({...g,readService:'gmail'},t.gmail.metadataVersion),
  ]);
  if(content.sub!==metadata.sub)throw stale();
 }
 return t;
}

function exactGmailEvent(body:string,timeNow:number,subject:string):{fields:CaptureFields|null;question:string|null;draft?:Partial<CaptureFields>}{
 const question='Check the event details. A complete event needs a title, date, start and end time, and an explicit time zone.';
 const candidate=subject.trim();
 const draft=candidate&&candidate!=='(No subject)'&&candidate.length<=200&&!/[\u0000-\u001f\u007f]/u.test(candidate)?{title:candidate}:undefined;
 if(body.length>12000||new TextEncoder().encode(body).byteLength>24000)return {fields:null,question,...(draft?{draft}:{})};
 const lines=body.replace(/\r\n?/g,'\n').trim().split('\n').map(line=>line.trim());
 if(lines.length<3||lines.length>4)return {fields:null,question,...(draft?{draft}:{})};
 const title=/^Title: ([^\n]{1,200})$/u.exec(lines[0]);
 const date=/^Date: (\d{4}-\d\d-\d\d)$/u.exec(lines[1]);
 const time=/^Time: ((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d) ([A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+|UTC|GMT)$/u.exec(lines[2]);
 const location=lines[3]===undefined?'':(/^Location: ([^\n]{0,300})$/u.exec(lines[3])?.[1]??null);
 if(!title||!date||!time||location===null||/[\u0000-\u001f\u007f]/u.test(title[1]+(location??'')))return {fields:null,question,...(draft?{draft}:{})};
 const [,startTime,endTime,zone]=time;
 if(!validTimeZone(zone))return {fields:null,question,...(draft?{draft}:{})};
 const stamp=Date.parse(date[1]+'T12:00:00Z');
 if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date[1])return {fields:null,question,...(draft?{draft}:{})};
 const instant=(clock:string)=>{
  const [year,month,day]=date[1].split('-').map(Number),[hour,minute]=clock.split(':').map(Number),naive=Date.UTC(year,month-1,day,hour,minute);
  const candidates=new Set<number>();
  for(const sample of [naive-172800000,naive,naive+172800000]){
   const local=localDateTime(sample,zone),[y,m,d]=local.date.split('-').map(Number),[h,min]=local.time.split(':').map(Number);
   const offset=Date.UTC(y,m-1,d,h,min)-sample,candidate=naive-offset,check=localDateTime(candidate,zone);
   if(check.date===date[1]&&check.time===clock)candidates.add(candidate);
  }
  return candidates.size===1?new Date([...candidates][0]).toISOString():null;
 };
 const start=instant(startTime),end=instant(endTime);
 if(!start||!end||Date.parse(start)<=timeNow||Date.parse(end)<=Date.parse(start))return {fields:null,question,...(draft?{draft}:{})};
 return {fields:{title:title[1].trim(),start,end,timeZone:zone,location:location.trim(),allDay:false},question:null};
}

async function captureGmailMessage(g:StudentGrant,input:Data):Promise<CapturePreview>{
 await permitted(g);
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['operation','calendarProof'].includes(key))||input.operation!=='captureGmailMessage')throw new HttpError(400,'Use the selected Gmail message capture control.');
 if(!studentGmailContentEnabled(g.actor))throw stale();
 const previous=await keyGet(currentKey(g)),claims=await openStudentGmailCalendarProof(g,input.calendarProof),now=Date.now();
 await claimCaptureQuota(g,now);
 const verified=await verifyStudentGmailCalendarProof(g,claims);
 await permitted(g);
 const expires=Math.min(now+15*60_000,verified.expires);
 if(expires<=now)throw stale();
 const revision=crypto.randomUUID();await marker(g,previous,revision);
 const parsed=exactGmailEvent(verified.body,now,verified.header.subject);
 let fields:CaptureFields|null=parsed.fields;
 if(fields){try{fields=fieldsOf({...fields,allDay:false});}catch{fields=null;}}
 const source:CaptureSource={name:`Gmail message · ${verified.header.subject}`.slice(0,520),fingerprint:verified.digest,provider:'gmail'};
 const gmail={version:verified.version,metadataVersion:verified.metadataVersion};
 const ticket:Ticket={revision,eventId:crypto.randomUUID(),stamp:now,expires,source,fields,question:fields?null:parsed.question??'Check the proposed event details before saving.',readable:true,gmail,...(fields?{}:parsed.draft?{draft:parsed.draft}:{})};
 const result=await preview(g,ticket);
 await permitted(g);await current(g,result.token);
 return result;
}
export async function extractStudentCalendar(g:StudentGrant,form:FormData){
 await permitted(g);
 const upload=form.get('file');
 if(!(upload instanceof File)||form.getAll('file').length!==1||form.getAll('consent').length!==1)throw new HttpError(400,'Choose one file and confirm extraction.');
 const mime=chatAttachmentMimeType(upload.name,upload.type);
 const xlsx=mime==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
 const deadline=xlsx&&form.get('consent')==='inspect-deadlines';
 if(form.get('consent')!==(xlsx?(deadline?'inspect-deadlines':'inspect-workbook'):'extract'))throw new HttpError(400,'Confirm the selected file and how it will be read.');
 if(!mime||(!xlsx&&!types.has(mime)))throw new HttpError(415,'Choose a PDF, PNG, JPEG, plain-text, CSV or .xlsx file.');
 if(xlsx&&!/\.xlsx$/i.test(upload.name))throw new HttpError(400,'Choose one .xlsx workbook.');
 if(xlsx&&upload.size>1024*1024)throw new HttpError(413,'Choose one .xlsx workbook of up to 1 MiB.');
 const previous=await keyGet(currentKey(g));
 const bytes=new Uint8Array(await upload.arrayBuffer());
 try{validateChatAttachments([upload]);validateChatAttachmentBytes(mime,bytes);}catch(e){throw new HttpError(400,e instanceof Error?e.message:'Invalid attachment.');}
 if(mime.startsWith('text/')&&bytes[0]===0x50&&bytes[1]===0x4b&&[3,5,7].includes(bytes[2])&&bytes[3]===bytes[2]+1)throw new HttpError(415,'Select the original .xlsx file to inspect its rows.');
 if(mime.startsWith('text/')&&Array.from(new TextDecoder().decode(bytes)).length>24_000)throw new HttpError(413,'Use text or CSV with at most 24,000 characters.');
 const now=Date.now(),expires=now+15*60_000,revision=crypto.randomUUID();
 await claimCaptureQuota(g,now);
 await marker(g,previous,revision);
 const bytesHash=await crypto.subtle.digest('SHA-256',bytes),fingerprint=Array.from(new Uint8Array(bytesHash),v=>v.toString(16).padStart(2,'0')).join('');
 await permitted(g);
 if(xlsx){
  const {workbookRows,eventRowFields}=await import('./calendar-workbook-rows');
  const source={name:upload.name,fingerprint};
  if(deadline){
   if(!studentStudyGrantEnabled(g))throw new HttpError(404,'Student study goals unavailable.');
   const rows=await workbookRows(bytes,'deadline');
   const base:DeadlineTicket={kind:'deadline-inspection',revision,expires,source};
   const output={kind:'deadlines' as const,source,expires,token:await seal(JSON.stringify(base),aad(g)),rows:await Promise.all(rows.map(async row=>({sheet:row.sheet,row:row.row,title:row.title,due:row.due,token:await seal(JSON.stringify({...base,kind:'deadline-row',source:{...source,sheet:row.sheet,row:row.row},title:row.title,due:row.due}),aad(g))})))};
   await permitted(g);if(!studentStudyGrantEnabled(g)||Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();
   return output;
  }
  const rows=await workbookRows(bytes);
  const base:Ticket={kind:'inspection',revision,eventId:crypto.randomUUID(),stamp:now,expires,source,fields:null,question:null,readable:false};
  const result:WorkbookInspection={kind:'workbook',source,expires,token:await seal(JSON.stringify(base),aad(g)),rows:[]};
  for(const row of rows){
   const parsed=eventRowFields(row);let fields:CaptureFields|null=null;
   if(parsed.fields){try{fields=fieldsOf(parsed.fields);}catch{/* The student must clarify an invalid interval. */}}
   const ticket:Ticket={...base,kind:'row',selectionRevision:crypto.randomUUID(),eventId:crypto.randomUUID(),source:{...source,sheet:row.sheet,row:row.row},readable:true,
    fields,question:fields?null:'Check the event dates, end time and time zone against this row. Use explicit offsets for ambiguous local times.',...(fields?{}:{draft:parsed.draft})};
   result.rows.push({sheet:row.sheet,row:row.row,title:row.title,start:row.start,end:row.end,token:await seal(JSON.stringify(ticket),aad(g))});
  }
  await permitted(g);if(Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();
  return result;
 }
 const file={id:crypto.randomUUID(),name:'selected.'+types.get(mime),mimeType:mime,size:bytes.length,bytes,url:''};
 const {review}=await extractAttachmentEvent('Extract one event from this selected attachment for a calendar file.',[],[file],expires);
 await permitted(g);
 if(Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();
 let fields:CaptureFields|null=null,question=review.question;
 if(review.payload){
  try{fields=fieldsOf({...review.payload,allDay:!!review.payload.allDay});}
  catch{question='Please check the event title, dates, times and time zone against the attachment.';}
 }
 const readable=review.sourceIndexes.includes(0);
 return preview(g,{revision,eventId:crypto.randomUUID(),stamp:now,readable,expires,fields,question,
  source:{name:upload.name,fingerprint}});
}
async function deadlineAction(g:StudentGrant,input:Data){
 await permitted(g);if(!studentStudyGrantEnabled(g))throw new HttpError(404,'Student study goals unavailable.');
 const open=async(value:unknown)=>{try{if(typeof value!=='string'||value.length>15000)throw stale();return JSON.parse(await unseal(value,aad(g))) as DeadlineTicket;}catch{throw stale();}};
 const ticket=await open(input.token),now=Date.now();
 if(ticket.expires<=now||await keyGet(currentKey(g))!==ticket.revision)throw stale();
 if(input.operation==='discardDeadlines'){
  if(!['deadline-inspection','deadline-review'].includes(ticket.kind))throw stale();
  await marker(g,ticket.revision,crypto.randomUUID());return {discarded:true};
 }
 if(input.operation==='reviewDeadlines'){
  if(ticket.kind!=='deadline-inspection'||!Array.isArray(input.rows)||input.rows.length<1||input.rows.length>10||Object.keys(input).some(k=>!['operation','token','rows'].includes(k)))throw stale();
  const {reviewStudyGoal}=await import('./student-study-goals');
  const selected:NonNullable<DeadlineTicket['rows']>=[],seen=new Set<string>();
  for(const item of input.rows){
   if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['token','title','date','time','timeZone'].includes(k)))throw new HttpError(400,'Review each deadline title and time.');
   const row=await open(item.token),sheet=row.source?.sheet,index=row.source?.row;
   if(row.kind!=='deadline-row'||row.revision!==ticket.revision||row.expires!==ticket.expires||typeof sheet!=='string'||!Number.isSafeInteger(index)||seen.has(sheet+':'+index))throw stale();
   seen.add(sheet+':'+index);
   if(typeof item.title!=='string'||typeof item.date!=='string'||typeof item.time!=='string'||typeof item.timeZone!=='string')throw new HttpError(400,'Enter each deadline title, date, time and time zone.');
   const reviewed=await reviewStudyGoal(g,{title:item.title,nextStep:item.title,tone:'direct',timeZone:item.timeZone,schedule:{type:'once',date:item.date,time:item.time}},now);
   selected.push({id:crypto.randomUUID(),sheet,row:index!,source:{name:ticket.source.name,fingerprint:ticket.source.fingerprint,sheet,row:index!},fields:reviewed.fields,nextDueAt:reviewed.nextDueAt});
  }
  const revision=crypto.randomUUID(),reviewId=crypto.randomUUID();
  await marker(g,ticket.revision,revision);
  const reviewed:DeadlineTicket={kind:'deadline-review',revision,reviewId,expires:ticket.expires,source:ticket.source,rows:selected};
  const token=await seal(JSON.stringify(reviewed),aad(g));await permitted(g);
  if(!studentStudyGrantEnabled(g)||Date.now()>=ticket.expires||await keyGet(currentKey(g))!==revision)throw stale();
  const rows=selected.map(row=>{
   const {schedule,title,timeZone}=row.fields;
   if(schedule.type!=='once')throw stale();
   return {sheet:row.sheet,row:row.row,title,date:schedule.date,time:schedule.time,timeZone,dueAt:row.nextDueAt};
  });
  return {kind:'deadlineReview' as const,expires:ticket.expires,token,rows};
 }
 if(input.operation!=='confirmDeadlines'||ticket.kind!=='deadline-review'||!ticket.reviewId||!ticket.rows?.length||Object.keys(input).some(k=>!['operation','token'].includes(k)))throw stale();
 const {savePrivateDeadlineBatch}=await import('./student-study-goals');
 const ids=await savePrivateDeadlineBatch(g,ticket.reviewId,ticket.revision,currentKey(g),ticket.expires,ticket.rows);
 await permitted(g);if(!studentStudyGrantEnabled(g)||await keyGet(currentKey(g))!==ticket.revision)throw stale();
 return {status:'saved' as const,ids};
}
async function publicEvent(g:StudentGrant,input:Data){
 await permitted(g);
 if(Object.keys(input).some(k=>!['operation','url','consent','timeZone'].includes(k))||input.consent!==true||typeof input.timeZone!=='string'||!validTimeZone(input.timeZone))throw new HttpError(400,'Choose a public Eventbrite or Luma event link and a valid display time zone.');
 const source=studentPublicEventUrl(input.url);
 if(!source)throw new HttpError(400,'Choose a public Eventbrite or Luma event link without a query or fragment.');
 const now=Date.now(),expires=now+15*60_000,revision=crypto.randomUUID(),previous=await keyGet(currentKey(g));
 await claimCaptureQuota(g,now);
 await marker(g,previous,revision);
 let event:Awaited<ReturnType<typeof readPublicEventSnapshot>>;
 try{event=await readPublicEventSnapshot(source.url.href,async(address,options)=>{
  await permitted(g);
  if(Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();
  return fetch(address,options);
 });}catch(error){
  if(error instanceof HttpError)throw error;
  await permitted(g);throw new HttpError(502,'The public event listing could not be verified.');
 }
 await permitted(g);if(Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();
 let fields:CaptureFields;try{fields=fieldsOf({title:event.title,location:event.location,start:event.start,end:event.end,timeZone:input.timeZone,allDay:false});}catch{throw new HttpError(502,'The listing does not contain a usable event interval.');}
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(event.provider+':'+event.id))),fingerprint=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 const name=event.provider==='luma'?'Public Luma listing':'Public Eventbrite listing';
 const result=await preview(g,{revision,eventId:crypto.randomUUID(),stamp:now,readable:true,expires,fields,question:null,source:{name,fingerprint,url:event.url,checkedAt:event.checkedAt}});
 await permitted(g);if(Date.now()>=expires||await keyGet(currentKey(g))!==revision)throw stale();return result;
}
export async function changeStudentCalendar(g:StudentGrant,input:Data){
 if(!input||typeof input.operation!=='string')throw new HttpError(400,'Choose a calendar review action.');
 if(['reviewNoticeCommitment','confirmNoticeCommitment','cancelNoticeCommitment'].includes(input.operation))
  return noticeAction(g,input,{current,marker,preview,currentKey});
 if(input.operation==='captureGmailMessage')return captureGmailMessage(g,input);
 if(input.operation==='readPublicEvent')return publicEvent(g,input);
 if(['reviewDeadlines','confirmDeadlines','discardDeadlines'].includes(input.operation))return deadlineAction(g,input);
 const t=await current(g,input.token);
 if(t.kind==='row'){
  if(input.operation!=='selectRow'||!t.selectionRevision||Object.keys(input).some(k=>k!=='operation'&&k!=='token'))throw stale();
  if(await keyGet(currentKey(g))!==t.selectionRevision){
   try{await marker(g,t.revision,t.selectionRevision);}catch(e){if(await keyGet(currentKey(g))!==t.selectionRevision)throw e;}
  }
  const selected:Ticket={...t,revision:t.selectionRevision,kind:undefined,selectionRevision:undefined};
  const result=await preview(g,selected);await permitted(g);
  if(Date.now()>=t.expires||await keyGet(currentKey(g))!==selected.revision)throw stale();
  return result;
 }
 if(input.operation==='discard'){await marker(g,t.revision,crypto.randomUUID());return {discarded:true};}
 if(!t.readable)throw new HttpError(409,'Select an attachment with readable event evidence before reviewing details.');
 if(input.operation==='correct'){
  const fields=fieldsOf(input.fields);
  const revision=crypto.randomUUID();
  await marker(g,t.revision,revision);return preview(g,{...t,revision,fields,question:null,draft:undefined});
 }
 if(input.operation==='saveEventReminder'){
  if(input.approved!==true||Object.keys(input).some(key=>!['operation','approved','token'].includes(key))||
   !studentStudyGrantEnabled(g)||t.gmail||t.kind||!t.fields||t.question||t.fields.allDay)throw stale();
  const {title,start,timeZone}=t.fields;
  const at=Date.parse(start),{date,time}=localDateTime(at,timeZone);
  const {reviewStudyGoal,savePrivateDeadlineBatch}=await import('./student-study-goals');
  const checked=await reviewStudyGoal(g,{title,nextStep:title,tone:'direct',timeZone,schedule:{type:'once',date,time}});
  if(checked.nextDueAt!==at||checked.fields.title!==title)throw new HttpError(400,'Check the exact event title and start time before saving a reminder.');
  const ids=await savePrivateDeadlineBatch(g,t.revision,t.revision,currentKey(g),t.expires,[{id:t.eventId,source:t.source,fields:checked.fields,nextDueAt:at}]);
  await current(g,input.token);
  return {status:'saved' as const,ids};
 }
 if(input.operation!=='export'||input.approved!==true||!t.fields||t.question)throw new HttpError(409,'Review the exact event and approve the calendar file.');
 const fields=t.fields,dates=fields.allDay?['DTSTART;VALUE=DATE:'+fields.start.replaceAll('-',''),'DTEND;VALUE=DATE:'+fields.end.replaceAll('-','')]:
  ['DTSTART:'+calendarTimestamp(fields.start),'DTEND:'+calendarTimestamp(fields.end)];
 const file=calendarLines(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Oron//Student calendar file//EN','BEGIN:VEVENT','UID:'+t.eventId+'@oron',
  'DTSTAMP:'+calendarTimestamp(t.stamp),...dates,'SUMMARY:'+calendarText(fields.title),...(fields.location?['LOCATION:'+calendarText(fields.location)]:[]),'END:VEVENT','END:VCALENDAR']);
 if(await keyGet(currentKey(g))!==t.revision)throw stale();
 return {file};
}

// Only the reviewed event and opaque identity leave the capture boundary.
export type CaptureEventSource={kind:'capture';revision:string;digest:string;expires:number;gmail?:GmailBinding};
export async function captureEventForGoogle(g:StudentGrant,token:unknown){
 const t=await current(g,token);
 if(t.kind||!t.readable||!t.fields||t.question)throw stale();
 const fields=fieldsOf(t.fields);
 // Keep legacy file/listing IDs and leave connection versions out of event identity.
 const identity=JSON.stringify(t.gmail?['gmail',t.source.fingerprint]:[t.source.fingerprint,t.source.sheet??null,t.source.row??null]);
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity)));
 const digest=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return {fields,source:{kind:'capture' as const,revision:t.revision,digest,expires:t.expires,...(t.gmail?{gmail:t.gmail}:{})}};
}
export async function assertCaptureEventSource(g:StudentGrant,source:CaptureEventSource){
 await permitted(g);
 if(source.expires<=Date.now()||!/^([a-f0-9-]{36})$/.test(source.revision)||!/^[a-f0-9]{64}$/.test(source.digest))throw stale();
 const checks=[{sql:' AND (SELECT value FROM keys WHERE key=?)=? AND ?>?',bindings:[currentKey(g),source.revision,source.expires,Date.now()] as unknown[]}];
 if(source.gmail){
  if(!studentGmailContentEnabled(g.actor)||typeof source.gmail.version!=='string'||typeof source.gmail.metadataVersion!=='string')throw stale();
  const [content,metadata]=await Promise.all([
   studentReadBinding({...g,readService:'gmail-content'},source.gmail.version),
   studentReadBinding({...g,readService:'gmail'},source.gmail.metadataVersion),
  ]);
  if(content.sub!==metadata.sub)throw stale();
  checks.push(content,metadata);
 }
 return {sql:checks.map(check=>check.sql).join(''),bindings:checks.flatMap(check=>check.bindings)};
}
