// Vercel Queue wake-up candidate for the Railway `oron-wakeup` sender (scheduler-service/index.mjs).
// Contract only: ports, limits, the wake message and the configuration read. No I/O happens here.
// Off unless ORON_VERCEL_SCHEDULER=queue and every setting below is valid; the admin entry needs its own flag.

export const TICK_PATH='/api/scheduler/tick';
export const STUDENT_TOPIC_WATCH_PATH='/api/scheduler/student-topic-watches';
export const WAKE_TOPIC='oron-wakeup';
/** Same bounds as the Railway sender. `leaseMarginMs` is how long past its timeout a lane claim is still treated as running. */
export const LIMITS={minIntervalMs:15_000,maxIntervalMs:3_600_000,requestTimeoutMs:120_000,studentTopicWatchTimeoutMs:30_000,maxBodyChars:4_000,backoffMaxMs:600_000,
 leaseMarginMs:15_000,publishAttempts:2,casAttempts:6,retentionSeconds:86_400,minRepairGraceMs:60_000,
 minWatchdogMs:60_000,maxWatchdogMs:3_600_000,defaultWatchdogMs:300_000,minCronSecretChars:16};

/** The slice of the D1 contract this module needs: single statements on `keys`, judged by `meta.changes`. */
export type SchedulerSql={prepare(sql:string):{bind(...values:unknown[]):{first<T=Record<string,unknown>>():Promise<T|null>;run():Promise<{meta:{changes:number}}>}}};
/** `kind` is absent on a pacemaker wake and `watchdog` on the slower recovery chain. */
export type ChainKind='wake'|'watchdog';
export type WakeMessage={v:1;kind?:'watchdog';generation:number;seq:number;dueAt:number;token:string};
/** Publishes one delayed wake. Resolves only when the queue accepted it; any rejection is treated as "unknown, publish again". */
export type WakePublisher=(message:WakeMessage,options:{delaySeconds:number;retentionSeconds:number})=>Promise<{messageId:string|null}>;
export type SchedulerCallerDeclaration={automationId:string};
export type LaneName='tick'|'student-topic-watch';

export type SchedulerConfig={enabled:boolean;adminEnabled:boolean;targetOrigin:string;secret:string;siteAccessToken:string;caller?:SchedulerCallerDeclaration;
 interval:number;watchdogInterval:number;studentTopicWatchWorker:boolean;deploymentId:string;routingHost:string;cronSecret:string;problems:string[]};

/** Reads named settings only; it is never a pass-through of the whole environment. Names shared with the Railway sender keep their meaning. */
export function readSchedulerConfig(env:Record<string,string|undefined>):SchedulerConfig{
 const enabled=env.ORON_VERCEL_SCHEDULER==='queue';
 const targetOrigin=String(env.ORON_VERCEL_SCHEDULER_TARGET||'').replace(/\/+$/,'');
 const secret=String(env.SCHEDULER_SECRET||'');
 const siteAccessToken=String(env.ORON_SITE_ACCESS_TOKEN||'');
 const interval=Math.min(LIMITS.maxIntervalMs,Math.max(LIMITS.minIntervalMs,Number(env.ORON_TICK_INTERVAL_MS)||60_000));
 const problems:string[]=[];
 if(!enabled)problems.push('ORON_VERCEL_SCHEDULER is not queue');
 if(!/^https:\/\//.test(targetOrigin)&&!(env.ORON_ALLOW_HTTP_FIXTURE==='true'&&/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(targetOrigin)))problems.push('ORON_VERCEL_SCHEDULER_TARGET must be https (loopback http only with ORON_ALLOW_HTTP_FIXTURE=true for owned fixtures)');
 try{const target=new URL(targetOrigin);if(target.username||target.password||target.search||target.hash||target.pathname!=='/'||target.origin!==targetOrigin)problems.push('ORON_VERCEL_SCHEDULER_TARGET must be an origin without credentials, path, query or fragment');}catch{problems.push('ORON_VERCEL_SCHEDULER_TARGET is invalid');}
 if(secret.length<32)problems.push('SCHEDULER_SECRET must be at least 32 characters');
 // Only a deployment built for the named environment (production unless a qualification run says otherwise) may send or own the chain.
 const environment=env.ORON_VERCEL_SCHEDULER_ENV||'production';
 if(env.VERCEL_ENV!==environment)problems.push('VERCEL_ENV is not the scheduler environment');
 if(!env.VERCEL_DEPLOYMENT_ID)problems.push('VERCEL_DEPLOYMENT_ID is missing');
 const watchdogInterval=Math.min(LIMITS.maxWatchdogMs,Math.max(LIMITS.minWatchdogMs,Number(env.ORON_VERCEL_SCHEDULER_WATCHDOG_MS)||LIMITS.defaultWatchdogMs));
 const cronSecret=String(env.CRON_SECRET||'');
 let caller:SchedulerCallerDeclaration|undefined;
 const protocol=env.ORON_SCHEDULER_PROTOCOL;
 if(protocol&&protocol!=='auto'&&protocol!=='legacy')problems.push('ORON_SCHEDULER_PROTOCOL must be auto or legacy');
 else if(protocol!=='legacy'&&env.ORON_AUTOMATION_ID){
  // The receiver accepts Railway-format instance IDs only, so a Vercel deployment ID is never declared (see docs/vercel-scheduler).
  const id=env.ORON_AUTOMATION_ID;
  if(!/^[a-z][a-z0-9-]{0,49}$/.test(id)||id===secret||id===siteAccessToken)problems.push('ORON_AUTOMATION_ID has an invalid identifier format');
  else caller={automationId:id};
 }
 return {enabled,adminEnabled:enabled&&env.ORON_VERCEL_SCHEDULER_ADMIN==='true',targetOrigin,secret,siteAccessToken,...(caller?{caller}:{}),interval,watchdogInterval,
  studentTopicWatchWorker:env.ORON_STUDENT_TOPIC_WATCH_WORKER==='true',deploymentId:String(env.VERCEL_DEPLOYMENT_ID||''),
  // The host that production routing answers on: the platform's production domain, or a named host for a qualification run.
  routingHost:String(env.ORON_VERCEL_SCHEDULER_HOST||env.VERCEL_PROJECT_PRODUCTION_URL||'').toLowerCase(),cronSecret:cronSecret.length>=LIMITS.minCronSecretChars?cronSecret:'',problems};
}
