import {db, get, keyGet, keySet, list, settings, type Data, type RecordItem} from './store';
import {HttpError} from './auth';
import {JOB_KIND, JOB_LIMITS, nextOccurrence, validateJobInput, type JobSchedule} from './jobs';
import {turnFenceGuard,type TurnFence} from './turn-guard';

/** Owner-authored goals are separate from learned memories and external actions. */
export type Goal = RecordItem & {
 title:string; nextStep:string; tone:'gentle'|'direct'; status:'active'|'paused'|'completed';
 schedule:JobSchedule; timeZone:string; jobId:string; version:string;
 lastResponse:'done'|'deferred'|'skipped'|null; lastResponseAt:number|null;
};
const clean=(value:unknown,label:string,max:number)=>{
 if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new HttpError(400,`Add ${label} under ${max} characters.`);
 return value.trim();
};
const tone=(value:unknown):Goal['tone']=>{if(value!=='gentle'&&value!=='direct')throw new HttpError(400,'Choose a gentle or direct tone.');return value;};
const body=(record:RecordItem):Data=>{const copy:Data={...record};delete copy.id;delete copy.createdAt;delete copy.updatedAt;return copy;};

function fields(input:Data,zone:string){
 const title=clean(input.title,'a goal',120), nextStep=clean(input.nextStep,'a next step',500), selectedTone=tone(input.tone);
 const job=validateJobInput({title,schedule:input.schedule,timeZone:input.timeZone||zone,action:{type:'reminder',text:nextStep},respectQuietHours:true,missedPolicy:'catch_up_once',source:'web'},zone);
 if(job.schedule.type==='once')throw new HttpError(400,'Choose a daily or weekly check-in.');
 return {title,nextStep,tone:selectedTone,schedule:job.schedule,timeZone:job.timeZone};
}

export async function listGoals(owner:string){
 const goals=(await list(owner,'accountability-goal',100)) as Goal[];
 return Promise.all(goals.map(async goal=>{const job=await get(owner,JOB_KIND,goal.jobId);return {...goal,nextCheckAt:typeof job?.nextRunAt==='number'?job.nextRunAt:null,jobStatus:job?.status??'missing',lastDelivery:job?.lastRunStatus??null};}));
}
export async function goalTickReceipt(owner:string){
 const raw=await keyGet(`last-goal-tick:${owner}`);if(!raw)return null;
 try{return JSON.parse(raw) as Data;}catch{return {error:'The last goal check-in receipt could not be read.'};}
}
export async function getGoal(owner:string,id:string){return await get(owner,'accountability-goal',id) as Goal|null;}

export async function createGoal(owner:string,input:Data,now=Date.now(),proposalId?:string,turn?:TurnFence){
 if(proposalId!==undefined&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(proposalId))throw new HttpError(400,'Use a valid goal proposal.');
 const proposalKey=proposalId?`accountability-setup:${owner}:${proposalId}`:null;
 if(proposalKey){
  const raw=await keyGet(proposalKey);if(raw){let prior:Data|null=null;try{prior=JSON.parse(raw) as Data;}catch{/* Invalid proposal claims remain closed. */}
   if(typeof prior?.goalId==='string'){const existing=await getGoal(owner,prior.goalId);if(existing)return existing;}
   throw new HttpError(409,'This goal proposal is already being processed or is no longer available.');
  }
 }
 const prefs=await settings(owner), parsed=fields(input,typeof prefs.timeZone==='string'?prefs.timeZone:'Europe/London');
 const active=(await list(owner,JOB_KIND,200)).filter(j=>j.status==='active'||j.status==='paused');
 if(active.length>=JOB_LIMITS.maxActiveJobs)throw new HttpError(409,'Too many scheduled jobs. Cancel one first.');
 const nextRunAt=nextOccurrence(parsed.schedule,parsed.timeZone,now);if(nextRunAt===null)throw new HttpError(400,'Choose a future check-in.');
 const id=crypto.randomUUID(),jobId=crypto.randomUUID(),version=crypto.randomUUID();
 const goal={...parsed,status:'active',jobId,version,lastResponse:null,lastResponseAt:null};
 const job={title:parsed.title,schedule:parsed.schedule,action:{type:'accountability',goalId:id},timeZone:parsed.timeZone,respectQuietHours:true,missedPolicy:'catch_up_once',source:'web',status:'active',nextRunAt,runCount:0};
 const fence=turnFenceGuard(owner,turn),hasGuard=!!proposalKey||!!turn;
 const goalWhere=` WHERE 1=1${proposalKey?" AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.goalId')=?)":''}${fence.sql}`;
 const statements=proposalKey?[db().prepare(`INSERT OR IGNORE INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1${fence.sql}`).bind(proposalKey,JSON.stringify({goalId:id}),now,...fence.bindings)]:[];
 statements.push(db().prepare(hasGuard?`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'accountability-goal',?,?,?${goalWhere}`:"INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,'accountability-goal',?,?,?)").bind(...[id,owner,JSON.stringify(goal),now,now,...(proposalKey?[proposalKey,id]:[]),...fence.bindings]));
 statements.push(db().prepare(hasGuard?`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'job',?,?,?${goalWhere}`:"INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,'job',?,?,?)").bind(...[jobId,owner,JSON.stringify(job),now,now,...(proposalKey?[proposalKey,id]:[]),...fence.bindings]));
 await db().batch(statements);
 if(proposalKey){const raw=await keyGet(proposalKey);let prior:Data|null=null;try{prior=raw?JSON.parse(raw) as Data:null;}catch{/* Invalid proposal claims remain closed. */}
  if(typeof prior?.goalId==='string'&&prior.goalId!==id){const existing=await getGoal(owner,prior.goalId);if(existing)return existing;}
  if(prior?.goalId!==id){if(!prior&&turn)throw new HttpError(409,'This conversation was cancelled before the goal could be saved.');throw new HttpError(409,'This goal proposal was already used.');}
 }
 const created=await getGoal(owner,id);if(!created)throw new HttpError(409,'This conversation was cancelled before the goal could be saved.');
 return created;
}

/** Version checks fence concurrent edits and ensure the associated job moves with the goal. */
export async function changeGoal(owner:string,id:string,input:Data,now=Date.now(),respondingToCheckin=false){
 const goal=await getGoal(owner,id);if(!goal)throw new HttpError(404,'Goal not found.');
 if(typeof input.version!=='string'||input.version!==goal.version)throw new HttpError(409,'This goal changed. Refresh and try again.');
 const job=await get(owner,JOB_KIND,goal.jobId);if(!job||job.action?.type!=='accountability'||job.action.goalId!==id)throw new HttpError(409,'The check-in schedule needs attention.');
 const op=input.operation,version=crypto.randomUUID();let next:Data={...body(goal),version}, nextJob:Data={...body(job)};
 if(op==='edit'){
  const parsed=fields({...goal,...input},goal.timeZone);next={...next,...parsed};
  nextJob={...nextJob,title:parsed.title,schedule:parsed.schedule,timeZone:parsed.timeZone,nextRunAt:goal.status==='active'?nextOccurrence(parsed.schedule,parsed.timeZone,now):null};
 }else if(op==='pause'||op==='stop'){
  next={...next,status:'paused'};nextJob={...nextJob,status:'paused',nextRunAt:null};
 }else if(op==='resume'){
  next={...next,status:'active'};nextJob={...nextJob,status:'active',nextRunAt:nextOccurrence(goal.schedule,goal.timeZone,now)};
 }else if(op==='done'){
  next={...next,status:'completed',lastResponse:'done',lastResponseAt:now};nextJob={...nextJob,status:'paused',nextRunAt:null};
 }else if(op==='defer'||op==='skip'){
  if(goal.status!=='active')throw new HttpError(409,'Resume this goal before updating it.');
  next={...next,lastResponse:op==='defer'?'deferred':'skipped',lastResponseAt:now};
  const upcoming=nextOccurrence(goal.schedule,goal.timeZone,now);
  nextJob={...nextJob,nextRunAt:!respondingToCheckin&&upcoming!==null?nextOccurrence(goal.schedule,goal.timeZone,upcoming):upcoming};
 }else throw new HttpError(400,'Choose a goal update.');
 const result=await db().batch([
  db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='job' AND id=? AND data=?)").bind(JSON.stringify(next),now,owner,id,goal.version,owner,goal.jobId,JSON.stringify(body(job))),
  db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='job' AND id=? AND data=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=?)").bind(JSON.stringify(nextJob),now,owner,goal.jobId,JSON.stringify(body(job)),owner,id,version),
 ]);
 if(!result[0].meta.changes||!result[1].meta.changes)throw new HttpError(409,'This goal changed. Refresh and try again.');
 return (await getGoal(owner,id))!;
}

export async function deleteGoal(owner:string,id:string,version:string){
 const goal=await getGoal(owner,id);if(!goal)throw new HttpError(404,'Goal not found.');
 if(version!==goal.version)throw new HttpError(409,'This goal changed. Refresh and try again.');
 const prefix=`goal-checkin:${owner}:`,manualPrefix=`goal-manual:${owner}:`;
 const result=await db().batch([
  db().prepare("DELETE FROM records WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='job-run' AND json_extract(data,'$.jobId')=? AND json_extract(data,'$.status') IN ('running','uncertain')) AND NOT EXISTS (SELECT 1 FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.goalId')=? AND json_extract(value,'$.status')='sending')").bind(owner,id,version,owner,goal.jobId,manualPrefix.length,manualPrefix,id),
  db().prepare("DELETE FROM records WHERE owner=? AND kind='job' AND id=? AND json_extract(data,'$.action.goalId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(owner,goal.jobId,id,owner,id),
  db().prepare("DELETE FROM records WHERE owner=? AND kind='job-run' AND json_extract(data,'$.jobId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(owner,goal.jobId,owner,id),
  db().prepare("DELETE FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.id')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(prefix.length,prefix,id,owner,id),
  db().prepare("DELETE FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.goalId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(manualPrefix.length,manualPrefix,id,owner,id),
 ]);
 if(!result[0].meta.changes)throw new HttpError(409,'The goal changed or a check-in is still in progress. Refresh and try again.');
 return {ok:true};
}

function formatCheckin(goal:Goal){
 const prefix=goal.tone==='gentle'?'How did it go? No pressure if plans changed':'How did it go?';
 return `${prefix}\n\n${goal.title}\nNext step: ${goal.nextStep}\n\nReply to this message with done, later, skip, pause or stop. Pause/stop future check-ins; resume anytime in Goals.`;
}
export async function checkinText(owner:string,goalId:string,jobId:string){
 const goal=await getGoal(owner,goalId),job=await get(owner,JOB_KIND,jobId);
 return goal&&goal.status==='active'&&goal.jobId===jobId&&job?.status==='active'?formatCheckin(goal):null;
}

export async function sendGoalCheckin(owner:string,goalId:string,jobId:string,expectedVersion?:string,deliveryId?:string):Promise<'sent'|'inactive'|'not_ready'>{
 const goal=await getGoal(owner,goalId),job=await get(owner,JOB_KIND,jobId),prefs=await settings(owner);
 if(!goal||goal.status!=='active'||goal.jobId!==jobId||job?.status!=='active'||(expectedVersion!==undefined&&goal.version!==expectedVersion))return 'inactive';
 if(!prefs.telegramChatId||!prefs.telegramUserId)return 'not_ready';
 const current=await getGoal(owner,goalId);if(!current||current.version!==goal.version||current.status!=='active')return 'inactive';
 const {telegramApi,TelegramDeliveryError}=await import('./telegram');
 // Fence scheduled/manual overlap and retries across a process restart. The key is scoped
 // to the exact scheduled occurrence; only an explicit uncertain-delivery reconciliation
 // can permit another send for that occurrence.
 const sendKey=`goal-send:${owner}:${jobId}:${deliveryId?`manual:${deliveryId}`:`scheduled:${job.nextRunAt}`}`;
 const claimed=await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(sendKey,JSON.stringify({goalId,version:goal.version,status:'sending'}),Date.now()).run();
 if(!claimed.meta.changes){
  const prior=await keyGet(sendKey);let state:Data|null=null;try{state=prior?JSON.parse(prior) as Data:null;}catch{/* Invalid claim remains closed. */}
  if(state?.goalId===goalId&&state.version===goal.version&&state.status==='sent')return 'sent';
  throw new TelegramDeliveryError(true);
 }
 const text=formatCheckin(goal);
 let remoteAccepted=false;
 try{
  // Re-read after the durable claim: a pause/edit that won before this point prevents send.
  const fenced=await getGoal(owner,goalId),latestJob=await get(owner,JOB_KIND,jobId);
  if(!fenced||fenced.status!=='active'||fenced.version!==goal.version||latestJob?.status!=='active'){
   await db().prepare('DELETE FROM keys WHERE key=?').bind(sendKey).run();return 'inactive';
  }
  const sent=await telegramApi(owner,'sendMessage',{chat_id:prefs.telegramChatId,text,link_preview_options:{is_disabled:true}}) as Data;
  remoteAccepted=true;
  if(!Number.isSafeInteger(sent.message_id))throw new TelegramDeliveryError(true);
  try{await keySet(`goal-checkin:${owner}:${sent.message_id}`,JSON.stringify({id:goal.id,version:goal.version,chatId:String(prefs.telegramChatId),userId:String(prefs.telegramUserId)}));}
  catch{throw new TelegramDeliveryError(true);}
  await keySet(sendKey,JSON.stringify({goalId,version:goal.version,status:'sent',messageId:sent.message_id}));
  return 'sent';
 }catch(error){
  if(remoteAccepted||error instanceof TelegramDeliveryError&&error.uncertain){
   await keySet(sendKey,JSON.stringify({goalId,version:goal.version,status:'uncertain'})).catch(()=>undefined);
   throw error instanceof TelegramDeliveryError?error:new TelegramDeliveryError(true);
  }
  await db().prepare('DELETE FROM keys WHERE key=?').bind(sendKey).run().catch(()=>undefined);
  throw error;
 }
}

/** A manual check-in is explicitly requested and never re-sent for the same request ID. */
export async function checkGoalNow(owner:string,id:string,version:string,requestId:string){
 if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))throw new HttpError(400,'Use a valid check-in request.');
 const goal=await getGoal(owner,id);if(!goal)throw new HttpError(404,'Goal not found.');
 if(goal.version!==version||goal.status!=='active')throw new HttpError(409,'Resume or refresh this goal before checking in.');
 const key=`goal-manual:${owner}:${requestId}`,record={goalId:id,version,status:'sending'};
 const inserted=await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key,JSON.stringify(record),Date.now()).run();
 if(!inserted.meta.changes){const raw=await keyGet(key);let prior:Data|null=null;try{prior=raw?JSON.parse(raw) as Data:null;}catch{/* invalid prior remains closed */}
  if(prior?.goalId===id&&prior.version===version&&prior.status==='sent')return {sent:true};
  throw new HttpError(409,'That check-in is already being processed or its delivery is uncertain.');
 }
 try{
  const result=await sendGoalCheckin(owner,id,goal.jobId,version,requestId);
  if(result!=='sent'){await keySet(key,JSON.stringify({...record,status:'not_sent'}));throw new HttpError(409,result==='not_ready'?'Link Telegram before sending a check-in.':'This goal is no longer active.');}
  await keySet(key,JSON.stringify({...record,status:'sent'}));return {sent:true};
 }catch(error){
  if(error instanceof HttpError)throw error;
  await keySet(key,JSON.stringify({...record,status:'uncertain'})).catch(()=>undefined);
  throw new HttpError(503,'Check-in delivery is uncertain. Check Telegram before trying again.');
 }
}

/** A reply applies only to the exact goal revision and the paired owner. */
export async function answerGoalCheckin(owner:string,replyTo:number,chatId:string,userId:string,text:string){
 const operation=/^(?:done|finished|completed)[.!\s]*$/i.test(text)?'done':/^(?:later|defer|not yet)[.!\s]*$/i.test(text)?'defer':/^(?:skip|skip this)[.!\s]*$/i.test(text)?'skip':/^stop[.!\s]*$/i.test(text)?'stop':/^pause[.!\s]*$/i.test(text)?'pause':null;
 if(!operation)return null;
 const raw=await keyGet(`goal-checkin:${owner}:${replyTo}`);if(!raw)return null;
 let binding:Data;try{binding=JSON.parse(raw) as Data;}catch{return null;}
 if(binding.chatId!==chatId||binding.userId!==userId||typeof binding.id!=='string'||typeof binding.version!=='string')return null;
 try{await changeGoal(owner,binding.id,{operation,version:binding.version},Date.now(),true);}
 catch(error){if(error instanceof HttpError&&[404,409].includes(error.status))return 'That check-in changed. Open your goal in Morning brief';throw error;}
 return operation==='done'?'Marked done, and check-ins are paused':operation==='stop'?'Future check-ins stopped. You can resume them in Goals.':operation==='pause'?'Check-ins paused. You can resume them in Goals.':operation==='defer'?'No worries, we can pick it up next time':'Skipped this check-in';
}
