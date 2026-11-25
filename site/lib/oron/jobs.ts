import type {SchedulerCaller} from './scheduler-ingress';
import {db,get,keyGet,list,put,runtime,settings,type Data,type RecordItem} from './store';
import {HttpError} from './auth';
import {sendPlainText,sendReply,TelegramDeliveryError} from './telegram';
import {addLocalDays,isQuietTime,localDateTime,validClockTime,validTimeZone,zonedTimeToUtc,type QuietHours} from './schedule-time';
import {emitEvent,eventId,readEvent} from './events';
import {dismissNotice,noticeId} from './event-consumer';

/**
 * Durable typed jobs (B2a). One owner-reviewed record per job, one run record per
 * scheduled occurrence. The service tick is the only executor: it claims an occurrence
 * with a leased run record (duplicate ticks and restarts cannot double-deliver), honours
 * quiet hours and the missed-tick policy, and records delivery state including uncertain
 * Telegram sends, which block any resend of that occurrence until the owner acknowledges.
 * Jobs carry only owner-authored text or prompts; nothing here grants write authority.
 */
export const JOB_KIND='job';
export const JOB_RUN_KIND='job-run';
export const JOB_LIMITS={maxActiveJobs:50,maxTitleChars:120,maxTextChars:4_000,leaseMs:4*60_000,missedGraceMs:30*60_000,maxRunsListed:20,maxDailyRuns:50,maxDeferrals:6} as const;

export type JobSchedule={type:'once';date:string;time:string}|{type:'daily';time:string}|{type:'weekly';weekday:number;time:string};
export type JobAction={type:'reminder';text:string}|{type:'prompt';prompt:string}|{type:'skill-improve'}|{type:'accountability';goalId:string};
export type JobStatus='active'|'paused'|'cancelled'|'completed';
export type MissedPolicy='catch_up_once'|'skip';
export type Job=RecordItem&{
 title:string;schedule:JobSchedule;action:JobAction;timeZone:string;respectQuietHours:boolean;missedPolicy:MissedPolicy;
 status:JobStatus;nextRunAt:number|null;lastRunAt?:number;lastRunStatus?:JobRunStatus;runCount:number;deferrals?:number;
 /** Where the owner authored the job; only owner channels may create or change jobs. */
 source:'web'|'telegram';
};
export type JobRunStatus='running'|'sent'|'failed'|'uncertain'|'skipped'|'deferred';
export const GOAL_RUN_SOURCE_PATHS={
 schedulerIngress:'/api/scheduler/tick',serviceTick:'/api/service/tick',serviceGoals:'/api/service/goals',automationTick:'/api/automation/tick',
 mcpRunUpdates:'/mcp/tools/call#oron_run_updates',mcpCheckGoals:'/mcp/tools/call#oron_check_goals',manualGoalCheck:'/api/goals/:goalId (operation=check)',
 internalServiceTick:'/internal/serviceTick',internalGoalTick:'/internal/serviceGoalTick',
} as const;
export type GoalRunSourcePath=typeof GOAL_RUN_SOURCE_PATHS[keyof typeof GOAL_RUN_SOURCE_PATHS];
export type GoalRunCredentialEvidence={credentialLabel:'Oron wake-up scheduler credential';requestNonce:string;signedTimestamp:number;caller?:SchedulerCaller};
export type GoalRunAttribution={sourcePath:GoalRunSourcePath;runId:string;scheduledFor?:number;jobRunId?:string;schedulerCredential?:GoalRunCredentialEvidence};
export type JobExecutionContext=GoalRunAttribution;
export type JobRunBody={jobId:string;scheduledFor:number;status:JobRunStatus;startedAt:number;leaseUntil?:number|null;sentAt?:number;error?:string;acknowledgedAt?:number;reason?:string;attempts:number;goalCheckinSourcePath?:GoalRunSourcePath;goalCheckinRunId?:string;goalCheckinCredentialLabel?:GoalRunCredentialEvidence['credentialLabel'];goalCheckinRequestNonce?:string;goalCheckinSignedTimestamp?:number};
export type JobRun=JobRunBody&{id:string;createdAt:number;updatedAt:number};

export const jobRunId=(jobId:string,scheduledFor:number)=>`job-run:${jobId}:${scheduledFor}`;

export function nextOccurrence(schedule:JobSchedule,timeZone:string,after:number):number|null{
 if(schedule.type==='once'){const at=zonedTimeToUtc(schedule.date,schedule.time,timeZone);return at>after?at:null;}
 const local=localDateTime(after,timeZone);
 for(let day=0;day<8;day++){
  const date=addLocalDays(local.date,day);
  if(schedule.type==='weekly'){const weekday=new Date(`${date}T12:00:00Z`).getUTCDay();if(weekday!==schedule.weekday)continue;}
  const at=zonedTimeToUtc(date,schedule.time,timeZone);
  if(at>after)return at;
 }
 return null;
}

function normalizeQuietHours(value:unknown):QuietHours{
 const hours=value&&typeof value==='object'?value as Record<string,unknown>:{};
 return {start:validClockTime(hours.start)?hours.start:'22:00',end:validClockTime(hours.end)?hours.end:'07:00'};
}
function quietHoursEnd(timestamp:number,timeZone:string,hours:QuietHours):number{
 const current=localDateTime(timestamp,timeZone);
 const date=hours.start>hours.end&&current.time>=hours.start?addLocalDays(current.date,1):current.date;
 return zonedTimeToUtc(date,hours.end,timeZone);
}


/** json_set with JSON-encoded values, so a null keeps the key and clears it (a merge patch would drop it). */
function jsonSet(patch:Data){const keys=Object.keys(patch);return {sql:`json_set(data${keys.map(key=>`,'$.${key}',json(?)`).join('')})`,values:keys.map(key=>JSON.stringify(patch[key]??null))};}

export type JobInput={title:unknown;schedule:unknown;action:unknown;timeZone?:unknown;respectQuietHours?:unknown;missedPolicy?:unknown;source?:unknown};

export function validateJobInput(input:JobInput,fallbackZone:string):Pick<Job,'title'|'schedule'|'action'|'timeZone'|'respectQuietHours'|'missedPolicy'|'source'>{
 const title=typeof input.title==='string'?input.title.replace(/\s+/g,' ').trim():'';
 if(!title||title.length>JOB_LIMITS.maxTitleChars)throw new HttpError(400,'Give the job a short title.');
 const timeZone=input.timeZone===undefined?fallbackZone:input.timeZone;
 if(!validTimeZone(timeZone))throw new HttpError(400,'Choose a valid time zone.');
 const schedule=input.schedule as Data|null;
 if(!schedule||typeof schedule!=='object'||!validClockTime(schedule.time))throw new HttpError(400,'Choose a valid schedule time (HH:MM).');
 let parsed:JobSchedule;
 if(schedule.type==='once'){if(typeof schedule.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(schedule.date)||Number.isNaN(Date.parse(`${schedule.date}T00:00:00Z`)))throw new HttpError(400,'Choose a valid date (YYYY-MM-DD).');parsed={type:'once',date:schedule.date,time:schedule.time};}
 else if(schedule.type==='daily')parsed={type:'daily',time:schedule.time};
 else if(schedule.type==='weekly'){if(!Number.isInteger(schedule.weekday)||schedule.weekday<0||schedule.weekday>6)throw new HttpError(400,'Choose a weekday from 0 (Sunday) to 6 (Saturday).');parsed={type:'weekly',weekday:schedule.weekday,time:schedule.time};}
 else throw new HttpError(400,'Choose a once, daily or weekly schedule.');
 const action=input.action as Data|null;
 if(!action||typeof action!=='object')throw new HttpError(400,'Choose what the job does.');
 let parsedAction:JobAction;
 if(action.type==='reminder'){const text=typeof action.text==='string'?action.text.trim():'';if(!text||text.length>JOB_LIMITS.maxTextChars)throw new HttpError(400,'Add the reminder text.');parsedAction={type:'reminder',text};}
 else if(action.type==='prompt'){const prompt=typeof action.prompt==='string'?action.prompt.trim():'';if(!prompt||prompt.length>JOB_LIMITS.maxTextChars)throw new HttpError(400,'Add the prompt text.');parsedAction={type:'prompt',prompt};}
 else if(action.type==='skill-improve')parsedAction={type:'skill-improve'};
 else throw new HttpError(400,'Jobs can send a reminder, run a prompt or propose skill improvements.');
 const missedPolicy=input.missedPolicy===undefined?'catch_up_once':input.missedPolicy;
 if(missedPolicy!=='catch_up_once'&&missedPolicy!=='skip')throw new HttpError(400,'Choose a missed-run policy.');
 const source=input.source===undefined?'web':input.source;
 if(source!=='web'&&source!=='telegram')throw new HttpError(400,'Unknown job source.');
 return {title,schedule:parsed,action:parsedAction,timeZone,respectQuietHours:input.respectQuietHours!==false,missedPolicy,source};
}

export async function createJob(owner:string,input:JobInput,now=Date.now()):Promise<Job>{
 const prefs=await settings(owner);
 const fields=validateJobInput(input,validTimeZone(prefs.timeZone)?prefs.timeZone:'Europe/London');
 const active=(await list(owner,JOB_KIND,200)).filter(job=>job.status==='active'||job.status==='paused');
 if(active.length>=JOB_LIMITS.maxActiveJobs)throw new HttpError(409,'Too many scheduled jobs. Cancel one first.');
 const nextRunAt=nextOccurrence(fields.schedule,fields.timeZone,now);
 if(nextRunAt===null)throw new HttpError(400,'That time has already passed.');
 return await put(owner,JOB_KIND,{...fields,status:'active',nextRunAt,runCount:0} satisfies Omit<Job,'id'|'createdAt'|'updatedAt'>) as Job;
}

export async function getJob(owner:string,id:string){return await get(owner,JOB_KIND,id) as Job|null;}

export async function listJobs(owner:string){
 const jobs=await list(owner,JOB_KIND,200) as Job[];
 return jobs.sort((a,b)=>(a.nextRunAt??Infinity)-(b.nextRunAt??Infinity)||a.createdAt-b.createdAt);
}

export async function listJobRuns(owner:string,jobId:string,limit=JOB_LIMITS.maxRunsListed):Promise<JobRun[]>{
 const rows=(await db().prepare(`SELECT * FROM records WHERE owner=? AND kind='${JOB_RUN_KIND}' AND json_extract(data,'$.jobId')=? ORDER BY json_extract(data,'$.scheduledFor') DESC LIMIT ?`).bind(owner,jobId,Math.min(limit,100)).all<{id:string;data:string;created_at:number;updated_at:number}>()).results||[];
 return rows.map(row=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}) as JobRun);
}

export async function jobDetail(owner:string,id:string){
 const job=await getJob(owner,id);if(!job)throw new HttpError(404,'Job not found.');
 return {job,runs:await listJobRuns(owner,id)};
}

async function transition(owner:string,id:string,from:JobStatus[],to:JobStatus,now:number,extra:Data={}):Promise<Job>{
 const job=await getJob(owner,id);if(!job)throw new HttpError(404,'Job not found.');
 if(!from.includes(job.status))throw new HttpError(409,`This job is ${job.status}.`);
 const set=jsonSet({status:to,...extra});
 const updated=await db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_KIND}' AND id=? AND json_extract(data,'$.status')=?`).bind(...set.values,now,owner,id,job.status).run();
 if(!updated.meta.changes)throw new HttpError(409,'The job changed; reload and try again.');
 return (await getJob(owner,id))!;
}
export const pauseJob=(owner:string,id:string,now=Date.now())=>transition(owner,id,['active'],'paused',now);
export const cancelJob=(owner:string,id:string,now=Date.now())=>transition(owner,id,['active','paused'],'cancelled',now,{nextRunAt:null});
export async function resumeJob(owner:string,id:string,now=Date.now()){
 const job=await getJob(owner,id);if(!job)throw new HttpError(404,'Job not found.');
 // Resuming never replays occurrences missed while paused.
 const nextRunAt=nextOccurrence(job.schedule,job.timeZone,now);
 if(nextRunAt===null)return transition(owner,id,['paused'],'completed',now,{nextRunAt:null});
 return transition(owner,id,['paused'],'active',now,{nextRunAt});
}

/** The owner confirms whether an uncertain delivery arrived; the occurrence is then closed and the job moves on. */
export async function acknowledgeRun(owner:string,jobId:string,runId:string,received:boolean,now=Date.now()){
 const run=await get(owner,JOB_RUN_KIND,runId) as JobRun|null;
 if(!run||run.jobId!==jobId)throw new HttpError(404,'Run not found.');
 // Acknowledgement is three writes (run, job, notice) and is resumable: a repeat for a run this owner already acknowledged
 // skips the writes that are done and finishes the rest, so a failed schedule or notice write is retried instead of 409.
 // The run transition itself is one conditional statement on the current 'uncertain' state (meta.changes), so two
 // concurrent answers cannot both win: the loser re-reads and is handled as a repeat of whatever was recorded.
 const decide=(current:JobRun)=>{
  const repeat=current.status!=='uncertain'&&typeof current.acknowledgedAt==='number';
  if(current.status!=='uncertain'&&!repeat)throw new HttpError(409,'Only an uncertain delivery can be acknowledged.');
  if(repeat&&(current.status==='sent')!==received)throw new HttpError(409,'This delivery was already acknowledged with the opposite answer.');
  return repeat;
 };
 let saved:JobRun;
 if(decide(run))saved=run;
 else{
  const patch:Data={status:received?'sent':'failed',acknowledgedAt:now,...(received?{sentAt:run.sentAt??now}:{error:'owner_reported_not_received'})};
  const set=jsonSet(patch);
  const taken=await db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='uncertain'`).bind(...set.values,now,owner,run.id).run();
  if(taken.meta.changes)saved={...run,...patch} as JobRun;
  else{
   const current=await get(owner,JOB_RUN_KIND,run.id) as JobRun|null;
   if(!current||current.jobId!==jobId)throw new HttpError(404,'Run not found.');
   if(!decide(current))throw new HttpError(409,'Only an uncertain delivery can be acknowledged.');
   saved=current;
  }
 }
 await releaseAcknowledgedSchedule(owner,jobId,run.scheduledFor,saved.status,now);
 // The acknowledgement is the owner's review of this occurrence: an open notice for it (deterministic id) is dismissed, including one that landed just before the acknowledgement.
 await dismissNotice(owner,noticeId(owner,eventId(owner,'job.run.uncertain',run.id)),now);
 return saved;
}

/**
 * Converge the goal-checkin-run attribution row with a job-run that is durably sent. Only the row this job-run was
 * linked to under the claim fence (goalCheckinRunId), still 'sending', for the same owner, goal, job and occurrence is
 * closed; recoveredAt is recorded, never a fabricated completion time. Re-runnable: a second call changes nothing.
 */
async function repairGoalCheckinProvenance(owner:string,job:Job,run:JobRun,now:number){
 if(job.action.type!=='accountability'||run.status!=='sent'||typeof run.goalCheckinRunId!=='string')return false;
 const result=await db().prepare(`UPDATE records SET data=json_set(data,'$.status','sent','$.recoveredAt',?),updated_at=? WHERE owner=? AND kind='goal-checkin-run' AND id=? AND json_extract(data,'$.status')='sending' AND json_extract(data,'$.goalId')=? AND json_extract(data,'$.jobId')=? AND json_extract(data,'$.scheduledFor')=?`)
  .bind(now,now,owner,run.goalCheckinRunId,job.action.goalId,job.id,run.scheduledFor).run();
 return !!result.meta.changes;
}

/**
 * Move a job held (or still pointing) at an acknowledged occurrence to its next occurrence. One guarded UPDATE per attempt:
 * it patches only nextRunAt/lastRunStatus (status completed when nothing follows) and applies only while the job is still
 * active, still at the held/same occurrence and unchanged since it was read (updated_at), so a pause, edit or newer schedule
 * in between is never overwritten and a next occurrence is never computed from stale settings (the exact schedule and
 * timeZone read are guarded too, since updated_at can collide within a millisecond). A lost race re-reads and
 * recomputes a bounded number of times; a job that moved on is left alone, which is also what a retry finds.
 */
async function releaseAcknowledgedSchedule(owner:string,jobId:string,scheduledFor:number,lastRunStatus:JobRunStatus,now:number){
 for(let attempt=0;attempt<3;attempt++){
  const job=await getJob(owner,jobId);
  if(!job||job.status!=='active'||!(job.nextRunAt===null||job.nextRunAt===scheduledFor))return false;
  const nextRunAt=nextOccurrence(job.schedule,job.timeZone,now);
  const set=jsonSet({nextRunAt,lastRunStatus,...(nextRunAt===null?{status:'completed'}:{})});
  const guard=job.nextRunAt===null?"json_extract(data,'$.nextRunAt') IS NULL":"json_extract(data,'$.nextRunAt')=?";
  // updated_at is milliseconds and can collide for same-millisecond edits, so the exact schedule and timeZone the next
  // occurrence was computed from are part of the guard as well.
  const result=await db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_KIND}' AND id=? AND json_extract(data,'$.status')='active' AND ${guard} AND updated_at=? AND json_extract(data,'$.schedule')=json(?) AND json_extract(data,'$.timeZone')=?`)
   .bind(...set.values,now,owner,jobId,...(job.nextRunAt===null?[]:[job.nextRunAt]),job.updatedAt,JSON.stringify(job.schedule),job.timeZone).run();
  if(result.meta.changes)return true;
 }
 throw new HttpError(409,'The schedule changed while it was being acknowledged. Try again.');
}

export type JobExecutor=(owner:string,job:Job,context?:JobExecutionContext)=>Promise<void>;
/** Persist provenance only after an accountability send claim passes its live goal/job fence. */
export async function persistGoalCheckinClaim(owner:string,goalId:string,jobId:string,expectedVersion:string,attribution:GoalRunAttribution,sendKey:string){
 const now=Date.now(),sequenceKey=`goal-checkin-seq:${owner}:${goalId}`;
 const sequenceRow=await db().prepare("INSERT INTO keys(key,value,updated_at) VALUES(?, '1', ?) ON CONFLICT(key) DO UPDATE SET value=CAST(keys.value AS INTEGER)+1,updated_at=excluded.updated_at RETURNING value").bind(sequenceKey,now).first<{value:string}>();
 const sequence=Number(sequenceRow?.value);if(!Number.isSafeInteger(sequence)||sequence<1)return false;
 const receipt={goalId,jobId,sourcePath:attribution.sourcePath,runId:attribution.runId,sequence,...(attribution.scheduledFor!==undefined?{scheduledFor:attribution.scheduledFor}:{}),...(attribution.schedulerCredential?{schedulerCredential:attribution.schedulerCredential}:{}),status:'sending',startedAt:now};
 const liveGoal=`EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='accountability-goal' AND id=? AND json_extract(data,'$.status')='active' AND json_extract(data,'$.version')=?)`;
 const liveJob=`EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='${JOB_KIND}' AND id=? AND json_extract(data,'$.status')='active'${attribution.scheduledFor!==undefined?" AND json_extract(data,'$.nextRunAt')=?":""})`;
 const runGuard=attribution.jobRunId?` AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='running' AND json_extract(data,'$.jobId')=? AND json_extract(data,'$.scheduledFor')=?)`:'';
 const claimGuard=`EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.runId')=? AND json_extract(value,'$.sourcePath')=? AND json_extract(value,'$.status')='sending') AND ${liveGoal} AND ${liveJob}`;
 const liveJobBindings=attribution.scheduledFor!==undefined?[owner,jobId,attribution.scheduledFor]:[owner,jobId];
 const runBindings=attribution.jobRunId?[owner,attribution.jobRunId,jobId,attribution.scheduledFor]:[];
 const insert=db().prepare(`INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'goal-checkin-run',?,?,? WHERE ${claimGuard}${runGuard}`)
  .bind(attribution.runId,owner,JSON.stringify(receipt),now,now,sendKey,attribution.runId,attribution.sourcePath,owner,goalId,expectedVersion,...liveJobBindings,...runBindings);
 if(attribution.jobRunId){
  const set=jsonSet({goalCheckinSourcePath:attribution.sourcePath,goalCheckinRunId:attribution.runId});
  const update=db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='running' AND json_extract(data,'$.jobId')=? AND json_extract(data,'$.scheduledFor')=? AND ${claimGuard}`)
   .bind(...set.values,now,owner,attribution.jobRunId,jobId,attribution.scheduledFor,sendKey,attribution.runId,attribution.sourcePath,owner,goalId,expectedVersion,...liveJobBindings);
  const [updated,inserted]=await db().batch([update,insert]);
  return updated?.meta.changes===1&&inserted?.meta.changes===1;
 }
 const inserted=await insert.run();return inserted.meta.changes===1;
}
/** The occurrence was not attempted (conversation busy): release it and keep the schedule for the next tick. */
export class JobDeferredError extends Error{constructor(message:string){super(message);this.name='JobDeferredError';}}
class JobSkippedError extends Error{}

async function defaultExecutor(owner:string,job:Job,context?:JobExecutionContext){
 if(job.action.type==='reminder'){await sendPlainText(owner,`Reminder: ${job.action.text}`);return;}
 if(job.action.type==='accountability'){
  const {sendGoalCheckin}=await import('./accountability');
  const outcome=await sendGoalCheckin(owner,job.action.goalId,job.id,undefined,undefined,context);
  if(outcome==='inactive')throw new JobSkippedError('The goal is paused or no longer current.');
  if(outcome==='not_ready')throw new JobDeferredError('Link your Telegram account to receive check-ins.');
  return;
 }
 if(job.action.type==='skill-improve'){
  // Background curation: proposals only, never promotion; a no-op while the opt-in is off.
  const {proposeImprovement,improvementEnabled}=await import('./skill-improvement');
  if(!await improvementEnabled(owner))return;
  for(const skill of await list(owner,'skill',50))if(skill.status==='active')await proposeImprovement(owner,skill.id).catch(()=>undefined);
  return;
 }
 const {ask}=await import('./agent');
 const {conversationStore}=await import('./conversations');
 const {executeTurn,turnAskOptions,turnFingerprint,TURN_LIMITS}=await import('./turns');
 const conversation=await conversationStore(db()).defaultConversation(owner);
 const key=`job:${job.id}:${job.nextRunAt}`;
 const prompt=`${job.action.prompt}\nThis is a scheduled job the owner set up ("${job.title}"). Answer from saved sources and connected reads only; propose no external action.`;
 const outcome=await executeTurn({owner,conversationId:conversation.id,key,requestHash:await turnFingerprint({owner,channel:'scheduled-job',key}),channel:'scheduled-job',retryFailed:true,waitMs:TURN_LIMITS.backgroundWaitMs},turn=>ask(owner,prompt,false,undefined,conversation.id,turnAskOptions(owner,turn,{allowAutoWeb:false,generatedPrompt:true})));
 const result=(outcome.kind==='completed'?outcome.result:outcome.kind==='replayed'?outcome.receipt:null) as {reply:unknown}|null;
 if(!result){if(outcome.kind==='queued'||outcome.kind==='pending')throw new JobDeferredError('The conversation is busy; the job will retry on the next tick.');throw new Error('The job outcome could not be confirmed.');}
 await sendReply(owner,result.reply);
}

/** Claim one occurrence: inserts the run record, or takes over a run whose lease expired. */
async function claimOccurrence(owner:string,job:Job,scheduledFor:number,now:number):Promise<JobRun|null>{
 const id=jobRunId(job.id,scheduledFor);
 const existing=await get(owner,JOB_RUN_KIND,id) as JobRun|null;
 if(existing){
  if(existing.status!=='running'){
   // Bookkeeping after a terminal run can fail mid-way (e.g. the schedule update overloaded after the run row was written):
   // the occurrence is never re-executed, and the schedule is repaired here instead of staying due forever.
   if(existing.status==='sent')await repairGoalCheckinProvenance(owner,job,existing,now);
   if(job.nextRunAt===scheduledFor)await advance(owner,job,existing.status==='uncertain'?'uncertain':existing.status,scheduledFor,now,existing.status==='uncertain');
   return null;
  }
  if((existing.leaseUntil||0)>now)return null;
  // A goal check-in writes a durable per-occurrence receipt before and after the Telegram call. Exactly 'sent' for this
  // owner, job, goal and occurrence proves acceptance, so the run is closed as sent and the schedule advanced; nothing is
  // resent. 'sending' or 'uncertain' proves nothing and falls through to the uncertain hold below.
  if(job.action.type==='accountability'){
   // A storage failure here propagates (the run keeps its lease and is re-examined next tick); only an absent or malformed receipt is unproven.
   const raw=await keyGet(`goal-send:${owner}:${job.id}:scheduled:${scheduledFor}`);
   let receipt:Data|null=null;try{receipt=raw?JSON.parse(raw) as Data:null;}catch{receipt=null;}
   if(receipt&&receipt.status==='sent'&&receipt.goalId===job.action.goalId){
    // The receipt carries no delivery timestamp, so the recovery time is recorded as such and sentAt is left unset.
    const closed=jsonSet({status:'sent',recoveredAt:now,error:'bookkeeping_recovered_from_receipt',leaseUntil:null});
    const taken=await db().prepare(`UPDATE records SET data=${closed.sql},updated_at=? WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='running' AND json_extract(data,'$.leaseUntil')=?`).bind(...closed.values,now,owner,id,existing.leaseUntil).run();
    if(taken.meta.changes){
     // The attribution row for the same claim is closed the same way. If this write or the advance fails, the next tick
     // finds a terminal sent run still pointing at this occurrence and repeats both repairs (idempotent, see above).
     if(receipt.runId===existing.goalCheckinRunId)await repairGoalCheckinProvenance(owner,job,{...existing,status:'sent'},now);
     await advance(owner,job,'sent',scheduledFor,now);await emitEvent(owner,{type:'job.run.sent',key:id,note:'bookkeeping_recovered_from_receipt',now});
    }
    return null;
   }
  }
  // A worker died mid-send: the outcome is unknown, so never resend this occurrence.
  const stale=jsonSet({status:'uncertain',error:'lease_expired_mid_run',leaseUntil:null});
  const taken=await db().prepare(`UPDATE records SET data=${stale.sql},updated_at=? WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.leaseUntil')=?`).bind(...stale.values,now,owner,id,existing.leaseUntil).run();
  // Hold the schedule exactly like a live uncertain delivery, so the owner's acknowledgement moves the job on.
  if(taken.meta.changes){
   if(existing.goalCheckinRunId)await db().prepare(`UPDATE records SET data=json_set(data,'$.status','uncertain','$.completedAt',?),updated_at=? WHERE owner=? AND kind='goal-checkin-run' AND id=? AND json_extract(data,'$.status')='sending'`).bind(now,now,owner,existing.goalCheckinRunId).run();
   await advance(owner,job,'uncertain',scheduledFor,now,true);await emitEvent(owner,{type:'job.run.uncertain',key:id,note:'lease_expired_mid_run',now});
  }
  return null;
 }
 const run:JobRunBody={jobId:job.id,scheduledFor,status:'running',startedAt:now,leaseUntil:now+JOB_LIMITS.leaseMs,attempts:1};
 const inserted=await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,'${JOB_RUN_KIND}',?,?,? WHERE EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='${JOB_KIND}' AND id=? AND json_extract(data,'$.status')='active' AND json_extract(data,'$.nextRunAt')=?)`).bind(id,owner,JSON.stringify(run),now,now,owner,job.id,scheduledFor).run();
 return inserted.meta.changes?{...run,id,createdAt:now,updatedAt:now}:null;
}

async function finishRun(owner:string,run:JobRun,patch:Partial<JobRun>,now:number){
 const set=jsonSet({...patch,leaseUntil:null});
 await db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='running'`).bind(...set.values,now,owner,run.id).run();
}

async function advance(owner:string,job:Job,status:JobRunStatus,ranAt:number,now:number,holdNext=false){
 const nextRunAt=holdNext?null:nextOccurrence(job.schedule,job.timeZone,Math.max(now,ranAt));
 const patch:Data={lastRunAt:ranAt,lastRunStatus:status,runCount:(job.runCount||0)+(status==='sent'||status==='uncertain'||status==='failed'?1:0),nextRunAt,deferrals:0};
 if(!holdNext&&nextRunAt===null)patch.status='completed';
 const set=jsonSet(patch);
 await db().prepare(`UPDATE records SET data=${set.sql},updated_at=? WHERE owner=? AND kind='${JOB_KIND}' AND id=? AND json_extract(data,'$.status')='active' AND json_extract(data,'$.nextRunAt')=?`).bind(...set.values,now,owner,job.id,job.nextRunAt).run();
}

export type JobsTickReport={due:number;sent:number;failed:number;uncertain:number;skipped:number;deferred:number;quietUntil?:number;noticesRecovered?:number};

async function tickJobsFor(owner:string,now:number,executor:JobExecutor,accountabilityOnly:boolean,sourcePath:GoalRunSourcePath,schedulerCredential?:GoalRunCredentialEvidence):Promise<JobsTickReport>{
 const prefs=await settings(owner);
 const hours=normalizeQuietHours(prefs.quietHours);
 const report:JobsTickReport={due:0,sent:0,failed:0,uncertain:0,skipped:0,deferred:0};
 const canDeliver=!!prefs.telegramChatId&&(!!prefs.telegramToken||!!runtime().TELEGRAM_BOT_TOKEN);
 const jobs=await listJobs(owner);
 const due=jobs.filter(job=>job.status==='active'&&job.nextRunAt!==null&&job.nextRunAt<=now&&(!accountabilityOnly||job.action.type==='accountability')).slice(0,JOB_LIMITS.maxDailyRuns);
 for(const job of due){
  report.due++;
  const scheduledFor=job.nextRunAt!;
  if(job.respectQuietHours&&isQuietTime(now,job.timeZone,hours)){report.deferred++;report.quietUntil=quietHoursEnd(now,job.timeZone,hours);continue;}
  // A run deferred by quiet hours is only late once quiet hours have ended.
  const effectiveDue=job.respectQuietHours&&isQuietTime(scheduledFor,job.timeZone,hours)?Math.max(scheduledFor,quietHoursEnd(scheduledFor,job.timeZone,hours)):scheduledFor;
  const missed=now-effectiveDue>JOB_LIMITS.missedGraceMs;
  if(missed&&job.missedPolicy==='skip'){
   const run=await claimOccurrence(owner,job,scheduledFor,now);
   if(!run)continue;
   await finishRun(owner,run,{status:'skipped',reason:'missed_tick'},now);
   await advance(owner,job,'skipped',scheduledFor,now);
   await emitEvent(owner,{type:'job.run.skipped',key:run.id,now});
   report.skipped++;continue;
  }
  if(!canDeliver||(job.action.type==='accountability'&&!prefs.telegramUserId)){report.deferred++;continue;}
  const run=await claimOccurrence(owner,job,scheduledFor,now);
  if(!run)continue;
  let delivered=false;
  try{
   const trustedSchedulerCredential=sourcePath===GOAL_RUN_SOURCE_PATHS.schedulerIngress&&schedulerCredential?.credentialLabel==='Oron wake-up scheduler credential'&&/^[a-f0-9]{16,64}$/.test(schedulerCredential.requestNonce)&&Number.isSafeInteger(schedulerCredential.signedTimestamp)?schedulerCredential:undefined;
   const context:JobExecutionContext|undefined=job.action.type==='accountability'?{sourcePath,runId:crypto.randomUUID(),jobRunId:run.id,scheduledFor,...(trustedSchedulerCredential?{schedulerCredential:trustedSchedulerCredential}:{})}:undefined;
   await executor(owner,job,context);
   delivered=true;
   await finishRun(owner,run,{status:'sent',sentAt:Date.now(),...(context?{goalCheckinSourcePath:sourcePath,goalCheckinRunId:context.runId}:{}),...(context?.schedulerCredential?{goalCheckinCredentialLabel:context.schedulerCredential.credentialLabel,goalCheckinRequestNonce:context.schedulerCredential.requestNonce,goalCheckinSignedTimestamp:context.schedulerCredential.signedTimestamp,...(context.schedulerCredential.caller?{goalCheckinCaller:context.schedulerCredential.caller}:{})}:{})},now);
   await advance(owner,job,'sent',scheduledFor,now);
   await emitEvent(owner,{type:'job.run.sent',key:run.id,now});
   report.sent++;
  }catch(error){
   // The message left for Telegram and only the bookkeeping failed: never record a delivery failure. The run keeps its
   // running lease; if the writes keep failing, lease expiry marks it uncertain and holds the schedule for the owner.
   if(delivered)throw error;
   if(error instanceof JobSkippedError){await finishRun(owner,run,{status:'skipped',reason:'goal_inactive'},now);await advance(owner,job,'skipped',scheduledFor,now);report.skipped++;continue;}
   if(error instanceof JobDeferredError&&(job.deferrals||0)<JOB_LIMITS.maxDeferrals){await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${JOB_RUN_KIND}' AND id=? AND json_extract(data,'$.status')='running'`).bind(owner,run.id).run();const bump=jsonSet({deferrals:(job.deferrals||0)+1});await db().prepare(`UPDATE records SET data=${bump.sql},updated_at=? WHERE owner=? AND kind='${JOB_KIND}' AND id=?`).bind(...bump.values,now,owner,job.id).run();report.deferred++;continue;}
   const attributionError=error instanceof GoalCheckinAttributionError?error:null;
   const uncertain=attributionError?attributionError.uncertain:error instanceof TelegramDeliveryError&&error.uncertain;
   const message=(attributionError?.cause instanceof Error?attributionError.cause.message:error instanceof Error?error.message:'job_failed').slice(0,160);
   await finishRun(owner,run,{status:uncertain?'uncertain':'failed',error:message,...(attributionError?{goalCheckinSourcePath:attributionError.attribution.sourcePath,goalCheckinRunId:attributionError.attribution.runId}:{})},now);
   // Uncertain: hold the schedule until the owner confirms, so one occurrence can never be sent twice.
   await advance(owner,job,uncertain?'uncertain':'failed',scheduledFor,now,uncertain);
   await emitEvent(owner,{type:uncertain?'job.run.uncertain':'job.run.failed',key:run.id,note:message,now});
   if(uncertain)report.uncertain++;else report.failed++;
  }
 }
 if(!accountabilityOnly){const recovered=await recoverUncertainNotices(owner,jobs,now);if(recovered)report.noticesRecovered=recovered;}
 return report;
}

/**
 * The owner notice for an uncertain run is a best-effort event write after the run is held. A held job is already in
 * the per-tick job list (active, schedule held, last run uncertain), so a missing event is re-recorded from it on each
 * clean general pass: the event id and the notice id are deterministic and inserted with OR IGNORE, so this never
 * duplicates a notice or reopens a dismissed one, and nothing is scanned beyond the jobs already read.
 */
async function recoverUncertainNotices(owner:string,jobs:Job[],now:number){
 let recovered=0;
 for(const job of jobs){
  if(job.status!=='active'||job.nextRunAt!==null||job.lastRunStatus!=='uncertain'||typeof job.lastRunAt!=='number')continue;
  const runId=jobRunId(job.id,job.lastRunAt);
  if(await readEvent(owner,eventId(owner,'job.run.uncertain',runId)))continue;
  const run=await get(owner,JOB_RUN_KIND,runId) as JobRun|null;
  if(!run||run.status!=='uncertain')continue;
  const recorded=await emitEvent(owner,{type:'job.run.uncertain',key:runId,note:run.error||'uncertain',now});
  if(recorded&&!recorded.duplicate)recovered++;
 }
 return recovered;
}

export class GoalCheckinAttributionError extends Error{
 readonly attribution:GoalRunAttribution;
 readonly cause:unknown;
 readonly uncertain:boolean;
 constructor(attribution:GoalRunAttribution,cause:unknown,uncertain:boolean){super(cause instanceof Error?cause.message:'Goal check-in delivery failed.');this.name='GoalCheckinAttributionError';this.attribution=attribution;this.cause=cause;this.uncertain=uncertain;}
}
export function tickJobs(owner:string,now=Date.now(),executor:JobExecutor=defaultExecutor,sourcePath:GoalRunSourcePath=GOAL_RUN_SOURCE_PATHS.internalServiceTick,schedulerCredential?:GoalRunCredentialEvidence){return tickJobsFor(owner,now,executor,false,sourcePath,schedulerCredential);}
/** Isolated F02 scheduler path: it can deliver only explicitly configured goal check-ins. */
export function tickAccountabilityJobs(owner:string,now=Date.now(),sourcePath:GoalRunSourcePath=GOAL_RUN_SOURCE_PATHS.internalGoalTick,schedulerCredential?:GoalRunCredentialEvidence){return tickJobsFor(owner,now,defaultExecutor,true,sourcePath,schedulerCredential);}

export async function jobsSummary(owner:string,now=Date.now()){
 const jobs=await listJobs(owner);
 const uncertainRows=(await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind='${JOB_RUN_KIND}' AND json_extract(data,'$.status')='uncertain' ORDER BY created_at DESC LIMIT 20`).bind(owner).all<{id:string;data:string}>()).results||[];
 const uncertainList=uncertainRows.map(row=>{const run=JSON.parse(row.data) as JobRunBody;return {runId:row.id,jobId:run.jobId,scheduledFor:run.scheduledFor};});
 const uncertain=uncertainList.length;
 const lastTick=await keyGet('last-service-tick:'+owner);
 return {active:jobs.filter(j=>j.status==='active').length,paused:jobs.filter(j=>j.status==='paused').length,overdue:jobs.filter(j=>j.status==='active'&&j.nextRunAt!==null&&j.nextRunAt<now-JOB_LIMITS.missedGraceMs).length,uncertainRuns:Number(uncertain),uncertain:uncertainList,lastTick,nextRunAt:jobs.find(j=>j.status==='active'&&j.nextRunAt!==null)?.nextRunAt??null};
}
