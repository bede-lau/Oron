import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true'};(globalThis as unknown as Data).__oronImproveEnv=environment;(globalThis as unknown as Data).__oronImproveUser={userId:'owner'};
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-improve:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-improve:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-improve:env')return {format:'module',source:'export const env=globalThis.__oronImproveEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-improve:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronImproveUser;',shortCircuit:true};return next(url,context);}});

const {recordSkillTrace,proposeImprovement,verifyProposalBinding,rejectProposal,archiveProposal,restoreProposal,evaluationHashOf}=await import('../lib/oron/skill-improvement.ts');
const {learningStore}=await import('../lib/oron/learning.ts');
const {saveSettings,put}=await import('../lib/oron/store.ts');
const {POST:ROUTE_POST,GET:ROUTE_GET}=await import('../app/api/[...path]/route.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=(async()=>{throw new Error('no network in this fixture');}) as typeof fetch;
 return {sqlite};
}
const definition={title:'Thank-you reply',template:'Thanks for this: {{input}}',maxOutputChars:500,capabilities:['draft_reply'],fixtures:[{id:'a',input:'the notes',expectedOutput:'Thanks for this: the notes',heldOut:false},{id:'b',input:'lunch',expectedOutput:'Thanks for this: lunch',heldOut:false},{id:'c',input:'the intro',expectedOutput:'Thanks for this: the intro',heldOut:true}]};
async function installedSkill(){return put('owner','skill',{definition,version:1,status:'active',privileges:['draft_reply'],sourceIds:[],memoryIds:[],wikiIds:[]},'skill-1');}

test('improvement is opt-in, consumes traces into a hash-bound proposal and never promotes',async t=>{
 const {sqlite}=fixture(t);
 const skill=await installedSkill();
 await assert.rejects(recordSkillTrace('owner',{skillId:skill.id,input:'the slides',output:'Thanks for this: the slides',outcome:'success'}),/off/,'traces are not recorded until the owner opts in');
 assert.deepEqual(await proposeImprovement('owner',skill.id),{status:'disabled'});
 await saveSettings('owner',{skillImprovementEnabled:true});
 await recordSkillTrace('owner',{skillId:skill.id,input:'the slides',output:'Thanks for this: the slides',outcome:'success'});
 await recordSkillTrace('owner',{skillId:skill.id,input:'broken',output:'Thanks for this: broken',outcome:'failure'});
 await assert.rejects(recordSkillTrace('owner',{skillId:skill.id,input:'x',outcome:'corrected'}),/corrected output/);
 await assert.rejects(recordSkillTrace('owner',{skillId:'missing',input:'x',outcome:'success'}),/Skill not found/);
 const result=await proposeImprovement('owner',skill.id,1000);
 assert.equal(result.status,'proposed');
 if(result.status!=='proposed')return;
 assert.equal(result.templateChangeNeeded,false);
 assert.equal(result.proposal.status,'proposed');assert.equal(result.proposal.origin,'improvement');assert.equal(result.proposal.baseVersion,1);
 assert.equal(result.proposal.definition.fixtures.length,4);
 assert.equal(result.proposal.definition.fixtures[3].heldOut,true);
 assert.equal(result.evaluationHash,await evaluationHashOf(result.proposal.definition,1));
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='skill' AND json_extract(data,'$.version')=1").get()!.n,1,'the installed skill is untouched');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='skill-trace' AND json_extract(data,'$.consumedBy') IS NOT NULL").get()!.n,1,'the recorded success trace is consumed (the pre-opt-in trace was refused)');
 assert.equal((await proposeImprovement('owner',skill.id)).status,'no_traces','failure traces alone never produce a proposal');
 const learning=learningStore(environment.DB);
 const bound=await verifyProposalBinding('owner',result.proposal.id);
 assert.equal(bound.evaluation?.passed,true);
 const evaluated=await learning.evaluate('owner',result.proposal.id);
 assert.equal(evaluated.status,'evaluated');
 // Tampering with the stored definition breaks the binding before evaluate or promote.
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.definition.template','Cheers: {{input}}') WHERE id=?").run(result.proposal.id);
 await assert.rejects(verifyProposalBinding('owner',result.proposal.id),/evaluation hash/);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.definition.template','Thanks for this: {{input}}') WHERE id=?").run(result.proposal.id);
 await verifyProposalBinding('owner',result.proposal.id);
 const promoted=await learning.promote('owner',result.proposal.id);
 assert.equal(promoted.version,2);assert.equal(promoted.definition.fixtures.length,4);
 await assert.rejects(verifyProposalBinding('owner',result.proposal.id),/base skill changed/);
});

test('corrected traces that the template cannot reproduce stay unpromotable; rejection suppresses the hash; archive is recoverable',async t=>{
 fixture(t);
 await saveSettings('owner',{skillImprovementEnabled:true});
 const skill=await installedSkill();
 await recordSkillTrace('owner',{skillId:skill.id,input:'the deck',output:'Thanks for this: the deck',outcome:'corrected',correction:'Cheers for the deck'});
 const first=await proposeImprovement('owner',skill.id,1000);
 assert.equal(first.status,'proposed');if(first.status!=='proposed')return;
 assert.equal(first.templateChangeNeeded,true);
 const learning=learningStore(environment.DB);
 const evaluated=await learning.evaluate('owner',first.proposal.id);
 assert.equal(evaluated.status,'failed');
 await assert.rejects(learning.promote('owner',first.proposal.id),/Replay evaluation must pass/);
 const dup=await proposeImprovement('owner',skill.id,1001);
 assert.equal(dup.status,'no_traces','a consumed trace is not re-proposed while its proposal is open');
 const rejected=await rejectProposal('owner',first.proposal.id,'Not the tone I want',2000);
 assert.equal(rejected.status,'rejected');assert.equal(rejected.rejectionReason,'Not the tone I want');
 const suppressed=await proposeImprovement('owner',skill.id,2001);
 assert.equal(suppressed.status,'suppressed');
 if(suppressed.status==='suppressed')assert.equal(suppressed.rejectedProposalId,first.proposal.id);
 await assert.rejects(rejectProposal('owner',first.proposal.id,'again'),/rejected/);
 const archived=await archiveProposal('owner',first.proposal.id,3000);
 assert.equal(archived.status,'archived');assert.equal(archived.archivedFrom,'rejected');
 assert.equal((await proposeImprovement('owner',skill.id,3001)).status,'suppressed','an archived rejection still suppresses its hash');
 const restored=await restoreProposal('owner',first.proposal.id,4000);
 assert.equal(restored.status,'rejected','a restored rejection is still a rejection');
 await recordSkillTrace('owner',{skillId:skill.id,input:'the brief',output:'Thanks for this: the brief',outcome:'success'});
 const second=await proposeImprovement('owner',skill.id,5000);
 assert.equal(second.status,'proposed');if(second.status!=='proposed')return;
 assert.notEqual(second.evaluationHash,first.evaluationHash);
 const parked=await archiveProposal('owner',second.proposal.id,5001);
 assert.equal(parked.archivedFrom,'proposed');
 const back=await restoreProposal('owner',second.proposal.id,5002);
 assert.equal(back.status,'proposed');assert.equal(back.evaluation,null);
 await assert.rejects(restoreProposal('owner',second.proposal.id),/proposed/);
});

test('the API records traces, proposes, verifies binding on evaluate/promote and manages rejection and archive',async t=>{
 fixture(t);
 await saveSettings('owner',{skillImprovementEnabled:true});
 const skill=await installedSkill();
 const post=(path:string,body:unknown={})=>ROUTE_POST(new Request(`https://oron.test/api/${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
 const traced=await post(`learning/skills/${skill.id}/traces`,{input:'the memo',output:'Thanks for this: the memo',outcome:'success'});
 assert.equal(traced.status,201);
 assert.equal((await post(`learning/skills/${skill.id}/traces`,{input:'x',outcome:'exploded'})).status>=400,true);
 const traces=await (await ROUTE_GET(new Request(`https://oron.test/api/learning/skills/${skill.id}/traces`))).json() as Data;
 assert.equal(traces.traces.length,1);
 const proposed=await (await post(`learning/skills/${skill.id}/improve`)).json() as Data;
 assert.equal(proposed.status,'proposed');
 const evaluated=await (await post(`learning/proposals/${proposed.proposal.id}/evaluate`)).json() as Data;
 assert.equal(evaluated.status,'evaluated');
 const rejected=await (await post(`learning/proposals/${proposed.proposal.id}/reject`,{reason:'no'})).json() as Data;
 assert.equal(rejected.status,'rejected');
 assert.equal((await post(`learning/proposals/${proposed.proposal.id}/promote`)).status>=400,true,'a rejected proposal cannot be promoted');
 const archived=await (await post(`learning/proposals/${proposed.proposal.id}/archive`)).json() as Data;
 assert.equal(archived.status,'archived');
 const restored=await (await post(`learning/proposals/${proposed.proposal.id}/restore`)).json() as Data;
 assert.equal(restored.status,'rejected');
});
