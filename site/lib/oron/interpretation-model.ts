import {runtime} from './store';
import {HttpError} from './auth';
import {agentRuntimeConfig,sendAgentRuntime} from './agent-runtime-client';

/**
 * The one place that names the model reading owner input (intent, fields,
 * revisions, and the form and dining roles) on web and Telegram.
 * No caller may fall back to OPENAI_MODEL_FAST / OPENAI_MODEL_DEFAULT: a
 * missing, mistyped or unsupported interpretation model is a named state.
 * Approval, credential and sensitivity gates stay deterministic in code.
 */
export const TERRA_MODEL_ID='gpt-6.1-terra' as const;
export const INTERPRETATION_MODEL_ENV='OPENAI_MODEL_INTERPRETATION' as const;
export const INTERPRETATION_ENDPOINT='https://api.openai.com/v1/responses' as const;
export const INTERPRETATION_ROLES=['turn_router','action_classifier','action_preparation','form_field_draft','form_private_evidence','form_public_drafter','form_revision','dining_request','workflow_planner','behavior_classifier','whatsapp_meeting_extraction','email_invitation_booking','email_commitment_extraction','document_commitment_extraction','shopping_intent'] as const;
export type InterpretationRole=typeof INTERPRETATION_ROLES[number];
export type InterpretationState='completed'|'unconfigured'|'unsupported'|'timeout'|'network_failed'|'cancelled'|'rate_limited'|'failed';
/** Telemetry is limited to these fields: no prompt, owner text, form value or model output. */
export type InterpretationTrace={role:InterpretationRole;model:string;state:InterpretationState;httpStatus:number|null;attempts:number;ms:number;startedAt:number;revision?:number};
import type {Data} from './store';

export class InterpretationModelError extends HttpError{
 readonly state:Exclude<InterpretationState,'completed'>;readonly role:InterpretationRole|null;readonly model:string;
 constructor(status:number,message:string,state:Exclude<InterpretationState,'completed'>,role:InterpretationRole|null,model:string){super(status,message,'interpretation_'+state);this.name='InterpretationModelError';this.state=state;this.role=role;this.model=model;}
}

/** Terra, or a dated Terra snapshot. Anything else is refused rather than used. */
const ALLOWED=/^gpt-6\.1-terra(?:-\d{4}-\d{2}-\d{2})?$/;
/** A refused setting is only ever reported as this literal: the raw value could be a mistakenly pasted secret. */
export const INVALID_MODEL='invalid' as const;
/** Telemetry and errors carry an allowlisted model name or the literal 'invalid', never a raw setting. */
export const safeModelName=(value:unknown):string=>typeof value==='string'&&ALLOWED.test(value)?value:INVALID_MODEL;
/**
 * Tells a real deadline from a caller cancellation and from a network failure.
 * The caller's own signal wins: an owner who cancelled did not hit a timeout.
 */
export function interpretationAbortState(error:unknown,callerSignal?:AbortSignal|null):'timeout'|'cancelled'|'network_failed'{
 if(callerSignal?.aborted)return 'cancelled';
 const name=error&&typeof error==='object'&&'name' in error?String((error as {name:unknown}).name):'';
 if(name==='TimeoutError')return 'timeout';
 if(name==='AbortError')return 'cancelled';
 return 'network_failed';
}
export function interpretationPolicy(env:Data=runtime() as Data):{model:string;source:'default'|'setting';setting:typeof INTERPRETATION_MODEL_ENV;api:'responses'}{
 const raw=env[INTERPRETATION_MODEL_ENV];
 if(raw===undefined||raw===null||raw==='')return {model:TERRA_MODEL_ID,source:'default',setting:INTERPRETATION_MODEL_ENV,api:'responses'};
 if(typeof raw!=='string'||!ALLOWED.test(raw))throw new InterpretationModelError(503,'Oron’s interpretation model setting is not the approved Terra model. Fix it in Settings and try again.','unsupported',null,INVALID_MODEL);
 return {model:raw,source:'setting',setting:INTERPRETATION_MODEL_ENV,api:'responses'};
}
export const interpretationModel=(env?:Data)=>interpretationPolicy(env).model;

const recent:InterpretationTrace[]=[];
/** Last 50 interpretation calls of this isolate: role, model and outcome only, never content. */
export function recentInterpretationTraces():InterpretationTrace[]{return recent.slice();}
export function clearInterpretationTraces(){recent.length=0;}
function record(trace:InterpretationTrace,sink?:InterpretationTrace[]){
 const safe:InterpretationTrace={role:trace.role,model:safeModelName(trace.model),state:trace.state,httpStatus:trace.httpStatus,attempts:trace.attempts,ms:trace.ms,startedAt:trace.startedAt,...(Number.isSafeInteger(trace.revision)?{revision:trace.revision}:{})};
 recent.push(safe);if(recent.length>50)recent.shift();sink?.push(safe);
 console.info('oron.interpretation',JSON.stringify({role:safe.role,model:safe.model,state:safe.state,httpStatus:safe.httpStatus,attempts:safe.attempts,...(safe.revision!==undefined?{revision:safe.revision}:{})}));
}
/** For interpretation callers that keep their own injected fetcher (workflow planner, behaviour classifier). */
export function traceInterpretation(role:InterpretationRole,model:string,state:InterpretationState,httpStatus:number|null,startedAt:number,revision?:number){record({role,model,state,httpStatus,attempts:1,ms:Date.now()-startedAt,startedAt,revision});}
export function interpretationStateForStatus(status:number):InterpretationState{return status>=200&&status<300?'completed':status===429?'rate_limited':status===404?'unsupported':'failed';}

function unsupportedModel(status:number,data:Data|null){
 if(status!==400&&status!==403&&status!==404)return false;
 const error=data&&typeof data.error==='object'&&data.error?data.error as Data:null;
 if(!error)return false;
 const code=String(error.code||''),message=String(error.message||''),param=String(error.param||'');
 return code==='model_not_found'||code==='unsupported_model'||param==='model'||/\bmodel\b.{0,80}\b(?:does not exist|not found|not supported|unsupported|do not have access|no access)\b/i.test(message);
}

export type InterpretationCall={role:InterpretationRole;body:Data;timeoutMs:number;totalMs?:number;maxAttempts?:number;trace?:InterpretationTrace[];signal?:AbortSignal;revision?:number};
/**
 * Sends one Responses API request for an interpretation role. The model is
 * always the configured interpretation model; a `model` in `body` is ignored.
 * Retries (a timeout, network failure, 408 or 5xx) happen only when the caller
 * allows more than one attempt; interpretation has no side effects.
 */
export async function callInterpretation(call:InterpretationCall):Promise<{data:Data;model:string;attempts:number;trace:InterpretationTrace}>{
 const env=runtime() as Data,startedAt=Date.now();
 let model:string;
 try{model=interpretationModel(env);}catch(error){if(error instanceof InterpretationModelError)record({role:call.role,model:error.model,state:'unsupported',httpStatus:null,attempts:0,ms:0,startedAt,revision:call.revision},call.trace);throw error;}
 const done=(state:InterpretationState,httpStatus:number|null,attempts:number)=>{const trace={role:call.role,model,state,httpStatus,attempts,ms:Date.now()-startedAt,startedAt,revision:call.revision};record(trace,call.trace);return trace;};
 let agentRuntime:ReturnType<typeof agentRuntimeConfig>;
 try{agentRuntime=agentRuntimeConfig(env);}catch{done('unconfigured',null,0);throw new InterpretationModelError(503,'The Railway agent runtime connection needs its URL and signing secret.','unconfigured',call.role,model);}
 if(!agentRuntime&&(typeof env.OPENAI_API_KEY!=='string'||!env.OPENAI_API_KEY)){done('unconfigured',null,0);throw new InterpretationModelError(503,'The OpenAI connection needs an API key.','unconfigured',call.role,model);}
 const payload={...call.body,model,store:false};
 const requestBody=JSON.stringify(agentRuntime?{role:call.role,response:payload}:payload);
 const maxAttempts=Math.max(1,call.maxAttempts??1),totalMs=call.totalMs??call.timeoutMs*maxAttempts;
 let attempts=0,response:Response|undefined;
 while(!response){
  attempts++;
  const remaining=totalMs-(Date.now()-startedAt),canRetry=attempts<maxAttempts&&remaining-call.timeoutMs>=0;
  try{
   const timeout=AbortSignal.timeout(Math.max(1,Math.min(call.timeoutMs,remaining)));
   const signal=call.signal?AbortSignal.any([timeout,call.signal]):timeout;
   const attempt=agentRuntime
    ?await sendAgentRuntime(agentRuntime,'/v1/interpretation',requestBody,signal)
    :await fetch(INTERPRETATION_ENDPOINT,{method:'POST',redirect:'manual',headers:{Authorization:`Bearer ${env.OPENAI_API_KEY}`,'Content-Type':'application/json'},body:requestBody,signal});
   if((attempt.status>=500||attempt.status===408)&&canRetry)continue;
   response=attempt;
  }catch(error){
   const state=interpretationAbortState(error,call.signal);
   // A cancelled call is never retried; a timeout or network failure is retried only within the caller's bound.
   if(state!=='cancelled'&&canRetry)continue;
   done(state,null,attempts);
   if(state==='cancelled')throw new InterpretationModelError(499,'That request was cancelled. Nothing was changed.','cancelled',call.role,model);
   if(state==='network_failed')throw new InterpretationModelError(502,'Oron could not reach OpenAI. Nothing was changed. Please try again.','network_failed',call.role,model);
   throw new InterpretationModelError(504,'Oron took too long to read that message. Please try again.','timeout',call.role,model);
  }
 }
 let data:Data|null=null;
 try{const parsed=await response.json() as unknown;data=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Data:null;}catch{data=null;}
 if(!response.ok){
  if(unsupportedModel(response.status,data)){done('unsupported',response.status,attempts);throw new InterpretationModelError(503,'Oron’s interpretation model is not available on this OpenAI account. Nothing was changed.','unsupported',call.role,model);}
  if(response.status===429){done('rate_limited',429,attempts);throw new InterpretationModelError(429,'OpenAI is at its usage limit. Check API credits or try again shortly.','rate_limited',call.role,model);}
  done('failed',response.status,attempts);
  throw new InterpretationModelError(502,'Oron could not read that message. Please try again.','failed',call.role,model);
 }
 if(!data){done('failed',response.status,attempts);throw new InterpretationModelError(502,'Oron could not read the model reply. Please try again.','failed',call.role,model);}
 return {data,model,attempts,trace:done('completed',response.status,attempts)};
}

/** Outcome of an Agents API session for telemetry: a deadline, a caller cancellation, a network failure, or a provider failure. */
export function agentFailureState(error:unknown,callerSignal?:AbortSignal|null):Exclude<InterpretationState,'completed'>{
 if(callerSignal?.aborted)return 'cancelled';
 const name=error&&typeof error==='object'&&'name' in error?String((error as {name:unknown}).name):'';
 const status=error&&typeof error==='object'&&'status' in error?Number((error as {status:unknown}).status):NaN;
 if(name==='TimeoutError'||status===504||status===408)return 'timeout';
 if(name==='AbortError')return 'cancelled';
 if(status===429)return 'rate_limited';
 if(status===404)return 'unsupported';
 if(name==='TypeError')return 'network_failed';
 return 'failed';
}
