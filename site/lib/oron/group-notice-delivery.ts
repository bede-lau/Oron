import {HttpError} from './auth';
import {db,keyGet} from './store';
import {groupPilotActors} from './group-access';
import {currentGroupMemberSql} from './group-membership-access';
import {studentGroupNoticeActors,studentGroupNoticeGrantEnabled,studentWorkspace,studentWorkspaceScope} from './student-workspace';
import {studentDeliveryBinding,studentDeliveryGuard,sendStudentCheckin} from './student-telegram';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';

const KIND='student-group-notice-delivery';
const PENDING='student-group-notice-pending';
const DAY=86400_000;
const prefix='student-group-alert:';
const orderedTime=(at:number)=>String(at).padStart(13,'0');
const receiptId=(at:number,notice:string,consent:string)=>prefix+orderedTime(at)+':'+notice+':'+consent;
type Gate={sql:string;bindings:(string|null)[]};
export type GroupChannel={id:string;scope:string;generation:string|null;binding:string};
export type GroupNoticeStatus='queued'|'deferred'|'sent'|'failed'|'uncertain'|'cancelled';
export const groupNoticeMessage='There is a new plan update on one of your Oron group boards. Open the board to review it.';
type Job={group:string;actor:string;notice:string;consent:string;binding:string;generation:string|null;status:GroupNoticeStatus;due:number;quietVersion?:string|null;claim?:string;messageId?:number};
type Row={id:string;owner:string;data:string;created_at:number};
const pending=(s:GroupNoticeStatus)=>s==='queued'||s==='deferred';
const responseNotice="json_extract(n.value,'$.kind') IN ('accepted','agreed','vote-withdrawn','response-changed')";
const planNotice="json_extract(n.value,'$.kind') IN ('proposed','time-changed','details-changed')";
const currentPlanNotice=`(${responseNotice} OR ${planNotice})`;
const permittedNotice=`SELECT CASE WHEN ${currentPlanNotice} THEN json_extract(g.data,'$.plan.start') END AS cutoff FROM records g,json_each(g.data,'$.members') m,json_each(m.value,'$.notices') n
 WHERE g.kind='coordination-group' AND g.id=? AND json_extract(m.value,'$.actor')=? AND json_extract(m.value,'$.state')='joined'
 AND json_extract(m.value,'$.telegram.id')=? AND json_extract(m.value,'$.telegram.scope')=?
 AND json_extract(m.value,'$.telegram.binding')=? AND json_extract(n.value,'$.id')=? AND COALESCE(json_extract(n.value,'$.superseded'),0)<>1
 AND NOT EXISTS (SELECT 1 FROM json_each(g.data,'$.members') member
 WHERE json_extract(member.value,'$.state')='joined' AND COALESCE((${currentGroupMemberSql}),0)=0)
 AND (NOT ${currentPlanNotice} OR (json_extract(g.data,'$.plan.id')=json_extract(n.value,'$.planId') AND json_extract(g.data,'$.plan.start') IS NOT NULL))
 AND (NOT (${responseNotice}) OR json_extract(g.data,'$.plan.latestResponseNotice')=json_extract(n.value,'$.id'))`;
const boardGate=` AND EXISTS (${permittedNotice})`;

export async function groupChannelConsent(actor:string,expected:unknown){
 const access=await studentWorkspace(actor);
 if(access.mode!=='student'||!studentGroupNoticeGrantEnabled(access.grant))throw new HttpError(404,'Private group alerts are unavailable.');
 const binding=await studentDeliveryBinding(access.grant);
 if(!binding)throw new HttpError(409,'Link your private Telegram chat in your student workspace first.');
 if(typeof expected!=='string'||binding.version!==expected)throw new HttpError(409,'Your private Telegram connection changed. Refresh the board and review the destination.');
 const channel:GroupChannel={id:crypto.randomUUID(),scope:access.grant.scope,generation:access.grant.generation,binding:binding.version};
 return {channel,guard:studentDeliveryGuard(access.grant,binding)};
}
export function queueGroupNotice(group:string,revision:string,actor:string,c:GroupChannel,notice:string,now:number){
 const data:Job={group,actor,notice,consent:c.id,binding:c.binding,generation:c.generation,status:'queued',due:now};
 return db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,?
 WHERE EXISTS(SELECT 1 FROM records WHERE kind='coordination-group' AND id=? AND json_extract(data,'$.revision')=?)`)
 .bind(receiptId(now,notice,c.id),c.scope,PENDING,JSON.stringify(data),now,now,group,revision);
}
export async function groupNoticeStatuses(group:string,c:GroupChannel,notices:{id:string;at:number}[]){
 const ids=notices.slice(0,12).map(n=>receiptId(n.at,n.id,c.id));
 if(!ids.length)return new Map<string,GroupNoticeStatus>();
 const result=await db().prepare(`SELECT json_extract(data,'$.notice') AS notice,json_extract(data,'$.status') AS status FROM records
 WHERE id IN (${ids.map(()=>'?').join(',')}) AND kind IN (?,?) AND owner=? AND json_extract(data,'$.group')=? AND json_extract(data,'$.consent')=?`)
 .bind(...ids,KIND,PENDING,c.scope,group,c.id).all<{notice:string;status:GroupNoticeStatus}>();
 return new Map(result.results.map(row=>[row.notice,row.status]));
}
async function processJob(owner:string,row:Row,now:number){
 const job=JSON.parse(row.data) as Job;
 const start=Date.now(),clock=()=>now+Math.max(0,Date.now()-start);
 const update=async(previous:string,next:Job,guard:Gate={sql:'',bindings:[]})=>{
  const priorKind=pending((JSON.parse(previous) as Job).status)?PENDING:KIND;
  const raw=JSON.stringify(next);
  const result=await db().prepare('UPDATE records SET kind=?,data=?,updated_at=? WHERE kind=? AND id=? AND owner=? AND data=?'+guard.sql)
   .bind(pending(next.status)?PENDING:KIND,raw,clock(),priorKind,row.id,row.owner,previous,...guard.bindings).run();
  return result.meta.changes?raw:null;
 };
 if(!pending(job.status))return;
 const cancel=()=>update(row.data,{...job,status:'cancelled'});
 if(now-row.created_at>7*DAY){await cancel();return;}
 const access=await studentWorkspace(job.actor);
 if(access.mode!=='student'||!studentGroupNoticeGrantEnabled(access.grant)||access.grant.owner!==owner||access.grant.scope!==row.owner||access.grant.generation!==job.generation){await cancel();return;}
 const binding=await studentDeliveryBinding(access.grant);
 if(!binding||binding.version!==job.binding){await cancel();return;}
 const delivery=studentDeliveryGuard(access.grant,binding),policy=await studentNotificationPolicy(access.grant);
 const boardValues=[job.group,job.actor,job.consent,row.owner,job.binding,job.notice,JSON.stringify(groupPilotActors())];
 const guard={sql:boardGate+delivery.sql+policy.guard.sql,bindings:[...boardValues,...delivery.bindings,...policy.guard.bindings]};
 const valid=await db().prepare(permittedNotice).bind(...boardValues).first<{cutoff:number|null}>();
 if(!valid||(valid.cutoff!==null&&clock()>=valid.cutoff)){await cancel();return;}
 const due=studentQuietUntil(clock(),policy);
 if(due!==null){await update(row.data,{...job,status:'deferred',due,quietVersion:policy.version},guard);return;}
 // The durable uncertain claim also covers worker termination immediately after the request.
 const claimed:Job={...job,status:'uncertain',claim:crypto.randomUUID()};
 const raw=await update(row.data,claimed,guard);
 if(!raw)return;
 let withheld=false;
 try{
  const receipt=await sendStudentCheckin(access.grant,binding,groupNoticeMessage,async()=>{
   const current=!!await db().prepare('SELECT 1 AS ok FROM records WHERE id=? AND owner=? AND kind=? AND data=?'+guard.sql)
    .bind(row.id,row.owner,KIND,raw,...guard.bindings).first();
   const at=clock();
   withheld=!current||!studentGroupNoticeGrantEnabled(access.grant)||studentQuietUntil(at,policy)!==null||(valid.cutoff!==null&&at>=valid.cutoff);
   return !withheld;
  });
  await update(raw,{...claimed,status:'sent',messageId:receipt.messageId});
 }catch(error){
  if(withheld)await update(raw,{...job,status:'queued',due:clock()});
  else if((error as {uncertain?:boolean})?.uncertain===false)await update(raw,{...claimed,status:'failed'});
 }
}
export async function tickGroupNotices(owner:string,now=Date.now()){
 const actors=await studentGroupNoticeActors(owner);
 if(!actors.length||await keyGet('owner')!==owner)return {checked:0};
 const scopes=await Promise.all(actors.map(actor=>studentWorkspaceScope(owner,actor)));
 const result=await db().prepare(`SELECT id,owner,data,created_at FROM records WHERE owner IN (${scopes.map(()=>'?').join(',')}) AND kind=? AND json_valid(data)
 AND json_extract(data,'$.status') IN ('queued','deferred') AND (json_extract(data,'$.due')<=?
 OR (json_extract(data,'$.status')='deferred' AND json_extract(data,'$.quietVersion') IS NOT
 (SELECT json_extract(value,'$.version') FROM keys WHERE key='student-delivery-preferences:'||records.owner AND json_valid(value))))
 ORDER BY updated_at,id LIMIT 8`).bind(...scopes,PENDING,now).all<Row>();
 for(const row of result.results){
  try{await processJob(owner,row,now);}catch{
   // Keep a broken connection or unreadable preference from starving other members.
   await db().prepare("UPDATE records SET data=json_set(data,'$.status','queued','$.due',?),updated_at=? WHERE id=? AND owner=? AND kind=? AND data=?")
    .bind(now+600_000,now,row.id,row.owner,PENDING,row.data).run();
  }
 }
 await db().prepare('DELETE FROM records WHERE id IN (SELECT id FROM records WHERE id>=? AND id<? AND kind IN (?,?) ORDER BY id LIMIT 32)')
  .bind(prefix,prefix+orderedTime(now-14*DAY),KIND,PENDING).run();
 return {checked:result.results.length};
}
