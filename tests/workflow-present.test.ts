import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

(globalThis as Data).__oronWorkflowPresentEnv={OPENAI_API_KEY:'present-key'};
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-workflow-present:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-workflow-present:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-workflow-present:env')return {format:'module',source:'export const env=globalThis.__oronWorkflowPresentEnv;',shortCircuit:true};
  if(url==='oron-workflow-present:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {presentRun}=await import('../lib/oron/workflow-chat.ts');
type Run=Parameters<typeof presentRun>[0];
const run=(research:Data,answer:Data):Run=>({status:'succeeded',limitations:[],plan:{steps:[{id:'research',module:'web.research'},{id:'answer',module:'evidence.synthesize'}]},steps:{research:{status:'succeeded',output:research,verified:true},answer:{status:'succeeded',output:answer,verified:true}}} as unknown as Run);

test('a succeeded workflow presents the verified synthesis answer',()=>{
 const {reply,completion}=presentRun(run({evidence:[]},{summary:'The Example Harbour Regatta starts on 5 July 2031.',citations:[{title:'Public page',url:'https://example.org/regatta'}],abstained:false}));
 assert.match(reply.summary,/5 July 2031/);assert.ok(reply.sources.some(s=>s.url==='https://example.org/regatta'));
 assert.equal(completion.status,'evidence_ready');
});

test('an abstained synthesis is never presented as done',()=>{
 const {reply,completion}=presentRun(run({evidence:[]},{summary:'The evidence does not state the start date.',citations:[],abstained:true}));
 assert.doesNotMatch(reply.summary,/^Done\./);assert.match(reply.summary,/does not state the start date/);
 assert.equal(completion.status,'incomplete');
});
