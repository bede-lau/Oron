import {schedulerCaller} from './scheduler-ingress';
import {db, get, keyGet, keySet, list, put, settings, type Data, type RecordItem} from './store';
import {HttpError} from './auth';
import {GOAL_RUN_SOURCE_PATHS, JOB_KIND, JOB_LIMITS, GoalCheckinAttributionError, listJobRuns, nextOccurrence, persistGoalCheckinClaim, validateJobInput, type GoalRunAttribution, type GoalRunSourcePath, type JobSchedule} from './jobs';
import {explicitCadence, explicitTimeZone, requestedTone} from './accountability-conversation';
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
const CHECKIN_RUN_KIND='goal-checkin-run';

function knownGoalRunSourcePath(value:unknown):value is GoalRunSourcePath{return Object.values(GOAL_RUN_SOURCE_PATHS).includes(value as GoalRunSourcePath);}
function checkinRunStatus(value:unknown){return value==='sending'||value==='sent'||value==='uncertain'||value==='failed'?value:'unknown';}
function checkinTimestamp(value:unknown):number|null{return typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=8.64e15?value:null;}
async function updateCheckinRun(owner:string,attribution:GoalRunAttribution,patch:Data){
 const row=await get(owner,CHECKIN_RUN_KIND,attribution.runId);
 if(!row||row.sourcePath!==attribution.sourcePath)return;
 await put(owner,CHECKIN_RUN_KIND,{...body(row),...patch},attribution.runId);
}

export function validateScheduledGoalFields(input:Data,zone:string){
 const title=clean(input.title,'a goal',120), nextStep=clean(input.nextStep,'a next step',500), selectedTone=tone(input.tone);
 const job=validateJobInput({title,schedule:input.schedule,timeZone:input.timeZone||zone,action:{type:'reminder',text:nextStep},respectQuietHours:true,missedPolicy:'catch_up_once',source:'web'},zone);
 return {title,nextStep,tone:selectedTone,schedule:job.schedule,timeZone:job.timeZone};
}

export function validateGoalFields(input:Data,zone:string){
 const fields=validateScheduledGoalFields(input,zone);
 if(fields.schedule.type==='once')throw new HttpError(400,'Choose a daily or weekly check-in.');
 return {...fields,schedule:fields.schedule};
}

export async function listGoals(owner:string){
 const goals=(await list(owner,'accountability-goal',100)) as Goal[];
 return Promise.all(goals.map(async goal=>{
  const job=await get(owner,JOB_KIND,goal.jobId),latest=(await listJobRuns(owner,goal.jobId))[0];
  const rows=await db().prepare(`SELECT id,data,created_at FROM records WHERE owner=? AND kind='${CHECKIN_RUN_KIND}' AND json_extract(data,'$.goalId')=? ORDER BY CAST(json_extract(data,'$.sequence') AS INTEGER) DESC,created_at DESC,id DESC LIMIT 10`).bind(owner,goal.id).all<{id:string;data:string;created_at:number}>();
  const recentCheckins=(rows.results||[]).map(row=>{
   try{const receipt=JSON.parse(row.data) as Data;const sourcePath=knownGoalRunSourcePath(receipt.sourcePath)?receipt.sourcePath:null;const evidence=receipt.schedulerCredential as Data|undefined;const caller=schedulerCaller(evidence?.caller);const schedulerCredential=sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress&&evidence?.credentialLabel==='Oron wake-up scheduler credential'&&typeof evidence.requestNonce==='string'&&/^[a-f0-9]{16,64}$/.test(evidence.requestNonce)&&Number.isSafeInteger(evidence.signedTimestamp)?{credentialLabel:evidence.credentialLabel,...(caller?{caller}:{})}:undefined;return {runId:row.id,sourcePath,...(schedulerCredential?{schedulerCredential}:{}),status:checkinRunStatus(receipt.status),startedAt:checkinTimestamp(receipt.startedAt)??checkinTimestamp(row.created_at),completedAt:checkinTimestamp(receipt.completedAt)};}
   catch{return {runId:row.id,sourcePath:null,status:'unknown',startedAt:checkinTimestamp(row.created_at),completedAt:null};}
  });
  const lastCheckin=recentCheckins[0]??null;
  const lastDeliveryError=latest&&(latest.status==='failed'||latest.status==='uncertain')&&latest.error?latest.error:null;
  return {...goal,nextCheckAt:typeof job?.nextRunAt==='number'?job.nextRunAt:null,jobStatus:job?.status??'missing',lastDelivery:job?.lastRunStatus??null,lastDeliveryError,lastCheckin,recentCheckins};
 }));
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
 const prefs=await settings(owner), parsed=validateGoalFields(input,typeof prefs.timeZone==='string'?prefs.timeZone:'Europe/London');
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

const latestCheckinId = `SELECT id FROM records WHERE owner=? AND kind='goal-checkin-run' AND json_extract(data,'$.goalId')=? ORDER BY CAST(json_extract(data,'$.sequence') AS INTEGER) DESC,created_at DESC,id DESC LIMIT 1`;

/** Version checks fence concurrent edits and ensure the associated job moves with the goal. */
export async function changeGoal(owner:string,id:string,input:Data,now=Date.now(),respondingToCheckin=false,webRunId?:string|null,turn?:TurnFence){
 const goal=await getGoal(owner,id);if(!goal)throw new HttpError(404,'Goal not found.');
 if(typeof input.version!=='string'||input.version!==goal.version)throw new HttpError(409,'This goal changed. Refresh and try again.');
 const job=await get(owner,JOB_KIND,goal.jobId);if(!job||job.action?.type!=='accountability'||job.action.goalId!==id)throw new HttpError(409,'The check-in schedule needs attention.');
 const op=input.operation,version=crypto.randomUUID();let next:Data={...body(goal),version}, nextJob:Data={...body(job)};
 if(op==='edit'){
  const parsed=validateGoalFields({...goal,...input},goal.timeZone);next={...next,...parsed};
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
 const webGuard=webRunId===undefined?'':` AND (${latestCheckinId}) IS ?`;
 const webBindings=webRunId===undefined?[]:[owner,id,webRunId];
 const turnGuard=turnFenceGuard(owner,turn);
 const result=await db().batch([
  db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='job' AND id=? AND data=?)${webGuard}${turnGuard.sql}`).bind(JSON.stringify(next),now,owner,id,goal.version,owner,goal.jobId,JSON.stringify(body(job)),...webBindings,...turnGuard.bindings),
  db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='job' AND id=? AND data=? AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=?)").bind(JSON.stringify(nextJob),now,owner,goal.jobId,JSON.stringify(body(job)),owner,id,version),
 ]);
 if(!result[0].meta.changes||!result[1].meta.changes)throw new HttpError(409,'This goal changed. Refresh and try again.');
 return (await getGoal(owner,id))!;
}

export async function deleteGoal(owner:string,id:string,version:string){
 const goal=await getGoal(owner,id);if(!goal)throw new HttpError(404,'Goal not found.');
 if(version!==goal.version)throw new HttpError(409,'This goal changed. Refresh and try again.');
 const prefix=`goal-checkin:${owner}:`,manualPrefix=`goal-manual:${owner}:`,sendPrefix=`goal-send:${owner}:${goal.jobId}:`;
 const result=await db().batch([
  db().prepare("DELETE FROM records WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.version')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='job-run' AND json_extract(data,'$.jobId')=? AND json_extract(data,'$.status') IN ('running','uncertain')) AND NOT EXISTS (SELECT 1 FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.goalId')=? AND json_extract(value,'$.status')='sending')").bind(owner,id,version,owner,goal.jobId,manualPrefix.length,manualPrefix,id),
  db().prepare("DELETE FROM records WHERE owner=? AND kind='job' AND id=? AND json_extract(data,'$.action.goalId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(owner,goal.jobId,id,owner,id),
  db().prepare("DELETE FROM records WHERE owner=? AND kind='job-run' AND json_extract(data,'$.jobId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(owner,goal.jobId,owner,id),
  db().prepare("DELETE FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.goalId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(owner,CHECKIN_RUN_KIND,id,owner,id),
  db().prepare("DELETE FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.id')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(prefix.length,prefix,id,owner,id),
  db().prepare("DELETE FROM keys WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.goalId')=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(manualPrefix.length,manualPrefix,id,owner,id),
  db().prepare("DELETE FROM keys WHERE substr(key,1,?)=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(sendPrefix.length,sendPrefix,owner,id),
  db().prepare("DELETE FROM keys WHERE key=? AND NOT EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=?)").bind(`goal-checkin-seq:${owner}:${id}`,owner,id),
 ]);
 if(!result[0].meta.changes)throw new HttpError(409,'The goal changed or a check-in is still in progress. Refresh and try again.');
 return {ok:true};
}

function formatCheckin(goal:Goal){
 const prefix=goal.tone==='gentle'?'Checking in, no pressure if plans changed. How did it go?':'Check-in time. How did it go?';
 return `${prefix}\n\n${goal.title}\nNext step: ${goal.nextStep}\n\nShare a win, ask for a smaller step, or tell me what got in the way. Reply done, later or skip. Leaving this unanswered keeps your plan. Reply stop to end check-ins`;
}
export async function checkinText(owner:string,goalId:string,jobId:string){
 const goal=await getGoal(owner,goalId),job=await get(owner,JOB_KIND,jobId);
 return goal&&goal.status==='active'&&goal.jobId===jobId&&job?.status==='active'?formatCheckin(goal):null;
}

export async function sendGoalCheckin(owner:string,goalId:string,jobId:string,expectedVersion?:string,deliveryId?:string,source?:GoalRunAttribution):Promise<'sent'|'inactive'|'not_ready'>{
 const goal=await getGoal(owner,goalId),job=await get(owner,JOB_KIND,jobId),prefs=await settings(owner);
 if(!goal||goal.status!=='active'||goal.jobId!==jobId||job?.status!=='active'||(expectedVersion!==undefined&&goal.version!==expectedVersion)||(source?.scheduledFor!==undefined&&job.nextRunAt!==source.scheduledFor))return 'inactive';
 if(!prefs.telegramChatId||!prefs.telegramUserId)return 'not_ready';
 const current=await getGoal(owner,goalId);if(!current||current.version!==goal.version||current.status!=='active')return 'inactive';
 const {telegramApi,TelegramDeliveryError}=await import('./telegram');
 // Deduplicate retries for this exact scheduled occurrence or explicit manual request.
 // Manual requests intentionally do not consume the independently scheduled occurrence.
 const scheduledFor=source?.scheduledFor??job.nextRunAt;
 const sendKey=`goal-send:${owner}:${jobId}:${deliveryId?`manual:${deliveryId}`:`scheduled:${scheduledFor}`}`;
 const attribution:GoalRunAttribution=source??{sourcePath:GOAL_RUN_SOURCE_PATHS.internalGoalTick,runId:crypto.randomUUID(),...(deliveryId?{}:{scheduledFor})};
 const claim={goalId,version:goal.version,status:'sending',sourcePath:attribution.sourcePath,runId:attribution.runId,...(attribution.jobRunId?{jobRunId:attribution.jobRunId}:{}),...(attribution.schedulerCredential?{schedulerCredential:attribution.schedulerCredential}:{}),...(deliveryId?{}:{scheduledFor})};
 const claimed=await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(sendKey,JSON.stringify(claim),Date.now()).run();
 if(!claimed.meta.changes){
  const prior=await keyGet(sendKey);let state:Data|null=null;try{state=prior?JSON.parse(prior) as Data:null;}catch{/* Invalid claim remains closed. */}
  if(state?.goalId===goalId&&state.version===goal.version&&state.status==='sent')return 'sent';
  throw new TelegramDeliveryError(true);
 }
 const text=formatCheckin(goal);
 let remoteAccepted=false,provenanceSaved=false;
 try{
  // Re-read after the durable claim: a pause/edit that won before this point prevents send.
  const fenced=await getGoal(owner,goalId),latestJob=await get(owner,JOB_KIND,jobId);
  if(!fenced||fenced.status!=='active'||fenced.version!==goal.version||latestJob?.status!=='active'||(attribution.scheduledFor!==undefined&&latestJob.nextRunAt!==attribution.scheduledFor)){
   await db().prepare('DELETE FROM keys WHERE key=?').bind(sendKey).run();return 'inactive';
  }
  provenanceSaved=await persistGoalCheckinClaim(owner,goalId,jobId,goal.version,attribution,sendKey);
  if(!provenanceSaved){await db().prepare('DELETE FROM keys WHERE key=?').bind(sendKey).run();return 'inactive';}
  const sent=await telegramApi(owner,'sendMessage',{chat_id:prefs.telegramChatId,text,link_preview_options:{is_disabled:true}}) as Data;
  remoteAccepted=true;
  if(!Number.isSafeInteger(sent.message_id))throw new TelegramDeliveryError(true);
  try{await keySet(`goal-checkin:${owner}:${sent.message_id}`,JSON.stringify({id:goal.id,version:goal.version,chatId:String(prefs.telegramChatId),userId:String(prefs.telegramUserId)}));}
  catch{throw new TelegramDeliveryError(true);}
  await keySet(sendKey,JSON.stringify({...claim,status:'sent',messageId:sent.message_id}));
  await updateCheckinRun(owner,attribution,{status:'sent',completedAt:Date.now()});
  return 'sent';
 }catch(error){
  if(remoteAccepted||error instanceof TelegramDeliveryError&&error.uncertain){
   await keySet(sendKey,JSON.stringify({...claim,status:'uncertain'})).catch(()=>undefined);
   await updateCheckinRun(owner,attribution,{status:'uncertain',completedAt:Date.now()}).catch(()=>undefined);
   const deliveryError=error instanceof TelegramDeliveryError?error:new TelegramDeliveryError(true);
   throw new GoalCheckinAttributionError(attribution,deliveryError,true);
  }
  await db().prepare('DELETE FROM keys WHERE key=?').bind(sendKey).run().catch(()=>undefined);
  if(provenanceSaved){
   await updateCheckinRun(owner,attribution,{status:'failed',completedAt:Date.now()}).catch(()=>undefined);
   throw new GoalCheckinAttributionError(attribution,error,false);
  }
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
  const attribution:GoalRunAttribution={sourcePath:GOAL_RUN_SOURCE_PATHS.manualGoalCheck,runId:crypto.randomUUID()};
  const result=await sendGoalCheckin(owner,id,goal.jobId,version,requestId,attribution);
  if(result!=='sent'){await keySet(key,JSON.stringify({...record,status:'not_sent'}));throw new HttpError(409,result==='not_ready'?'Link Telegram before sending a check-in.':'This goal is no longer active.');}
  await keySet(key,JSON.stringify({...record,status:'sent',sourcePath:attribution.sourcePath,runId:attribution.runId}));return {sent:true};
 }catch(error){
  if(error instanceof HttpError)throw error;
  const attributed=error instanceof GoalCheckinAttributionError?error:null;
  const attribution=attributed?.attribution;
  await keySet(key,JSON.stringify({...record,status:attributed?.uncertain===false?'failed':'uncertain',...(attribution?{sourcePath:attribution.sourcePath,runId:attribution.runId}:{})})).catch(()=>undefined);
  if(attributed?.uncertain===false)throw new HttpError(502,'Telegram did not accept this check-in. You can try again.');
  throw new HttpError(503,'Check-in delivery is uncertain. Check Telegram before trying again.');
 }
}

/**
 * Reply handling for a message that answers a delivered check-in. A reply applies only to the exact goal revision and the paired owner.
 * Safety wording is checked before any goal operation so a goal update can never mask it. This is a narrow
 * keyword boundary for explicit imminent-danger or self-harm phrasing, not a complete or clinically reviewed
 * safety flow; anything it does not recognise returns 'unknown' and stays on the general reply route.
 */
export type CheckinReply=
 |{kind:'safety'}
 |{kind:'done'|'defer'|'skip'|'pause'|'stop'}
 |{kind:'partial'}
 |{kind:'victory'}
 |{kind:'missed-session'|'small-step';area:'study'|'workout'|null}
 |{kind:'struggling'}
 |{kind:'next-step';nextStep:string}
 |{kind:'cadence';schedule:JobSchedule;timeZone:string|null}
 |{kind:'tone';tone:Goal['tone']}
 |{kind:'unknown'};
const SAFETY_PATTERN=/\b(?:kill(?:ing)? myself|end(?:ing)? (?:my life|it all)|take my (?:own )?life|(?:want|going|plan(?:ning)?) to die|suicid(?:e|al)|self[- ]?harm(?:ing)?|(?:hurt|harm)(?:ing)? myself|don[’']?t want to (?:be alive|live|wake up)|no reason to live|better off dead)\b/i;
export const SAFETY_REPLY='If you are in immediate danger or thinking about harming yourself, please contact your local emergency services now, or reach a person you trust nearby. I can\u2019t monitor you or contact anyone for you, and nothing about the goal was changed. Come back to it whenever you want';
// Short whole-message progress or struggle replies only. Anything longer, mixed-clause or unrecognised is 'unknown' and
// stays on the general route, which carries the wellbeing guidance; these lists are deliberately narrow, not complete.
const PARTIAL_PATTERN=/^(?:i\s+)?(?:(?:did|got|managed)\s+(?:some|a bit|a little|half|part|most)(?:\s+of\s+it)?(?:\s+done)?|(?:some|most|half)\s+of\s+it|half(?:way)?(?:\s+there|\s+done)?|started(?:\s+it)?(?:\s+but\s+(?:ran out of time|didn[’']?t finish|couldn[’']?t finish|not finished))?|made\s+(?:some|a bit of|a little)\s+progress|partly(?:\s+done)?|partially(?:\s+done)?|almost(?:\s+done|\s+there)?)[.!\s]*$/i;
const STRUGGLING_PATTERN=/^(?:(?:i\s+)?(?:couldn[’']?t|could not|didn[’']?t|did not|haven[’']?t|have not)(?:\s+(?:do|get to|manage|finish|start))?(?:\s+it)?(?:\s+(?:yet|today|this week))?|(?:i(?:[’']m| am)\s+)?(?:too\s+(?:tired|busy|stressed|overwhelmed)|overwhelmed|stressed|struggling|behind|fell behind)(?:\s+(?:today|this week|right now|atm))?|no time(?:\s+(?:today|this week))?|not done(?:\s+yet)?|nope|no)(?:[,.]?\s*(?:too\s+(?:much|tired|busy|hard)|no time|sorry|stressed|overwhelmed|busy week|long day)(?:\s+(?:today|this week|right now))?)?[.!\s]*$/i;
// Fall-through hints for the one free-text field (a next step): a payload mentioning any of these is not stored and goes to
// the general route instead. This is a bounded hint list for storage, not a detector, and it does not claim completeness.
const CRISIS_HINT=/\b(?:bridge|overdose|pills|jump(?:ing)?|hang(?:ing)?|cut(?:ting)? myself|die|dying|dead|death|hurt|harm|kill|suicide|suicidal|end it|goodbye|can[’']?t go on|give up on (?:life|everything)|no point|not worth)\b/i;
export function classifyCheckinReply(text:string):CheckinReply{
 const t=text.trim();
 if(SAFETY_PATTERN.test(t))return {kind:'safety'};
 if(/^(?:done|finished|completed)[.!\s]*$/i.test(t))return {kind:'done'};
 if(/^(?:later|defer|not yet)[.!\s]*$/i.test(t))return {kind:'defer'};
 if(/^(?:skip|skip this)[.!\s]*$/i.test(t))return {kind:'skip'};
 if(/^(?:stop|(?:please )?(?:stop (?:these |my |the )?(?:check-ins|reminders)|stop checking in|don[’']t check in anymore))[.!\s]*$/i.test(t))return {kind:'stop'};
 if(/^pause[.!\s]*$/i.test(t))return {kind:'pause'};
 // Revisions apply only when the whole reply is an explicit command or a standalone answer. Negations, questions,
 // quoted or trailing mentions and mixed intent never match these anchored forms, so they stay on the general route.
 const step=/^(?:(?:new|change|update|make|set)(?:\s+(?:the|my))?\s+)?next step\s*(?::|\s+is\b|\s+to\b|\s+should be\b)\s*:?\s*(.+)$/i.exec(t);
 if(step){const nextStep=step[1].trim();if(nextStep&&nextStep.length<=500&&!/\?$/.test(nextStep)&&!CRISIS_HINT.test(nextStep))return {kind:'next-step',nextStep};return {kind:'unknown'};}
 const everyday=/^(?:(?:please )?(?:check in(?: on me)?|move (?:my |the )?check-ins to|change (?:my |the )?check-ins to)\s+)?((?:(?:every|each) (?:day|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)|on (?:Sundays|Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays)) at \d{1,2}(?::\d\d)?\s*(?:am|pm)?(?:\s+(?:in\s+)?[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)?)[.!]?$/i.exec(t);
 if(everyday){
   const schedule=explicitCadence(everyday[1]);
   if(!schedule)return {kind:'unknown'};
   const timeZone=explicitTimeZone(everyday[1]);
   if(everyday[1].includes('/')&&!timeZone)return {kind:'unknown'};
   return {kind:'cadence',schedule: schedule.type==='weekly'?{type:'weekly',weekday:schedule.weekday!,time:schedule.time}:{type:'daily',time:schedule.time},timeZone};
 }
 const plainTone=requestedTone(t);
 if(plainTone)return {kind:'tone',tone:plainTone};
 const missed=/^I (?:missed|skipped|didn[’']t (?:make it to|manage|get to)) (?:my |the )?(study session|revision session|workout|run|gym session)(?: (?:today|yesterday|this week))?[.!]*$/i.exec(t);
 if(missed)return {kind:'missed-session',area:/study|revision/i.test(missed[1])?'study':'workout'};
 if(/^(?:(?:(?:can|could) you (?:suggest|give me)|what(?:[’']s| is)|help me (?:choose|find)|(?:please )?(?:suggest|give me)) )?(?:a|one) (?:small|smaller|tiny|gentle) (?:next )?step(?: for (?:studying|my workout))?[?!\.]*$/i.test(t))return {kind:'small-step',area:/studying/i.test(t)?'study':/workout/i.test(t)?'workout':null};
 if(/^(?:I (?:finished|completed) (?:my (?:first )?(?:workout|run|study session|practice set|5k)|the practice questions)|I (?:passed my exam|went for my run|did it)|I finally (?:went to the gym|submitted my assignment))[.!]*$/i.test(t))return {kind:'victory'};
 const cadenceCommand=/^(?:please\s+)?(?:(?:change|switch|move|set|make|update)(?:\s+(?:it|them|my|the))?(?:\s+(?:check-?ins?|schedule|cadence|time|reminders?))?\s+to\s+)?((?:daily(?:\s+at)?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|weekly(?:\s+on)?\s+(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)(?:\s+(?:in\s+|time\s+zone\s*[:=]?\s*)?[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)?)\s*(?:please)?\s*[.!]?$/i.exec(t);
 if(cadenceCommand){
  const cadence=explicitCadence(cadenceCommand[1]);
  if(cadence)return {kind:'cadence',schedule:cadence.type==='weekly'?{type:'weekly',time:cadence.time,weekday:cadence.weekday??0}:{type:'daily',time:cadence.time},timeZone:explicitTimeZone(cadenceCommand[1])};
  return {kind:'unknown'};
 }
 const toneMatch=/^(?:please\s+)?(?:(?:tone|be|go)\s*:?\s*(?:more\s+)?|(?:change|switch|set|make)(?:\s+(?:it|the|my))?(?:\s+tone)?\s+to\s+)?(gentle|direct)(?:\s+tone)?\s*(?:please)?\s*[.!]?$/i.exec(t);
 if(toneMatch)return {kind:'tone',tone:toneMatch[1].toLowerCase() as Goal['tone']};
 // A count reports progress, never completion. A separate explicit response changes the goal.
 const count=/^(?:i\s+)?(?:did|finished|completed|read|managed)\s+(\d{1,3})\s+(?:of|out of)\s+(\d{1,3})\s+(?:(?:practice|revision|study|workout|training)\s+)?(?:questions?|problems?|pages?|chapters?|sessions?|sets?|runs?|walks?)[.!\s]*$/i.exec(t);
 if(count&&Number(count[1])>0&&Number(count[1])<Number(count[2]))return {kind:'partial'};
 if(/^(?:(?:an?|my)\s+)?(?:exam week|revision|coursework|work shifts?|practice|training)\s+(?:got in the way|took longer than expected)[.!\s]*$/i.test(t))return {kind:'struggling'};
 if(PARTIAL_PATTERN.test(t))return {kind:'partial'};
 if(STRUGGLING_PATTERN.test(t))return {kind:'struggling'};
 return {kind:'unknown'};
}
const weekdayNames=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function describeSchedule(schedule:JobSchedule,timeZone:string){
 return schedule.type==='weekly'?`weekly on ${weekdayNames[schedule.weekday??0]} at ${schedule.time} (${timeZone})`:`daily at ${schedule.time} (${timeZone})`;
}

export async function answerGoalCheckin(owner:string,replyTo:number,chatId:string,userId:string,text:string){
 const reply=classifyCheckinReply(text);
 if(reply.kind==='unknown')return null;
 const raw=await keyGet(`goal-checkin:${owner}:${replyTo}`);if(!raw)return null;
 let binding:Data;try{binding=JSON.parse(raw) as Data;}catch{return null;}
 if(binding.chatId!==chatId||binding.userId!==userId||typeof binding.id!=='string'||typeof binding.version!=='string')return null;
 const rebind=async(version:string)=>{await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(JSON.stringify({...binding,version}),Date.now(),`goal-checkin:${owner}:${replyTo}`,raw).run();};
 return applyCheckinReply(owner,{id:binding.id,version:binding.version},reply,rebind);
}

/** On the web the signed-in owner responds to the displayed goal/receipt pair.
 * A null run represents the web check-in shown before its first delivery. */
export async function answerWebGoalCheckin(owner:string,id:string,input:Data,turn?:TurnFence,onRevision?:(version:string)=>Promise<void>){
 const text=clean(input.text,'a check-in reply',500);
 const goal=await getGoal(owner,id);
 if(!goal)throw new HttpError(404,'Goal not found.');
 if(goal.status!=='active'||input.version!==goal.version)throw new HttpError(409,'This goal changed. Refresh before replying.');
 if(input.runId!==null&&(typeof input.runId!=='string'||!input.runId||input.runId.length>200))throw new HttpError(400,'Choose the current check-in.');
 const latest=await db().prepare(latestCheckinId).bind(owner,id).first<{id:string}>();
 if((latest?.id??null)!==input.runId)throw new HttpError(409,'A newer check-in is available. Refresh before replying.');
 const reply=classifyCheckinReply(text);
 if(reply.kind==='unknown')return {answer:'Your goal is still open. Tell me how it went, or type “next step:” followed by a change'};
 return {answer:await applyCheckinReply(owner,{id,version:goal.version},reply,onRevision,input.runId,turn)};
}

export function smallGoalStep(goal:{title:string;nextStep:string},area:'workout'|'study'|null){
 const context=goal.title+' '+goal.nextStep;
 const selected=area??(/\b(?:run|running|workout|gym|training)\b/i.test(context)?'workout':/\b(?:study|studying|revision|revise|exam|assignment)\b/i.test(context)?'study':null);
 return selected==='workout'?'Put your kit by the door':selected==='study'?'Open your notes and choose one question':'Set aside two minutes for the first part of your next step';
}

async function applyCheckinReply(owner:string,binding:{id:string;version:string},reply:Exclude<CheckinReply,{kind:'unknown'}>,rebind?:(version:string)=>Promise<void>,webRunId?:string|null,turn?:TurnFence){
 if(reply.kind==='safety')return SAFETY_REPLY;
 if(reply.kind==='victory'||reply.kind==='missed-session'||reply.kind==='small-step'){
  const goal=await getGoal(owner,binding.id);
  if(!goal || goal.status!=='active' || goal.version!==binding.version)return 'This goal changed. Open it again for a current check-in.';
  if(reply.kind==='victory')return goal.tone==='gentle'?'That is worth celebrating. What helped today? Your next check-in stays scheduled.':'Nice work. What helped you follow through? The next check-in stays scheduled.';
  const suggestion=smallGoalStep(goal,reply.area);
  const lead=reply.kind==='missed-session'?(goal.tone==='gentle'?'Plans change. You can start again when you are ready. ':'You can restart with one manageable action. '):'';
  return lead+'One small next step: '+suggestion+'. If it fits, reply “next step: '+suggestion+'”. Your current plan is still in place.';
 }
 if(reply.kind==='partial')return 'Progress counts, and nothing is recorded yet. Reply done to mark it, later to pick it up next time, or send next step: followed by a smaller step';
 if(reply.kind==='struggling')return 'That is ok, a missed step is not a failure. Want a smaller next step? Reply next step: followed by it, or later and we pick it up next time';
 const changed='That check-in changed. Open your goal in Morning brief';
 // Revision contract: every reply mutation is conditional on the bound version (changeGoal's guarded UPDATE), so a reply
 // to an older check-in can never change a goal revised elsewhere. After a success the binding advances to the version the
 // reply produced, conditionally on the binding still being the one read, so a racing or out-of-order reply loses with 409.
 if(reply.kind==='next-step'||reply.kind==='cadence'||reply.kind==='tone'){
  const input:Data=reply.kind==='next-step'?{nextStep:reply.nextStep}:reply.kind==='tone'?{tone:reply.tone}:{schedule:reply.schedule,...(reply.timeZone?{timeZone:reply.timeZone}:{})};
  let updated:Goal;
  try{updated=await changeGoal(owner,binding.id,{operation:'edit',version:binding.version,...input},Date.now(),false,webRunId,turn);}
  catch(error){if(webRunId!==undefined)throw error;if(error instanceof HttpError&&[400,404,409].includes(error.status))return error.status===400?error.message.replace(/\.$/,''):changed;throw error;}
  await rebind?.(updated.version);
  return reply.kind==='next-step'?`Updated. Next step: ${updated.nextStep}`:reply.kind==='tone'?`Tone set to ${updated.tone}`:`Check-ins now ${describeSchedule(updated.schedule,updated.timeZone)}${updated.status==='active'?'':'. Resume them in Goals when you are ready'}`;
 }
 const operation=reply.kind;
 let updated:Goal;
 try{updated=await changeGoal(owner,binding.id,{operation,version:binding.version},Date.now(),true,webRunId,turn);}
 catch(error){if(webRunId!==undefined)throw error;if(error instanceof HttpError&&[404,409].includes(error.status))return changed;throw error;}
 await rebind?.(updated.version);
 return operation==='done'?'Marked done, and check-ins are paused':operation==='stop'?'Future check-ins stopped. You can resume them in Goals.':operation==='pause'?'Check-ins paused. You can resume them in Goals.':operation==='defer'?'No worries, we can pick it up next time':'Skipped this check-in';
}

export type ChatGoalBinding={id:string;version:string;runId:string|null;expires:number};
export function chatGoalBinding(goal:Goal,runId:string|null):ChatGoalBinding{
 return {id:goal.id,version:goal.version,runId,expires:Date.now()+30*60_000};
}

const openGoalPattern=/^(?:please )?(?:open|check in on|check in with|review) my goal (.{1,124})$/i;
export function isGoalConversationTurn(text:string,binding:ChatGoalBinding|undefined){
 return openGoalPattern.test(text.trim())||!!binding&&classifyCheckinReply(text).kind!=='unknown';
}

export async function goalConversationTurn(owner:string,text:string,binding:ChatGoalBinding|undefined,turn?:TurnFence){
 const open=openGoalPattern.exec(text.trim());
 if(open){
  const title=open[1].trim().replace(/[.!?]$/,'').replace(/^["“]|["”]$/g,'').trim();
  const rows=await db().prepare("SELECT id FROM records WHERE owner=? AND kind='accountability-goal' AND json_extract(data,'$.status')='active' AND lower(json_extract(data,'$.title'))=lower(?) LIMIT 2").bind(owner,title).all<{id:string}>();
  if(rows.results.length!==1)return {summary:'I could not identify one active goal with that title. Open the intended goal in Goals.',binding:null};
  const goal=await getGoal(owner,rows.results[0]!.id);
  if(!goal || goal.status!=='active')return {summary:'This goal changed. Open the intended goal in Goals.',binding:null};
  const receipt=await db().prepare(latestCheckinId).bind(owner,goal.id).first<{id:string}>();
  return {summary:'Checking in on '+goal.title+'. Next step: '+goal.nextStep+'. How did it go?',binding:chatGoalBinding(goal,receipt?.id??null)};
 }
 if(!binding)return null;
 const reply=classifyCheckinReply(text);
 if(reply.kind==='unknown')return null;
 if(binding.expires<=Date.now())return {summary:'This check-in expired. Open your goal again before replying.',binding:null};
 try{
  let version=binding.version;
  const response=await answerWebGoalCheckin(owner,binding.id,{text,version,runId:binding.runId},turn,async value=>{version=value;});
  const closed=['stop','pause','done'].includes(reply.kind);
  return {summary:response.answer,binding:closed?null:{...binding,version,expires:Date.now()+30*60_000}};
 }catch(error){
  if(error instanceof HttpError && [404,409].includes(error.status))return {summary:'This goal or its latest check-in changed. Open the goal again before replying.',binding:null};
  throw error;
 }
}
