// Durable wake-up engine for the Vercel Queue candidate.
// The control row is the single commit point: one compare-and-swap makes a generation live, stops it or hands it to another
// deployment. Chain rows are keyed by generation and can always be rebuilt from the control row, and every chain or lane write
// carries, in the same statement, a fence on the exact control value its caller read. A wake that lost ownership while it was
// publishing or waiting therefore cannot claim, record or dispatch anything afterwards.
import {LIMITS,type ChainKind,type LaneName,type SchedulerConfig,type SchedulerSql,type WakeMessage,type WakePublisher} from './contract';
import {sendLane,type LaneResult} from './sender';

const CONTROL='vercel-scheduler:control',CHAIN='vercel-scheduler:chain:',LANE='vercel-scheduler:lane:';
const LANES:LaneName[]=['tick','student-topic-watch'];
type Control={generation:number;status:'active'|'stopped';token:string;deploymentId:string;startedAt:number;interval:number;watchdogInterval:number};
type Chain={seq:number;dueAt:number;claimedAt:number;repairs:number;outbox:{seq:number;dueAt:number;publishedAt:number|null}};
type Lane={runs:number;lastAt:number|null;lastStatus:string;failures:number;backoffMs:number;nextAt:number;generation:number;lastSeq:number;
 lastDurationMs:number|null;lastHttpStatus:number|null;lastFailure:{phase:string;category:string}|null;lastCounts:Record<string,number>|null;
 inFlight:{id:string;generation:number;startedAt:number;leaseUntil:number}|null};
type Stored<T>={raw:string|null;value:T|null};
type Live={raw:string;value:Control};
const emptyLane=():Lane=>({runs:0,lastAt:null,lastStatus:'never',failures:0,backoffMs:0,nextAt:0,generation:0,lastSeq:0,lastDurationMs:null,lastHttpStatus:null,lastFailure:null,lastCounts:null,inFlight:null});

export type InFlightWork={lane:LaneName;generation:number;startedAt:number;leaseUntil:number};
export type LaneOutcome={lane:LaneName;action:'sent'|'in_flight'|'already_run'|'backoff'|'contended'|'lease_lost'|'superseded';status?:string};
export type WakeOutcome={kind:'disabled'|'stale'|'processed'|'resumed';reason?:string;published?:boolean;lanes?:LaneOutcome[]};
type Publication='published'|'failed'|'superseded';
/** Thrown after the lanes ran when the successor could not be published, so the queue redelivers this wake and the outbox is retried. */
export class WakePublishError extends Error{constructor(){super('The next wake was not published.');this.name='WakePublishError';}}
export type EngineDeps={sql:SchedulerSql;publish:WakePublisher;config:SchedulerConfig;fetchImpl?:typeof fetch;now?:()=>number;log?:(line:string)=>void;randomId?:()=>string};

export function createWakeupEngine({sql,publish,config,fetchImpl=globalThis.fetch,now=Date.now,log=console.log,randomId=()=>crypto.randomUUID()}:EngineDeps){
 const usable=()=>config.enabled&&config.problems.length===0;
 async function read<T>(key:string):Promise<Stored<T>>{const row=await sql.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<{value:string}>();if(!row)return {raw:null,value:null};try{return {raw:row.value,value:JSON.parse(row.value) as T};}catch{return {raw:row.value,value:null};}}
 /** Compare-and-swap on the whole stored value: exactly one of several concurrent writers sees `changes===1`. */
 async function swap(key:string,raw:string|null,next:unknown){
  const value=JSON.stringify(next),at=now();
  const done=raw===null?await sql.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(key,value,at).run()
   :await sql.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value,at,key,raw).run();
  return done.meta.changes>0;
 }
 /** The same swap, admitted only while the control row still holds exactly `control`: one statement, so there is no gap to lose ownership in. */
 async function fencedSwap(control:string,key:string,raw:string|null,next:unknown){
  const value=JSON.stringify(next),at=now();
  const done=raw===null?await sql.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)').bind(key,value,at,CONTROL,control).run()
   :await sql.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)').bind(value,at,key,raw,CONTROL,control).run();
  return done.meta.changes>0;
 }
 const stillLive=async(live:Live)=>(await read<Control>(CONTROL)).raw===live.raw;
 const chainKey=(generation:number,kind:ChainKind)=>`${CHAIN}${generation}:${kind}`;
 const period=(control:Control,kind:ChainKind)=>kind==='wake'?control.interval:control.watchdogInterval;
 const grace=(control:Control,kind:ChainKind)=>Math.max(period(control,kind),LIMITS.minRepairGraceMs);
 const firstChain=(control:Control,kind:ChainKind):Chain=>({seq:0,dueAt:control.startedAt,claimedAt:control.startedAt,repairs:0,outbox:{seq:1,dueAt:control.startedAt+period(control,kind),publishedAt:null}});
 function nextDue(due:number,at:number,step:number){const next=due+step;return next>at?next:due+(Math.floor((at-due)/step)+1)*step;}
 const owned=(stored:Stored<Control>):stored is Live=>!!stored.raw&&!!stored.value&&stored.value.status==='active'&&stored.value.deploymentId===config.deploymentId;
 const chainStalled=(control:Control,chain:Chain|null,kind:ChainKind,at:number)=>!chain||chain.outbox.publishedAt===null||at>Math.max(chain.outbox.dueAt,chain.outbox.publishedAt)+grace(control,kind);

 /** The chain row of the live generation. A missing row (a start that died after its commit) is rebuilt from the control row, under the fence. */
 async function loadChain(live:Live,kind:ChainKind):Promise<{raw:string;value:Chain}|null>{
  const key=chainKey(live.value.generation,kind);
  for(let attempt=0;attempt<2;attempt++){
   const stored=await read<Chain>(key);
   if(stored.raw&&stored.value)return {raw:stored.raw,value:stored.value};
   if(stored.raw)return null;
   if(!await fencedSwap(live.raw,key,null,firstChain(live.value,kind))&&!await stillLive(live))return null;
  }
  return null;
 }
 /** Publishes the recorded successor unless it is already marked published. */
 async function publishOutbox(live:Live,kind:ChainKind,known?:{raw:string;value:Chain}):Promise<Publication>{
  const chain=known??await loadChain(live,kind);
  if(!chain)return 'superseded';
  if(chain.value.outbox.publishedAt!==null)return 'published';
  const {seq,dueAt}=chain.value.outbox;
  for(let attempt=0;attempt<LIMITS.publishAttempts;attempt++){
   try{
    await publish({v:1,...(kind==='watchdog'?{kind}:{}),generation:live.value.generation,seq,dueAt,token:live.value.token},{delaySeconds:Math.ceil(Math.max(0,dueAt-now())/1000),retentionSeconds:LIMITS.retentionSeconds});
    // Losing this swap means another delivery already moved the chain on, or ownership changed; the message is out either way.
    await fencedSwap(live.raw,chainKey(live.value.generation,kind),chain.raw,{...chain.value,outbox:{seq,dueAt,publishedAt:now()}});
    return 'published';
   }catch(error){log(JSON.stringify({event:'vercel_wake_publish_failed',kind,seq,attempt:attempt+1,error:error instanceof Error?error.name:'unknown'}));}
  }
  return await stillLive(live)?'failed':'superseded';
 }
 /** Republishes the recorded successor of one chain when it was never published or was not claimed within the grace window. */
 async function repairChain(live:Live,kind:ChainKind){
  const chain=await loadChain(live,kind);
  if(!chain)return {republished:false,reason:'superseded'};
  if(!chainStalled(live.value,chain.value,kind,now()))return {republished:false,reason:'healthy'};
  let current=chain;
  if(chain.value.outbox.publishedAt!==null){
   const next={...chain.value,repairs:chain.value.repairs+1,outbox:{...chain.value.outbox,publishedAt:null}};
   if(!await fencedSwap(live.raw,chainKey(live.value.generation,kind),chain.raw,next))return {republished:false,reason:'moved'};
   current={raw:JSON.stringify(next),value:next};
  }
  const outcome=await publishOutbox(live,kind,current);
  log(JSON.stringify({event:'vercel_wake_repaired',kind,outcome}));
  return outcome==='published'?{republished:true}:{republished:false,reason:outcome};
 }

 async function runLane(live:Live,lane:LaneName,seq:number):Promise<LaneOutcome>{
  const id=randomId(),generation=live.value.generation;let claimed=false;
  for(let attempt=0;attempt<LIMITS.casAttempts&&!claimed;attempt++){
   const stored=await read<Lane>(LANE+lane),at=now();
   let state={...emptyLane(),...(stored.value||{})};
   // A lease is honoured whichever generation holds it: a takeover waits for the previous sender's open request instead of sending beside it.
   if(state.inFlight&&state.inFlight.leaseUntil>at)return {lane,action:'in_flight'};
   if(state.generation===generation&&state.lastSeq>=seq)return {lane,action:'already_run'};
   if(state.inFlight){
    // A claim whose lease ran out belongs to an invocation that died mid-request. Its outcome is unknown, so it is recorded as a failure and never resent.
    const backoffMs=Math.min(LIMITS.backoffMaxMs,(state.backoffMs||live.value.interval)*2);
    state={...state,runs:state.runs+1,lastAt:state.inFlight.startedAt,lastStatus:'failed:interrupted',failures:state.failures+1,backoffMs,nextAt:state.inFlight.startedAt+backoffMs,lastDurationMs:null,lastHttpStatus:null,lastFailure:{phase:'request',category:'interrupted'},lastCounts:null,inFlight:null};
   }
   const waiting=state.nextAt>at;
   if(waiting&&!stored.value?.inFlight)return {lane,action:'backoff'};
   const timeout=lane==='tick'?LIMITS.requestTimeoutMs:LIMITS.studentTopicWatchTimeoutMs;
   // Dispatch admission: this single statement both takes the lane and proves the caller's generation is still the live one.
   const admitted=await fencedSwap(live.raw,LANE+lane,stored.raw,waiting?state:{...state,generation,lastSeq:seq,inFlight:{id,generation,startedAt:at,leaseUntil:at+timeout+LIMITS.leaseMarginMs}});
   if(!admitted){if(!await stillLive(live))return {lane,action:'superseded'};continue;}
   if(waiting)return {lane,action:'backoff'};
   claimed=true;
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
  // Recording the result is not fenced: a request admitted before a stop or takeover is drained and its outcome kept. Only the lease holder may write it.
  for(let attempt=0;attempt<LIMITS.casAttempts;attempt++){
   const stored=await read<Lane>(LANE+lane);
   if(stored.value?.inFlight?.id!==id)return {lane,action:'lease_lost',status};
   const previous=stored.value;
   // Same rules as the Railway loop: a named retry window wins, health clears the delay, any other failure doubles it up to the cap.
   const backoffMs=lane==='tick'
    ?(result.retryAfterMs?Math.max(live.value.interval,result.retryAfterMs):healthy?0:Math.min(LIMITS.backoffMaxMs,(previous.backoffMs||live.value.interval)*2))
    :(healthy?0:result.retryAfterMs?Math.max(live.value.interval,result.retryAfterMs):Math.min(LIMITS.backoffMaxMs,(previous.backoffMs||live.value.interval)*2));
   const next:Lane={...previous,runs:previous.runs+1,lastAt:result.at,lastStatus:status,failures:healthy?0:previous.failures+1,backoffMs,nextAt:backoffMs?finished+backoffMs:0,
    lastDurationMs:finished-started,lastHttpStatus:result.status||null,lastFailure:result.failure??null,lastCounts:result.counts??null,inFlight:null};
   if(await swap(LANE+lane,stored.raw,next))break;
  }
  log(JSON.stringify({event:lane==='tick'?'tick':'student_topic_watch_wake',status,durationMs:finished-started,httpStatus:result.status||null,...(result.counts?{counts:result.counts}:{}),...(result.failure?{failurePhase:result.failure.phase,failureCategory:result.failure.category}:{})}));
  return {lane,action:'sent',status};
 }
 /** Lane requests that are open right now, whichever generation admitted them. */
 async function inFlightWork():Promise<InFlightWork[]>{
  const at=now(),rows=await Promise.all(LANES.map(lane=>read<Lane>(LANE+lane)));
  return rows.flatMap((row,index)=>row.value?.inFlight&&row.value.inFlight.leaseUntil>at?[{lane:LANES[index],generation:row.value.inFlight.generation,startedAt:row.value.inFlight.startedAt,leaseUntil:row.value.inFlight.leaseUntil}]:[]);
 }

 /** Handles one delivered message. Resolving acknowledges it; only `WakePublishError` asks the queue to deliver it again. */
 async function handle(input:unknown):Promise<WakeOutcome>{
  if(!usable())return {kind:'disabled'};
  const message=input as Partial<WakeMessage>|null;
  if(!message||message.v!==1||!Number.isSafeInteger(message.generation)||!Number.isSafeInteger(message.seq)||typeof message.token!=='string'||!message.token||(message.kind!==undefined&&message.kind!=='watchdog'))return {kind:'stale',reason:'malformed'};
  const wake=message as WakeMessage,chainKind:ChainKind=wake.kind??'wake';
  const control=await read<Control>(CONTROL);
  if(!control.value||control.value.generation!==wake.generation||control.value.token!==wake.token)return {kind:'stale',reason:'generation'};
  if(!owned(control))return {kind:'stale',reason:control.value.status!=='active'?'stopped':'deployment'};
  let kind:'processed'|'resumed'|null=null,recorded:{raw:string;value:Chain}|undefined;
  for(let attempt=0;attempt<LIMITS.casAttempts&&!kind;attempt++){
   const chain=await loadChain(control,chainKind);
   if(!chain)return {kind:'stale',reason:'superseded'};
   if(wake.seq===chain.value.seq){kind='resumed';break;}
   if(wake.seq<chain.value.seq)return {kind:'stale',reason:'superseded'};
   if(wake.seq!==chain.value.outbox.seq)return {kind:'stale',reason:'unexpected'};
   const due=chain.value.outbox.dueAt,at=now();
   const next:Chain={seq:wake.seq,dueAt:due,claimedAt:at,repairs:chain.value.repairs,outbox:{seq:wake.seq+1,dueAt:nextDue(due,at,period(control.value,chainKind)),publishedAt:null}};
   if(await fencedSwap(control.raw,chainKey(wake.generation,chainKind),chain.raw,next)){kind='processed';recorded={raw:JSON.stringify(next),value:next};}
   else if(!await stillLive(control))return {kind:'stale',reason:'superseded'};
  }
  if(!kind)return {kind:'stale',reason:'contended'};
  // Successor first: a slow or failing lane request can never hold back the next wake.
  const publication=await publishOutbox(control,chainKind,recorded);
  let lanes:LaneOutcome[]|undefined;
  if(chainKind==='wake'){
   lanes=await Promise.all((['tick',...(config.studentTopicWatchWorker?['student-topic-watch']:[])] as LaneName[]).map(lane=>runLane(control,lane,wake.seq)));
   // The two chains watch each other: the pacemaker checks the watchdog once per watchdog period, the watchdog checks the pacemaker every time.
   if(wake.seq%Math.max(1,Math.round(control.value.watchdogInterval/control.value.interval))===0)await repairChain(control,'watchdog');
  }else await repairChain(control,'wake');
  if(publication==='failed')throw new WakePublishError();
  return {kind,published:publication==='published',...(lanes?{lanes}:{})};
 }

 /**
  * Installs a new generation owned by this deployment in place of exactly the control value the caller observed. One attempt, no re-read:
  * if anything else changed the row in between (a stop, another promotion, another start) the swap fails and nothing is reactivated or overwritten.
  * The swap is the whole commit; chain rows and the first publishes follow from it and can be redone by anyone.
  */
 async function install(observed:Stored<Control>,event:string){
  const at=now();
  const control:Control={generation:(observed.value?.generation||0)+1,status:'active',token:randomId(),deploymentId:config.deploymentId,startedAt:at,interval:config.interval,watchdogInterval:config.watchdogInterval};
  if(!await swap(CONTROL,observed.raw,control))return {ok:false as const,reason:'moved',problems:['The scheduler control row changed; read health and decide again.']};
  const live:Live={raw:JSON.stringify(control),value:control};
  const published=await publishOutbox(live,'wake')==='published';
  const watchdogPublished=await publishOutbox(live,'watchdog')==='published';
  // Earlier generations' chain rows are dead weight; the fence keeps a superseded caller from removing a newer generation's rows.
  await sql.prepare('DELETE FROM keys WHERE key>=? AND key<? AND key NOT IN (?,?) AND EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)')
   .bind(CHAIN,CHAIN.slice(0,-1)+';',chainKey(control.generation,'wake'),chainKey(control.generation,'watchdog'),CONTROL,live.raw).run();
  const draining=await inFlightWork();
  log(JSON.stringify({event,generation:control.generation,interval:control.interval,published,watchdogPublished,draining:draining.length}));
  return {ok:true as const,generation:control.generation,published,watchdogPublished,draining};
 }
 /** Explicit start: from never started, from stopped, or a restart by the deployment that already owns the chain. It never takes an active chain from another deployment; that is `promote`. */
 async function start(){
  if(!usable())return {ok:false as const,reason:'disabled',problems:config.problems};
  const observed=await read<Control>(CONTROL);
  if(observed.raw&&!observed.value)return {ok:false as const,reason:'corrupt',problems:['The scheduler control row is unreadable.']};
  if(observed.value?.status==='active'&&observed.value.deploymentId!==config.deploymentId)return {ok:false as const,reason:'active_elsewhere',problems:['Another deployment owns the active chain; use promote.']};
  return install(observed,'vercel_wake_started');
 }
 /**
  * Explicit promotion or rollback: moves an active chain to this deployment. The caller names the generation it saw in health, so a
  * promotion decided against an older state (since stopped, or since promoted to a newer deployment) is refused instead of applied.
  */
 async function promote({expectedGeneration}:{expectedGeneration:number}){
  if(!usable())return {ok:false as const,reason:'disabled',problems:config.problems};
  const observed=await read<Control>(CONTROL);
  if(!observed.value)return {ok:false as const,reason:'never_started',problems:['Nothing to promote; use start.']};
  if(observed.value.generation!==expectedGeneration)return {ok:false as const,reason:'moved',problems:['The scheduler generation is not the one named.']};
  if(observed.value.status!=='active')return {ok:false as const,reason:'stopped',problems:['A stopped scheduler is not promoted; use start.']};
  if(observed.value.deploymentId===config.deploymentId)return {ok:true as const,generation:observed.value.generation,published:true,watchdogPublished:true,draining:await inFlightWork(),unchanged:true};
  return install(observed,'vercel_wake_promoted');
 }
 /** Stops the chain durably and reports requests that were already admitted. Works even when sending is misconfigured, so the fallback is always reachable. */
 async function stop(){
  for(let attempt=0;attempt<LIMITS.casAttempts;attempt++){
   const stored=await read<Control>(CONTROL);
   if(!stored.value)return {ok:true as const,generation:0,draining:[] as InFlightWork[]};
   if(await swap(CONTROL,stored.raw,{...stored.value,generation:stored.value.generation+1,status:'stopped',token:''})){
    const draining=await inFlightWork();
    log(JSON.stringify({event:'vercel_wake_stopped',draining:draining.length}));
    return {ok:true as const,generation:stored.value.generation+1,draining};
   }
  }
  return {ok:false as const,problems:['The scheduler control row is contended.']};
 }
 /** Recovery by the owning deployment: rebuild a missing chain row and republish a wake that was never published or was lost. A duplicate is harmless. */
 async function repair(){
  if(!usable())return {ok:false as const,republished:false,watchdogRepublished:false,problems:config.problems};
  const control=await read<Control>(CONTROL);
  if(!control.value||control.value.status!=='active')return {ok:true as const,republished:false,watchdogRepublished:false,reason:'not_active'};
  if(!owned(control))return {ok:true as const,republished:false,watchdogRepublished:false,reason:'deployment'};
  const wake=await repairChain(control,'wake'),watchdog=await repairChain(control,'watchdog');
  const failed=[wake,watchdog].some(result=>result.reason==='failed');
  return {ok:!failed,republished:wake.republished,...(wake.reason?{reason:wake.reason}:{}),watchdogRepublished:watchdog.republished};
 }
 /**
  * Unattended recovery. It only ever repairs the chain of the deployment the control row already names: it never starts a scheduler
  * that was not started or was stopped, and never moves ownership, so a delayed or misrouted sweep cannot reactivate or overwrite anything.
  */
 async function recover(){
  if(!usable())return {ok:false as const,action:'disabled' as const};
  const control=await read<Control>(CONTROL);
  if(!control.value)return {ok:true as const,action:'none' as const,reason:'never_started'};
  if(control.value.status!=='active')return {ok:true as const,action:'none' as const,reason:'stopped'};
  if(control.value.deploymentId!==config.deploymentId){log(JSON.stringify({event:'vercel_wake_unowned_sweep',generation:control.value.generation}));return {ok:true as const,action:'none' as const,reason:'deployment'};}
  const repaired=await repair();
  return {ok:repaired.ok,action:repaired.republished||repaired.watchdogRepublished?'repaired' as const:'healthy' as const};
 }
 /** Durable, content-free state. Field names follow the Railway `/healthz` body where the meaning is the same. */
 async function health(){
  const control=await read<Control>(CONTROL),generation=control.value?.generation??0;
  const [wake,watchdog,tick,topic]=await Promise.all([read<Chain>(chainKey(generation,'wake')),read<Chain>(chainKey(generation,'watchdog')),read<Lane>(LANE+'tick'),read<Lane>(LANE+'student-topic-watch')]);
  const at=now(),t={...emptyLane(),...(tick.value||{})},s={...emptyLane(),...(topic.value||{})};
  const active=control.value?.status==='active',interval=control.value?.interval??config.interval;
  const delay=(lane:Lane)=>Math.max(interval,lane.nextAt>at?lane.nextAt-at:0);
  const inFlight=await inFlightWork();
  return {ok:true,enabled:usable(),problems:config.problems.length,status:control.value?.status??'never',generation,
   ownerDeployment:!!control.value&&control.value.deploymentId===config.deploymentId,interval,
   wakes:wake.value?.seq??0,lastWakeAt:wake.value?.seq?wake.value.claimedAt:null,nextWakeAt:active?wake.value?.outbox.dueAt??null:null,nextWakePublished:!!wake.value&&wake.value.outbox.publishedAt!==null,
   repairs:wake.value?.repairs??0,stalled:active&&chainStalled(control.value!,wake.value,'wake',at),
   watchdogInterval:control.value?.watchdogInterval??config.watchdogInterval,watchdogRuns:watchdog.value?.seq??0,watchdogLastAt:watchdog.value?.seq?watchdog.value.claimedAt:null,watchdogStalled:active&&chainStalled(control.value!,watchdog.value,'watchdog',at),
   inFlight,draining:inFlight.some(work=>work.generation!==generation||!active),
   ticks:t.runs,lastTickAt:t.lastAt,lastStatus:t.lastStatus,failures:t.failures,nextDelayMs:delay(t),tickInFlight:!!t.inFlight&&t.inFlight.leaseUntil>at,lastDurationMs:t.lastDurationMs,lastHttpStatus:t.lastHttpStatus,lastFailure:t.lastFailure,
   studentTopicWatchWorker:config.studentTopicWatchWorker,studentTopicWatchRuns:s.runs,studentTopicWatchLastAt:s.lastAt,studentTopicWatchLastStatus:s.lastStatus,studentTopicWatchFailures:s.failures,
   studentTopicWatchNextDelayMs:delay(s),studentTopicWatchInFlight:!!s.inFlight&&s.inFlight.leaseUntil>at,studentTopicWatchLastCounts:s.lastCounts};
 }
 return {handle,start,promote,stop,repair,recover,health};
}
export type WakeupEngine=ReturnType<typeof createWakeupEngine>;
