import {interpretationAbortState,interpretationStateForStatus,traceInterpretation,type InterpretationRole} from './interpretation-model';
import {fetchOpenAI} from './openai-runtime-fetch';

const endpoint='https://api.openai.com/v1/responses';
type RequestBody={instructions:string;input:string;text:object};
type TextEnvelope={output?:Array<{type?:string;content?:Array<{type?:string;text?:string}>}>};
type ModelConfig={apiKey?:string;model?:string;maxCostUsd?:number;outputUsdPerMillion?:Record<string,number>;fetcher?:typeof fetch};

export function outputMessageText({output=[]}:TextEnvelope){
 return (output||[]).filter(item=>item.type==='message').flatMap(item=>item.content||[]).filter(part=>part.type==='output_text').map(part=>part.text||'').join('');
}

export function tracedJsonResponse<T extends string>(config:ModelConfig,role:InterpretationRole,maxOutputTokens:number,timeoutMs:number,retryState:T){
 const model=config.model;
 if(!config.apiKey||!model)return null;
 if(config.maxCostUsd!==undefined){
  if(!Number.isFinite(config.maxCostUsd)||config.maxCostUsd<=0)return null;
  const rate=config.outputUsdPerMillion&&Object.hasOwn(config.outputUsdPerMillion,model)?config.outputUsdPerMillion[model]:undefined;
  if(typeof rate!=='number'||!Number.isFinite(rate)||rate<0||maxOutputTokens*rate/1_000_000>config.maxCostUsd)return null;
 }
 const fetcher=config.fetcher??fetchOpenAI;
 return async (makeBody:()=>RequestBody):Promise<{status:'ok';output:unknown}|{status:T|'invalid'}>=>{
  const startedAt=Date.now();
  let response:Response;
  try{
   response=await fetcher(endpoint,{method:'POST',headers:{Authorization:`Bearer ${config.apiKey}`,'Content-Type':'application/json'},signal:AbortSignal.timeout(timeoutMs),
    body:JSON.stringify({model,store:false,max_output_tokens:maxOutputTokens,...makeBody()})});
  }catch(error){traceInterpretation(role,model,interpretationAbortState(error),null,startedAt);return {status:retryState};}
  traceInterpretation(role,model,interpretationStateForStatus(response.status),response.status,startedAt);
  if(!response.ok)return {status:response.status===429||response.status>=500?retryState:'invalid'};
  try{return {status:'ok',output:JSON.parse(outputMessageText(await response.json() as TextEnvelope))};}catch{return {status:'invalid'};}
 };
}
