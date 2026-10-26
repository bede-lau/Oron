import {routeTask, classifyAction} from './policy.ts';
export type RoutePlan = {tier:'fast'|'standard'|'reasoning';model:string;web:boolean;reason:string;maxOutputTokens:number;maxToolCalls:number;timeoutMs:number;estimatedMaxCostUsd:number|null};
export type RouterConfig = {fast?:string;standard?:string;reasoning?:string;reasoningEnabled?:boolean;multiStep?:boolean;calculation?:boolean;maxCostUsd?:number;outputUsdPerMillion?:Record<string,number>};
/** Bounded routing: multi-hop evidence uses standard synthesis; reasoning remains explicitly enabled. */
export function planRoute(text:string,web:boolean,config:RouterConfig={},escalate=false):RoutePlan {
 const base=routeTask(text,{web});
 const reasoning=escalate&&config.reasoningEnabled===true&&!!config.reasoning;
 const baseTier=config.multiStep||config.calculation?'standard':base.tier;
 const tier=reasoning?'reasoning':baseTier;
 const model=reasoning?config.reasoning!:baseTier==='fast'?(config.fast||'gpt-6-luna'):(config.standard||'gpt-6-sol');
 const maxOutputTokens=reasoning?4000:baseTier==='fast'?1600:2500;
 const rate=config.outputUsdPerMillion?.[model];
 if(rate!==undefined&&(!Number.isFinite(rate)||rate<0))throw new TypeError('Configured output rates must be finite non-negative numbers.');
 if(config.maxCostUsd!==undefined&&!Number.isFinite(config.maxCostUsd))throw new TypeError('Configured output budget must be finite.');
 const estimatedMaxCostUsd=rate===undefined?null:maxOutputTokens*rate/1_000_000;
 if(config.maxCostUsd!==undefined&&(config.maxCostUsd<=0||(estimatedMaxCostUsd!==null&&estimatedMaxCostUsd>config.maxCostUsd)))throw new RangeError('The model output budget exceeds the configured task cost limit.');
 const policy=classifyAction(text);
 return {tier,model,web:base.web,reason:reasoning?'owner_requested_reasoning_escalation':(config.multiStep?'multi_hop_evidence_investigation':config.calculation?'calculation_needs_standard_synthesis':base.reason)+(policy.status==='reject'?'; execution_not_available':''),maxOutputTokens,maxToolCalls:base.web?3:0,timeoutMs:90000,estimatedMaxCostUsd};
}
export type CapabilityContract={id:string;sources:string[];sideEffects:'none'|'internal'|'external';approval:'none'|'exact_once';timeoutMs:number;maxCalls:number;verifier:string};
export const CAPABILITIES:CapabilityContract[]=[
 {id:'answer',sources:['selected-personal','public-web'],sideEffects:'none',approval:'none',timeoutMs:90000,maxCalls:3,verifier:'known_citations_and_operational_evidence_receipt'},
 {id:'gmail-history',sources:['connected-owner-mailbox'],sideEffects:'none',approval:'none',timeoutMs:25000,maxCalls:2,verifier:'source_revision_and_connection_guard'},
 {id:'linked-public-read',sources:['authorized-mail-links','verified-public-discovery'],sideEffects:'none',approval:'none',timeoutMs:30000,maxCalls:16,verifier:'trusted_host_trace_and_current_source_guard'},
 {id:'public-resource-discovery',sources:['canonical-public-resource-urls'],sideEffects:'none',approval:'none',timeoutMs:90000,maxCalls:1,verifier:'private_free_input_then_bounded_config_read'},
 {id:'http-form-pilot',sources:['owner-reviewed-fields','inspected-fixture'],sideEffects:'internal',approval:'exact_once',timeoutMs:15000,maxCalls:1,verifier:'persisted_receipt'},
 {id:'vault-import',sources:['owner-upload'],sideEffects:'internal',approval:'none',timeoutMs:15000,maxCalls:50,verifier:'revision_conflict_preserved'}
];
