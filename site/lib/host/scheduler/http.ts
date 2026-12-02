// Composition and HTTP entries for the Vercel wake-up candidate. Both entries answer 404 unless switched on:
// the queue consumer needs ORON_VERCEL_SCHEDULER=queue with valid settings, the admin entry also needs
// ORON_VERCEL_SCHEDULER_ADMIN=true and a request signed with the existing scheduler HMAC for its exact path,
// and the cron sweep also needs CRON_SECRET and the platform's bearer for it.
import {db,runtime} from '@/lib/oron/store';
import {HttpError} from '@/lib/oron/auth';
import {verifySchedulerRequest} from '@/lib/oron/scheduler-ingress';
import {readSchedulerConfig,type SchedulerConfig,type SchedulerSql,type WakePublisher} from './contract';
import {createWakeupEngine,type WakeupEngine} from './engine';

export const ADMIN_PATH='/api/scheduler/vercel-wakeup/';
const SETTINGS=['ORON_VERCEL_SCHEDULER','ORON_VERCEL_SCHEDULER_ADMIN','ORON_VERCEL_SCHEDULER_TARGET','SCHEDULER_SECRET','ORON_SITE_ACCESS_TOKEN','ORON_TICK_INTERVAL_MS',
 'ORON_STUDENT_TOPIC_WATCH_WORKER','ORON_SCHEDULER_PROTOCOL','ORON_AUTOMATION_ID','ORON_ALLOW_HTTP_FIXTURE','ORON_VERCEL_SCHEDULER_WATCHDOG_MS','ORON_VERCEL_SCHEDULER_ENV','ORON_VERCEL_SCHEDULER_HOST','CRON_SECRET'] as const;
export type SchedulerOverrides={publish?:WakePublisher;fetchImpl?:typeof fetch;now?:()=>number;log?:(line:string)=>void;deploymentId?:string;vercelEnv?:string;productionHost?:string;onVercel?:boolean};

export function currentSchedulerConfig(overrides:Pick<SchedulerOverrides,'deploymentId'|'vercelEnv'|'productionHost'>={}):SchedulerConfig{
 const source=runtime() as unknown as Record<string,unknown>;
 const named=Object.fromEntries(SETTINGS.map(name=>[name,typeof source[name]==='string'?source[name] as string:undefined]));
 // The deployment and its environment come from the platform, never from a setting an operator can type.
 const platform=typeof process!=='undefined'?process.env:{} as Record<string,string|undefined>;
 return readSchedulerConfig({...named,VERCEL_DEPLOYMENT_ID:overrides.deploymentId??platform.VERCEL_DEPLOYMENT_ID,VERCEL_ENV:overrides.vercelEnv??platform.VERCEL_ENV,VERCEL_PROJECT_PRODUCTION_URL:overrides.productionHost??platform.VERCEL_PROJECT_PRODUCTION_URL});
}
async function engineFor(config:SchedulerConfig,overrides:SchedulerOverrides):Promise<WakeupEngine>{
 const publish=overrides.publish??(await import('./vercel-queue')).vercelWakePublisher;
 return createWakeupEngine({sql:db() as unknown as SchedulerSql,publish,config,...(overrides.fetchImpl?{fetchImpl:overrides.fetchImpl}:{}),...(overrides.now?{now:overrides.now}:{}),...(overrides.log?{log:overrides.log}:{})});
}
const notFound=()=>new Response(null,{status:404});
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});

/** Queue consumer entry. `deliver` adapts the provider callback; tests pass the decoded message straight through. */
export async function wakeConsumer(request:Request,overrides:SchedulerOverrides&{deliver?:(request:Request,handle:(message:unknown)=>Promise<unknown>)=>Promise<Response>}={}):Promise<Response>{
 const config=currentSchedulerConfig(overrides);
 // Switched off on Vercel, a delivery from the queue is acknowledged without work so the chain ends instead of being retried for its whole retention.
 // Anywhere else, and for anything that is not a queue delivery, the entry does not exist.
 const drain=overrides.onVercel??(typeof process!=='undefined'&&process.env.VERCEL==='1');
 if((!config.enabled||config.problems.length)&&!(drain&&request.headers.get('ce-type')==='com.vercel.queue.v2beta'))return notFound();
 const engine=await engineFor(config,overrides);
 const deliver=overrides.deliver??(await import('./vercel-queue')).vercelWakeCallback;
 return deliver(request,message=>engine.handle(message));
}

/**
 * Signed admin entry. `POST start | stop | repair | recover`, `GET health`, and `POST promote/<deployment>/<generation>`.
 * The signature covers the exact path, so a promotion's target deployment and the generation it was decided against are signed too.
 * `start` and `promote` change which deployment may send, so they also check the routing they were meant to arrive by: the request
 * must be addressed to the production host and must have reached the deployment it is about.
 */
export async function wakeAdmin(request:Request,action:string,overrides:SchedulerOverrides={},promotion?:{deployment:string;generation:string}):Promise<Response>{
 const config=currentSchedulerConfig(overrides);
 const allowed=request.method==='GET'?action==='health':request.method==='POST'&&(promotion?action==='promote':['start','stop','repair','recover'].includes(action));
 if(!config.adminEnabled||!allowed)return notFound();
 if(promotion&&(!/^[A-Za-z0-9_]{1,64}$/.test(promotion.deployment)||!/^[1-9]\d{0,8}$/.test(promotion.generation)))return notFound();
 const path=ADMIN_PATH+(promotion?`promote/${promotion.deployment}/${promotion.generation}`:action);
 try{await verifySchedulerRequest(request.headers,path,overrides.now?.()??Date.now());}
 catch(error){if(error instanceof HttpError)return json({error:error.status===403?'Scheduler ingress is not enabled.':'Unauthorized'},error.status);throw error;}
 const engine=await engineFor(config,overrides);
 if(action==='health')return json(await engine.health());
 if(action==='start'||action==='promote'){
  // Vercel routes the production host to the deployment serving production, so a request that carries that host and landed on the
  // named deployment shows the routing the operator intended. A deployment URL, another host or another deployment is refused unchanged.
  const routed=!!config.routingHost&&new URL(request.url).host.toLowerCase()===config.routingHost&&(!promotion||promotion.deployment===config.deploymentId);
  if(!routed)return json({ok:false,reason:'routing'},409);
 }
 const result=action==='start'?await engine.start():action==='promote'?await engine.promote({expectedGeneration:Number(promotion!.generation)})
  :action==='stop'?await engine.stop():action==='repair'?await engine.repair():await engine.recover();
 return json(result,result.ok?200:409);
}

function sameSecret(presented:string,expected:string){
 const x=new TextEncoder().encode(presented),y=new TextEncoder().encode(expected);
 let diff=x.length^y.length;for(let i=0;i<Math.max(x.length,y.length);i++)diff|=(x[i]??0)^(y[i]??0);
 return diff===0;
}
/**
 * Periodic recovery entry for Vercel Cron (`GET .../sweep/<00-23>`, one daily job per hour slot). The cron secret only admits the
 * request; it proves nothing about routing, so a sweep repairs the chain of the deployment the control row already names and does
 * nothing on any other. It 404s unless the consumer is on and a `CRON_SECRET` of 16+ characters is set.
 */
export async function wakeSweep(request:Request,slot:string,overrides:SchedulerOverrides={}):Promise<Response>{
 const config=currentSchedulerConfig(overrides);
 if(!config.enabled||config.problems.length||!config.cronSecret||request.method!=='GET'||!/^([01]\d|2[0-3])$/.test(slot))return notFound();
 const presented=request.headers.get('authorization')||'';
 if(!presented.startsWith('Bearer ')||!sameSecret(presented.slice(7),config.cronSecret))return json({error:'Unauthorized'},401);
 const engine=await engineFor(config,overrides);
 const result=await engine.recover();
 return json({ok:result.ok,action:result.action,...('reason' in result?{reason:result.reason}:{})},result.ok?200:503);
}
