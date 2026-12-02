// Durable wake-up engine for the Vercel Queue candidate. One chain of delayed messages (the pacemaker) is owned by one
// generation at a time; each wake first records and publishes its successor (the outbox), then runs the lanes that are due.
// Every decision is one conditional statement on `keys`, so duplicate deliveries, retries and crashes converge on one sender.
import {LIMITS,type LaneName,type SchedulerConfig,type SchedulerSql,type WakeMessage,type WakePublisher} from './contract';
import {sendLane,type LaneResult} from './sender';

const CONTROL='vercel-scheduler:control',CHAIN='vercel-scheduler:chain',LANE='vercel-scheduler:lane:';
type Control={generation:number;status:'active'|'stopped';token:string;deploymentId:string;startedAt:number};
type Chain={generation:number;seq:number;dueAt:number;claimedAt:number;repairs:number;outbox:{seq:number;dueAt:number;publishedAt:number|null}};
type Lane={runs:number;lastAt:number|null;lastStatus:string;failures:number;backoffMs:number;nextAt:number;generation:number;lastSeq:number;
 lastDurationMs:number|null;lastHttpStatus:number|null;lastFailure:{phase:string;category:string}|null;lastCounts:Record<string,number>|null;
 inFlight:{id:string;startedAt:number;leaseUntil:number}|null};
const emptyLane=():Lane=>({runs:0,lastAt:null,lastStatus:'never',failures:0,backoffMs:0,nextAt:0,generation:0,lastSeq:0,lastDurationMs:null,lastHttpStatus:null,lastFailure:null,lastCounts:null,inFlight:null});

export type LaneOutcome={lane:LaneName;action:'sent'|'in_flight'|'already_run'|'backoff'|'contended'|'lease_lost';status?:string};
export type WakeOutcome={kind:'disabled'|'stale'|'processed'|'resumed';reason?:string;published?:boolean;lanes?:LaneOutcome[]};
/** Thrown after the lanes ran when the successor could not be published, so the queue redelivers this wake and the outbox is retried. */
export class WakePublishError extends Error{constructor(){super('The next wake was not published.');this.name='WakePublishError';}}
export type EngineDeps={sql:SchedulerSql;publish:WakePublisher;config:SchedulerConfig;fetchImpl?:typeof fetch;now?:()=>number;log?:(line:string)=>void;randomId?:()=>string};

export function createWakeupEngine({sql,publish,config,fetchImpl=globalThis.fetch,now=Date.now,log=console.log,randomId=()=>crypto.randomUUID()}:EngineDeps){
 const usable=()=>config.enabled&&config.problems.length===0;
 async function read<T>(key:string){const row=await sql.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>();if(!row)return {raw:null,value:null};try{return {raw:row.value,value:JSON.parse(row.value) as T};}catch{return {raw:row.value,value:null};}}
 /** Compare-and-swap on the whole stored value: exactly one of several concurrent writers sees `changes===1`. */
 async function swap(key:string,raw:string|null,next:unknown){
  const value=JSON.stringify(next),at=now();
  const done=raw===null?await sql.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key,value,at).run()
   :await sql.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value,at,key,raw).run();
  return done.meta.changes>0;
 }
 function nextDue(due:number,at:number){const next=due+config.interval;return next>at?next:due+(Math.floor((at-due)/config.interval)+1)*config.interval;}
 const owns=(control:Control|null,message:{generation:number;token:string})=>!!control&&control.status==='active'&&control.generation===message.generation&&control.token===message.token&&control.deploymentId===config.deploymentId;

 /** Publishes the recorded successor unless it is already marked published. Returns false when the queue did not accept it. */
 async function publishOutbox(control:Control){
  const chain=await read<Chain>(CHAIN);
  if(!chain.value||chain.value.generation!==control.generation)return true;
  if(chain.value.outbox.publishedAt!==null)return true;
  const {seq,dueAt}=chain.value.outbox;
  for(let attempt=0;attempt<LIMITS.publishAttempts;attempt++){
   try{
    await publish({v:1,generation:control.generation,seq,dueAt,token:control.token},{delaySeconds:Math.ceil(Math.max(0,dueAt-now())/1000),retentionSeconds:LIMITS.retentionSeconds});
    // Losing this swap means another delivery already moved the chain on; the message is out either way.
    await swap(CHAIN,chain.raw,{...chain.value,outbox:{seq,dueAt,publishedAt:now()}});
    return true;
   }catch(error){log(JSON.stringify({event:'vercel_wake_publish_failed',seq,attempt:attempt+1,error:error instanceof Error?error.name:'unknown'}));}
  }
  return false;
 }

 async function runLane(lane:LaneName,generation:number,seq:number):Promise<LaneOutcome>{
  const id=randomId();let claimed=false;
  for(let attempt=0;attempt<LIMITS.casAttempts&&!claimed;attempt++){
   const stored=await read<Lane>(LANE+lane),at=now();
   let state={...emptyLane(),...(stored.value||{})};
   if(state.inFlight&&state.inFlight.leaseUntil>at)return {lane,action:'in_flight'};
   if(state.generation===generation&&state.lastSeq>=seq)return {lane,action:'already_run'};
   if(state.inFlight){
    // A claim whose lease ran out belongs to an invocation that died mid-request. Its outcome is unknown, so it is recorded as a failure and never resent.
    const backoffMs=Math.min(LIMITS.backoffMaxMs,(state.backoffMs||config.interval)*2);
    state={...state,runs:state.runs+1,lastAt:state.inFlight.startedAt,lastStatus:'failed:interrupted',failures:state.failures+1,backoffMs,nextAt:state.inFlight.startedAt+backoffMs,lastDurationMs:null,lastHttpStatus:null,lastFailure:{phase:'request',category:'interrupted'},lastCounts:null,inFlight:null};
   }
   if(state.nextAt>at){if(stored.value?.inFlight&&!await swap(LANE+lane,stored.raw,state))continue;return {lane,action:'backoff'};}
   const timeout=lane==='tick'?LIMITS.requestTimeoutMs:LIMITS.studentTopicWatchTimeoutMs;
   claimed=await swap(LANE+lane,stored.raw,{...state,generation,lastSeq:seq,inFlight:{id,startedAt:at,leaseUntil:at+timeout+LIMITS.leaseMarginMs}});
  }
  if(!claimed)return {lane,action:'contended'};
  const started=now();
  let result:LaneResult;
  try{result=await sendLane(config,lane,fetchImpl,started);}catch{result={ok:false,accepted:false,status:0,at:started,error:'unreachable',failure:{phase:'request',category:'unknown'}};}
  const finished=now(),healthy=lane==='tick'?result.ok&&result.accepted:result.accepted;
  // Status wording per lane is the Railway sender's, so existing dashboards and log searches keep working.
  const status=lane==='tick'
   ?(healthy?(result.duplicate?'duplicate':result.degraded?`degraded:${result.degraded.category}`:'ok'):`failed:${result.status>=400?result.status:result.error||result.status}`)
   :(healthy?'ok':`failed:${result.status||result.error||'unknown'}`);
  for(let attempt=0;attempt<LIMITS.casAttempts;attempt++){
   const stored=await read<Lane>(LANE+lane);
   if(stored.value?.inFlight?.id!==id)return {lane,action:'lease_lost',status};
   const previous=stored.value;
   // Same rules as the Railway loop: a named retry window wins, health clears the delay, any other failure doubles it up to the cap.
   const backoffMs=lane==='tick'
    ?(result.retryAfterMs?Math.max(config.interval,result.retryAfterMs):healthy?0:Math.min(LIMITS.backoffMaxMs,(previous.backoffMs||config.interval)*2))
    :(healthy?0:result.retryAfterMs?Math.max(config.interval,result.retryAfterMs):Math.min(LIMITS.backoffMaxMs,(previous.backoffMs||config.interval)*2));
   const next:Lane={...previous,runs:previous.runs+1,lastAt:result.at,lastStatus:status,failures:healthy?0:previous.failures+1,backoffMs,nextAt:backoffMs?finished+backoffMs:0,
    lastDurationMs:finished-started,lastHttpStatus:result.status||null,lastFailure:result.failure??null,lastCounts:result.counts??null,inFlight:null};
   if(await swap(LANE+lane,stored.raw,next))break;
  }
  log(JSON.stringify({event:lane==='tick'?'tick':'student_topic_watch_wake',status,durationMs:finished-started,httpStatus:result.status||null,...(result.counts?{counts:result.counts}:{}),...(result.failure?{failurePhase:result.failure.phase,failureCategory:result.failure.category}:{})}));
  return {lane,action:'sent',status};
 }

 /** Handles one delivered wake. Resolving acknowledges the message; only `WakePublishError` asks the queue to deliver it again. */
 async function handle(input:unknown):Promise<WakeOutcome>{
  if(!usable())return {kind:'disabled'};
  const message=input as Partial<WakeMessage>|null;
  if(!message||message.v!==1||!Number.isSafeInteger(message.generation)||!Number.isSafeInteger(message.seq)||typeof message.token!=='string'||!message.token)return {kind:'stale',reason:'malformed'};
  const wake=message as WakeMessage;
  const control=(await read<Control>(CONTROL)).value;
  if(!owns(control,wake))return {kind:'stale',reason:!control||control.generation!==wake.generation||control.token!==wake.token?'generation':control.status!=='active'?'stopped':'deployment'};
  let kind:'processed'|'resumed'|null=null;
  for(let attempt=0;attempt<LIMITS.casAttempts&&!kind;attempt++){
   const chain=await read<Chain>(CHAIN);
   if(!chain.value||chain.value.generation!==wake.generation)return {kind:'stale',reason:'generation'};
   if(wake.seq===chain.value.seq){kind='resumed';break;}
   if(wake.seq<chain.value.seq)return {kind:'stale',reason:'superseded'};
   if(wake.seq!==chain.value.outbox.seq)return {kind:'stale',reason:'unexpected'};
   const due=chain.value.outbox.dueAt,at=now();
   if(await swap(CHAIN,chain.raw,{generation:wake.generation,seq:wake.seq,dueAt:due,claimedAt:at,repairs:chain.value.repairs,outbox:{seq:wake.seq+1,dueAt:nextDue(due,at),publishedAt:null}}))kind='processed';
  }
  if(!kind)return {kind:'stale',reason:'contended'};
  // Successor first: a slow or failing lane request can never hold back the next wake.
  const published=await publishOutbox(control!);
  const lanes=await Promise.all((['tick',...(config.studentTopicWatchWorker?['student-topic-watch']:[])] as LaneName[]).map(lane=>runLane(lane,wake.generation,wake.seq)));
  if(!published)throw new WakePublishError();
  return {kind,published,lanes};
 }

 /** Takes over as the only sender: a new generation and token make every earlier message stale on arrival. */
 async function start(){
  if(!usable())return {ok:false as const,problems:config.problems};
  for(let attempt=0;attempt<LIMITS.casAttempts;attempt++){
   const stored=await read<Control>(CONTROL),at=now();
   const control:Control={generation:(stored.value?.generation||0)+1,status:'active',token:randomId(),deploymentId:config.deploymentId,startedAt:at};
   if(!await swap(CONTROL,stored.raw,control))continue;
   for(let inner=0;inner<LIMITS.casAttempts;inner++){
    const chain=await read<Chain>(CHAIN);
    if(chain.value&&chain.value.generation>=control.generation)break;
    if(await swap(CHAIN,chain.raw,{generation:control.generation,seq:0,dueAt:at,claimedAt:at,repairs:0,outbox:{seq:1,dueAt:at+config.interval,publishedAt:null}}))break;
   }
   const published=await publishOutbox(control);
   log(JSON.stringify({event:'vercel_wake_started',generation:control.generation,interval:config.interval,published}));
   return {ok:true as const,generation:control.generation,published};
  }
  return {ok:false as const,problems:['The scheduler control row is contended.']};
 }
 /** Stops the chain durably. Works even when sending is misconfigured, so the fallback is always reachable. */
 async function stop(){
  for(let attempt=0;attempt<LIMITS.casAttempts;attempt++){
   const stored=await read<Control>(CONTROL);
   if(!stored.value)return {ok:true as const,generation:0};
   if(await swap(CONTROL,stored.raw,{...stored.value,generation:stored.value.generation+1,status:'stopped',token:''})){log(JSON.stringify({event:'vercel_wake_stopped'}));return {ok:true as const,generation:stored.value.generation+1};}
  }
  return {ok:false as const,problems:['The scheduler control row is contended.']};
 }
 const repairGrace=()=>Math.max(config.interval,LIMITS.minRepairGraceMs);
 function stalled(control:Control|null,chain:Chain|null,at:number){return !!control&&control.status==='active'&&(!chain||chain.generation!==control.generation||chain.outbox.publishedAt===null||at>Math.max(chain.outbox.dueAt,chain.outbox.publishedAt)+repairGrace());}
 /** Recovery for a chain whose successor was never published or was lost: republish the same recorded wake. A duplicate is harmless. */
 async function repair(){
  if(!usable())return {ok:false as const,republished:false,problems:config.problems};
  const control=(await read<Control>(CONTROL)).value;
  if(!control||control.status!=='active')return {ok:true as const,republished:false,reason:'not_active'};
  if(control.deploymentId!==config.deploymentId)return {ok:true as const,republished:false,reason:'deployment'};
  const chain=await read<Chain>(CHAIN);
  if(!chain.value||chain.value.generation!==control.generation)return {ok:true as const,republished:false,reason:'no_chain'};
  if(!stalled(control,chain.value,now()))return {ok:true as const,republished:false,reason:'healthy'};
  if(chain.value.outbox.publishedAt!==null&&!await swap(CHAIN,chain.raw,{...chain.value,repairs:chain.value.repairs+1,outbox:{...chain.value.outbox,publishedAt:null}}))return {ok:true as const,republished:false,reason:'moved'};
  const republished=await publishOutbox(control);
  log(JSON.stringify({event:'vercel_wake_repaired',republished}));
  return {ok:republished,republished};
 }
 /** Durable, content-free state. Field names follow the Railway `/healthz` body where the meaning is the same. */
 async function health(){
  const [control,chain,tick,topic]=await Promise.all([read<Control>(CONTROL),read<Chain>(CHAIN),read<Lane>(LANE+'tick'),read<Lane>(LANE+'student-topic-watch')]);
  const at=now(),t={...emptyLane(),...(tick.value||{})},s={...emptyLane(),...(topic.value||{})};
  const live=!!chain.value&&!!control.value&&chain.value.generation===control.value.generation;
  const delay=(lane:Lane)=>Math.max(config.interval,lane.nextAt>at?lane.nextAt-at:0);
  return {ok:true,enabled:usable(),problems:config.problems.length,status:control.value?.status??'never',generation:control.value?.generation??0,
   ownerDeployment:!!control.value&&control.value.deploymentId===config.deploymentId,interval:config.interval,
   wakes:live?chain.value!.seq:0,lastWakeAt:live&&chain.value!.seq?chain.value!.claimedAt:null,nextWakeAt:live?chain.value!.outbox.dueAt:null,nextWakePublished:live?chain.value!.outbox.publishedAt!==null:false,
   repairs:live?chain.value!.repairs:0,stalled:stalled(control.value,chain.value,at),
   ticks:t.runs,lastTickAt:t.lastAt,lastStatus:t.lastStatus,failures:t.failures,nextDelayMs:delay(t),tickInFlight:!!t.inFlight&&t.inFlight.leaseUntil>at,lastDurationMs:t.lastDurationMs,lastHttpStatus:t.lastHttpStatus,lastFailure:t.lastFailure,
   studentTopicWatchWorker:config.studentTopicWatchWorker,studentTopicWatchRuns:s.runs,studentTopicWatchLastAt:s.lastAt,studentTopicWatchLastStatus:s.lastStatus,studentTopicWatchFailures:s.failures,
   studentTopicWatchNextDelayMs:delay(s),studentTopicWatchInFlight:!!s.inFlight&&s.inFlight.leaseUntil>at,studentTopicWatchLastCounts:s.lastCounts};
 }
 return {handle,start,stop,repair,health};
}
export type WakeupEngine=ReturnType<typeof createWakeupEngine>;
