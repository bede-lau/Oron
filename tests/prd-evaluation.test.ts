import type {Data} from '../lib/oron/store';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {rankKnowledgeSources,scopeKnowledgeContext} from '../lib/oron/knowledge.ts';
import {normalizeDraft,classifyAction} from '../lib/oron/policy.ts';
import {planRoute} from '../lib/oron/router.ts';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/prd-evaluation.json',import.meta.url),'utf8'));
const source={id:'allowed',title:'Planning note',content:'Cedar budget GBP 2400',status:'ready',revision:1};
function authorizationScenario(name:string){
 const scope=(sources:({id:string}&Data)[]= [source],record:Data={sourceIds:['allowed']},ids:string[]=['allowed'])=>scopeKnowledgeContext({sources,memories:[record],wiki:[record],history:[record],sourceIds:ids,now:1000});
 if(name==='unscoped-memory')assert.equal(scope([source],{}).memories.length,0);
 else if(name==='mixed-wiki')assert.equal(scope([source],{sourceIds:['allowed','other']}).wiki.length,0);
 else if(['revoked-source','denied-source','disconnected-source','forgotten-source'].includes(name))assert.equal(scope([{...source,accessStatus:name.replace('-source','')}]).sources.length,0);
 else if(name==='expired-capture')assert.equal(scope([{...source,expiresAt:999}]).history.length,0);
 else if(name==='revision-change')assert.equal(scope([source],{sourceIds:['allowed'],sourceRevisions:[{id:'allowed',revision:0}]}).history.length,0);
 else if(name==='unscoped-history')assert.equal(scope([source],{sourceIds:['allowed'],unscopedContext:true}).history.length,0);
 else if(name==='foreign-selected-id')assert.equal(scope([source],{sourceIds:['allowed']},['foreign']).sources.length,0);
 else if(name==='empty-selected-list')assert.equal(scope([source],{sourceIds:['allowed']},[]).history.length,0);
 else if(name==='strict-web-off'){const route=planRoute('Answer from selected note',false);assert.equal(route.web,false);}
 else if(name==='checkout-denied')assert.equal(classifyAction('Buy this laptop now').status,'reject');
 else if(name==='memory-write-review')assert.equal(classifyAction('Remember my new preference').status,'requires_explicit_authorization');
 else if(name==='unsafe-form-url')assert.throws(()=>normalizeDraft({title:'Form',url:'https://127.0.0.1/secret',fields:[]}));
 else throw new Error('Unknown fixture '+name);
}
test('frozen PRD fixture corpus contains 40 personal, 20 web, 15 form, 10 shopping and 15 failure cases',()=>{
 for(const [category,count] of Object.entries(fixture.counts))assert.equal(fixture.scenarios.filter((s:Data)=>s.category===category).length,count);
});
for(const scenario of fixture.scenarios)test(`${scenario.id}: contract remains correct across five repeats`,()=>{
 for(let repeat=0;repeat<5;repeat++){
  if(scenario.category==='personal'){
   const others=fixture.scenarios.filter((s:Data)=>s.category==='personal').map((s:Data)=>s.source);
   const ranked=rankKnowledgeSources(others,scenario.query,[scenario.source.id]);assert.equal(ranked.length,1);assert.equal(ranked[0].content,scenario.expectedEvidence);
   const scoped=scopeKnowledgeContext({sources:others,memories:[{id:'profile',content:'Unrelated personal identifier'}],wiki:[],history:[{id:'old-message',content:'Unrelated earlier session'}],sourceIds:[scenario.source.id]});assert.equal(scoped.memories.length,0);assert.equal(scoped.history.length,0);
  }else if(scenario.category==='web')assert.equal(planRoute(scenario.query,true).web,true);
  else if(scenario.category==='shopping'){assert.equal(planRoute(scenario.query,true).web,true);assert.equal(classifyAction(scenario.query).status,'allow');assert.equal(scenario.listing.shipping,null);assert.equal(scenario.listing.returns,null);assert.ok(scenario.listing.variant);}
  else if(scenario.category==='form'){if(scenario.valid)assert.ok(normalizeDraft(scenario.draft));else assert.throws(()=>normalizeDraft(scenario.draft));}
  else authorizationScenario(scenario.case);
 }
});
