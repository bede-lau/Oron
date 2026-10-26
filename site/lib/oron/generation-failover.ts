import {db,keyGet,keySet,put,runtime,settings,type Data} from './store';
import {HttpError} from './auth';
import {emitEvent} from './events';

/**
 * Opt-in generation-provider failover (B7). The owner enables it in Settings and names which
 * data routes each extra provider may receive. A synthesis request is tried on the primary
 * provider, and only classified transient failures move it to the next allowed provider,
 * within one shared deadline and cost budget. Each attempt leaves a content-free receipt.
 * Generation has no external side effect, so a retried attempt never repeats one.
 */
export type GenerationFailureCode='timeout'|'rate_limited'|'server_error'|'network'|'auth'|'invalid_request'|'budget'|'unknown';
export type DataRoute='public'|'private';
export type GenerationProvider={id:string;baseUrl:string;apiKey:string;model:string;dataRoutes:DataRoute[];usdPerMillionOutputTokens:number|null};
export const FAILOVER_LIMITS={cooldownMs:45_000,maxAttempts:3,minRemainingMs:3_000,maxProviders:3,maxReceipts:200} as const;
export const RECEIPT_KIND='provider-receipt';
export type ProviderReceipt={provider:string;model:string;attempt:number;status:'ok'|'failed'|'skipped';failure?:GenerationFailureCode;httpStatus?:number;durationMs:number;dataRoute:DataRoute;reason?:string};

export class GenerationFailoverError extends HttpError{receipts:ProviderReceipt[];constructor(status:number,message:string,receipts:ProviderReceipt[]){super(status,message);this.receipts=receipts;}}

export function classifyFailure(input:{status?:number;error?:unknown;timedOut?:boolean}):GenerationFailureCode{
 if(input.timedOut)return 'timeout';
 if(input.error){const name=input.error instanceof Error?input.error.name:'';if(name==='TimeoutError'||name==='AbortError')return 'timeout';return 'network';}
 const status=input.status??0;
 if(status===429)return 'rate_limited';
 if(status===401||status===403)return 'auth';
 if(status>=500)return 'server_error';
 if(status>=400)return 'invalid_request';
 return 'unknown';
}
export const RETRYABLE:ReadonlySet<GenerationFailureCode>=new Set(['timeout','rate_limited','server_error','network']);

export type FailoverSettings={enabled:boolean;fallbackDataRoutes:DataRoute[]};
export async function failoverSettings(owner:string):Promise<FailoverSettings>{
 const prefs=await settings(owner);
 const raw=prefs.generationFailover&&typeof prefs.generationFailover==='object'?prefs.generationFailover as Data:{};
 const routes:DataRoute[]=Array.isArray(raw.fallbackDataRoutes)?(raw.fallbackDataRoutes as unknown[]).filter((r):r is DataRoute=>r==='public'||r==='private'):['public'];
 return {enabled:raw.enabled===true,fallbackDataRoutes:[...new Set(routes)]};
}

/** Primary is the configured OpenAI endpoint; one optional fallback from private environment settings. */
export function configuredProviders(owner:FailoverSettings,env=runtime()):GenerationProvider[]{
 const providers:GenerationProvider[]=[];
 if(env.OPENAI_API_KEY)providers.push({id:'openai',baseUrl:'https://api.openai.com/v1',apiKey:env.OPENAI_API_KEY,model:'',dataRoutes:['public','private'],usdPerMillionOutputTokens:null});
 if(owner.enabled&&env.GENERATION_FALLBACK_API_KEY&&env.GENERATION_FALLBACK_BASE_URL&&env.GENERATION_FALLBACK_MODEL){
  let base:URL|null=null;try{base=new URL(env.GENERATION_FALLBACK_BASE_URL);}catch{base=null;}
  if(base&&base.protocol==='https:')providers.push({id:'fallback',baseUrl:base.toString().replace(/\/$/,''),apiKey:env.GENERATION_FALLBACK_API_KEY,model:env.GENERATION_FALLBACK_MODEL,dataRoutes:owner.fallbackDataRoutes,usdPerMillionOutputTokens:Number(env.GENERATION_FALLBACK_USD_PER_MILLION_OUTPUT)||null});
 }
 return providers.slice(0,FAILOVER_LIMITS.maxProviders);
}

const cooldownKey=(owner:string,provider:string)=>`provider-cooldown:${owner}:${provider}`;
export async function providerCooldown(owner:string,provider:string,now=Date.now()){const raw=await keyGet(cooldownKey(owner,provider));const until=raw?Number(raw):0;return until>now?until:null;}
async function setCooldown(owner:string,provider:string,until:number){await keySet(cooldownKey(owner,provider),String(until));}

export type GenerateInput={owner:string;body:Data;dataRoute:DataRoute;deadlineMs:number;costBudgetUsd:number|null;maxOutputTokens:number;idempotencyKey:string;fetchImpl?:typeof fetch;now?:()=>number};
export type GenerateResult={response:Response;provider:GenerationProvider;model:string;receipts:ProviderReceipt[];failedOver:boolean};

/**
 * Try providers in order under one deadline. A non-retryable failure (auth, invalid request)
 * stops immediately; retryable failures put the provider in cooldown and move on when another
 * provider is allowed for this data route and the remaining deadline and budget permit.
 */
export async function generateWithFailover(input:GenerateInput):Promise<GenerateResult>{
 const fetchImpl=input.fetchImpl??fetch;const clock=input.now??Date.now;
 const started=clock();const deadlineAt=started+input.deadlineMs;
 const prefs=await failoverSettings(input.owner);
 const providers=configuredProviders(prefs);
 if(!providers.length)throw new GenerationFailoverError(503,'No generation provider is configured.',[]);
 const receipts:ProviderReceipt[]=[];let spentUsd=0;
 const record=async(receipt:ProviderReceipt)=>{receipts.push(receipt);try{await put(input.owner,RECEIPT_KIND,{...receipt,idempotencyKey:input.idempotencyKey,at:clock()});await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${RECEIPT_KIND}' AND id NOT IN (SELECT id FROM records WHERE owner=? AND kind='${RECEIPT_KIND}' ORDER BY created_at DESC,rowid DESC LIMIT ${FAILOVER_LIMITS.maxReceipts})`).bind(input.owner,input.owner).run();}catch{/* receipts never block an answer */}};
 for(const [index,provider] of providers.entries()){
  if(receipts.filter(r=>r.status!=='skipped').length>=FAILOVER_LIMITS.maxAttempts)break;
  if(!provider.dataRoutes.includes(input.dataRoute)){await record({provider:provider.id,model:provider.model||String(input.body.model),attempt:index+1,status:'skipped',durationMs:0,dataRoute:input.dataRoute,reason:'data_route_not_allowed'});continue;}
  // Cooldown is an ordering hint, never a fence: the only provider allowed for this data route is always tried.
  const alternatives=providers.filter(p=>p.id!==provider.id&&p.dataRoutes.includes(input.dataRoute));
  const cooldown=alternatives.length?await providerCooldown(input.owner,provider.id,clock()):null;
  if(cooldown){await record({provider:provider.id,model:provider.model||String(input.body.model),attempt:index+1,status:'skipped',durationMs:0,dataRoute:input.dataRoute,reason:'cooldown'});continue;}
  const remaining=deadlineAt-clock();
  if(remaining<FAILOVER_LIMITS.minRemainingMs){await record({provider:provider.id,model:provider.model||String(input.body.model),attempt:index+1,status:'skipped',durationMs:0,dataRoute:input.dataRoute,reason:'deadline'});break;}
  const estimate=provider.usdPerMillionOutputTokens===null?0:input.maxOutputTokens*provider.usdPerMillionOutputTokens/1_000_000;
  if(input.costBudgetUsd!==null&&spentUsd+estimate>input.costBudgetUsd){await record({provider:provider.id,model:provider.model||String(input.body.model),attempt:index+1,status:'skipped',durationMs:0,dataRoute:input.dataRoute,failure:'budget',reason:'cost_budget'});continue;}
  const model=provider.model||String(input.body.model);
  const attemptStart=clock();
  let response:Response|null=null;let failure:GenerationFailureCode|null=null;
  try{response=await fetchImpl(`${provider.baseUrl}/responses`,{method:'POST',headers:{Authorization:`Bearer ${provider.apiKey}`,'Content-Type':'application/json','Idempotency-Key':input.idempotencyKey},body:JSON.stringify({...input.body,model}),signal:AbortSignal.timeout(Math.max(1,remaining))});}
  catch(error){failure=classifyFailure({error});}
  const durationMs=clock()-attemptStart;
  if(response&&response.ok){spentUsd+=estimate;await record({provider:provider.id,model,attempt:index+1,status:'ok',httpStatus:response.status,durationMs,dataRoute:input.dataRoute});if(index>0)await emitEvent(input.owner,{type:'provider.failover',key:input.idempotencyKey,note:provider.id});return {response,provider,model,receipts,failedOver:index>0};}
  if(response&&!response.ok)failure=classifyFailure({status:response.status});
  spentUsd+=estimate;
  await record({provider:provider.id,model,attempt:index+1,status:'failed',failure:failure??'unknown',httpStatus:response?.status,durationMs,dataRoute:input.dataRoute});
  if(!failure||!RETRYABLE.has(failure)){
   // Non-transient: hand the real response back so the caller keeps its existing error handling.
   if(response)return {response,provider,model,receipts,failedOver:index>0};
   throw new GenerationFailoverError(502,'The model could not answer. Please try again.',receipts);
  }
  await setCooldown(input.owner,provider.id,clock()+FAILOVER_LIMITS.cooldownMs);
  if(index===providers.length-1&&response)return {response,provider,model,receipts,failedOver:index>0};
 }
 const last=[...receipts].reverse().find(r=>r.status==='failed')??receipts.at(-1);
 throw new GenerationFailoverError(last?.failure==='timeout'?504:502,last?.failure==='timeout'?'Oron took too long to answer. Please try again.':'The model could not answer. Please try again.',receipts);
}

export async function recentReceipts(owner:string,limit=20){
 const rows=(await db().prepare(`SELECT data,created_at FROM records WHERE owner=? AND kind='${RECEIPT_KIND}' ORDER BY created_at DESC LIMIT ?`).bind(owner,Math.min(limit,100)).all<{data:string;created_at:number}>()).results||[];
 return rows.map(row=>({...JSON.parse(row.data),createdAt:row.created_at}));
}
