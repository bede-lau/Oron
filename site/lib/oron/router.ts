import {routeTask, classifyAction} from './policy.ts';
export type RoutePlan = {tier:'fast'|'standard'|'reasoning';model:string;web:boolean;reason:string;maxOutputTokens:number;maxToolCalls:number;timeoutMs:number;estimatedMaxCostUsd:number|null};
export type RouterConfig = {fast?:string;standard?:string;reasoning?:string;reasoningEnabled?:boolean;maxCostUsd?:number;outputUsdPerMillion?:Record<string,number>};
/** Explicit bounded routing; escalation is opt-in and never introduces action tools. */
export function planRoute(text:string,web:boolean,config:RouterConfig={},escalate=false):RoutePlan {
 const base=routeTask(text,{web});
 const reasoning=escalate&&config.reasoningEnabled===true&&!!config.reasoning;
 const tier=reasoning?'reasoning':base.tier;
 const model=reasoning?config.reasoning!:base.tier==='fast'?(config.fast||'gpt-6-luna'):(config.standard||'gpt-6-sol');
 const maxOutputTokens=reasoning?4000:base.tier==='fast'?1600:2500;
 const rate=config.outputUsdPerMillion?.[model];
 if(rate!==undefined&&(!Number.isFinite(rate)||rate<0))throw new TypeError('Configured output rates must be finite non-negative numbers.');
 if(config.maxCostUsd!==undefined&&!Number.isFinite(config.maxCostUsd))throw new TypeError('Configured output budget must be finite.');
 const estimatedMaxCostUsd=rate===undefined?null:maxOutputTokens*rate/1_000_000;
 if(config.maxCostUsd!==undefined&&(config.maxCostUsd<=0||(estimatedMaxCostUsd!==null&&estimatedMaxCostUsd>config.maxCostUsd)))throw new RangeError('The model output budget exceeds the configured task cost limit.');
 const policy=classifyAction(text);
 return {tier,model,web:base.web,reason:reasoning?'owner_requested_reasoning_escalation':base.reason+(policy.status==='reject'?'; execution_not_available':''),maxOutputTokens,maxToolCalls:base.web?3:0,timeoutMs:90000,estimatedMaxCostUsd};
}
export type CapabilityContract={id:string;sources:string[];sideEffects:'none'|'internal'|'external';approval:'none'|'exact_once';timeoutMs:number;maxCalls:number;verifier:string};
export const CAPABILITIES:CapabilityContract[]=[
 {id:'answer',sources:['selected-personal','public-web'],sideEffects:'none',approval:'none',timeoutMs:90000,maxCalls:2,verifier:'schema_and_known_citations'},
 {id:'http-form-pilot',sources:['owner-reviewed-fields','inspected-fixture'],sideEffects:'internal',approval:'exact_once',timeoutMs:15000,maxCalls:1,verifier:'persisted_receipt'},
 {id:'vault-import',sources:['owner-upload'],sideEffects:'internal',approval:'none',timeoutMs:15000,maxCalls:50,verifier:'revision_conflict_preserved'}
];
