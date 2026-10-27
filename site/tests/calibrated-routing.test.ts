import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronRoutingTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-routing-test:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-routing-test:env')return {format:'module',source:'export const env=globalThis.__oronRoutingTestEnv;',shortCircuit:true};return next(url,context);}});
const routing=await import('../lib/oron/calibrated-routing.ts');
const {planRoute}=await import('../lib/oron/router.ts');
const config={fast:'gpt-6-luna',standard:'gpt-6-sol',outputUsdPerMillion:{'gpt-6-luna':2,'gpt-6-sol':10}};
const plans=(text:string,web=false)=>({fast:planRoute(text.slice(0,200),web,{...config}),standard:planRoute(text,web,{...config,multiStep:true})});
const features=(message:string,extra:Partial<Parameters<typeof routing.routingFeatures>[0]>={})=>routing.routingFeatures({message,web:false,memoryHits:0,sourceHits:0,historyTurns:0,temporalEvidence:0,temporalAmbiguous:false,selectedSources:false,dispatchTool:null,attachments:0,escalate:false,multiStep:false,calculation:false,...extra});

test('switch off: the v140 route is returned untouched',()=>{
 delete testEnv.ORON_MEMORY_PILOT_ROUTING;
 const base=planRoute('where do I live',false,config);
 const d=routing.applyCalibratedRouting(base,features('where do I live'),plans('where do I live'));
 assert.equal(d.pilot,'off');assert.strictEqual(d.route,base);
});

test('protected turns keep the v140 route: actions, selected sources, credentials, forgetting, reasoning opt-in, attachments',()=>{
 testEnv.ORON_MEMORY_PILOT_ROUTING='calibrated';
 const cases:Array<[string,Partial<Parameters<typeof routing.routingFeatures>[0]>]>=[['book a table for both of us and then email them',{}],['what did the report say',{selectedSources:true}],['what is my wifi password and the total',{}],['forget everything about my old address',{}],['how many miles across both trips',{escalate:true}],['summarise the attachment',{attachments:1}],['send the plan',{dispatchTool:'create_calendar_event'}]];
 for(const [text,extra] of cases){const base=planRoute(text,false,config);const d=routing.applyCalibratedRouting(base,features(text,extra),plans(text));assert.equal(d.pilot,'protected',text);assert.strictEqual(d.route,base);}
});

test('escalation: a fast-routed multi-hop arithmetic turn moves to the configured standard model within the cost ceiling; the same models and budgets as the v140 planner',()=>{
 testEnv.ORON_MEMORY_PILOT_ROUTING='calibrated';
 const text='how many days between each of the two trips combined with the total cost';
 const base=planRoute(text,false,config);assert.equal(base.tier,'fast');
 const d=routing.applyCalibratedRouting(base,features(text,{temporalEvidence:2}),plans(text),{maxCostUsd:1});
 assert.equal(d.pilot,'escalated');assert.equal(d.route.model,'gpt-6-sol');assert.equal(d.route.tier,'standard');assert.equal(d.route.maxOutputTokens,2500);assert.ok(d.pFastPass!<0.55);
 const capped=routing.applyCalibratedRouting(base,features(text,{temporalEvidence:2}),plans(text),{maxCostUsd:0.00001});
 assert.equal(capped.pilot,'unchanged','cost ceiling blocks escalation');assert.equal(capped.route.model,'gpt-6-luna');
});

test('de-escalation only on very high confidence and never for multi-hop, temporal, arithmetic or writing turns; OOD features keep the base route',()=>{
 testEnv.ORON_MEMORY_PILOT_ROUTING='calibrated';
 const long='Please compare these two notes.\n'.repeat(1)+'x'.repeat(720);
 const base=planRoute(long,false,config);assert.equal(base.tier,'standard');
 const d=routing.applyCalibratedRouting(base,features(long,{memoryHits:3}),plans(long));
 assert.notEqual(d.pilot,'de-escalated','long comparison stays standard');
 const easy='summarise my coffee preference';const easyBase=planRoute(easy,false,config);assert.equal(easyBase.tier,'standard');
 const e=routing.applyCalibratedRouting(easyBase,features(easy,{memoryHits:4,historyTurns:2}),plans(easy));
 assert.ok(['unchanged','de-escalated'].includes(e.pilot));if(e.pilot==='de-escalated')assert.equal(e.route.model,'gpt-6-luna');
 const ood='a '.repeat(4000);const oodBase=planRoute(ood,false,config);
 assert.equal(routing.applyCalibratedRouting(oodBase,features(ood),plans(ood)).pilot,'ood');
});

test('ambiguous temporal evidence yields a clarification hint without changing the model',()=>{
 testEnv.ORON_MEMORY_PILOT_ROUTING='calibrated';
 const text='where is Acme located';const base=planRoute(text,false,config);
 const d=routing.applyCalibratedRouting(base,features(text,{temporalEvidence:2,temporalAmbiguous:true}),plans(text),{clarification:'Two memories give different located at facts for Acme Ltd; ask which one applies'});
 assert.equal(d.pilot,'clarify');assert.equal(d.route.model,base.model);assert.match(String(d.clarification),/ask which one/);
});

test('calibration override: env JSON merges over the development default and is versioned',()=>{
 testEnv.ORON_MEMORY_PILOT_ROUTING='calibrated';testEnv.ORON_MEMORY_PILOT_ROUTING_CALIBRATION=JSON.stringify({version:'dev-test',thresholds:{escalateBelow:0.99}});
 const text='what is my address';const base=planRoute(text,false,config);
 const d=routing.applyCalibratedRouting(base,features(text),plans(text));
 assert.equal(d.calibration,'dev-test');assert.equal(d.pilot,'escalated');
 delete testEnv.ORON_MEMORY_PILOT_ROUTING_CALIBRATION;
});
