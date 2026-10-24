import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * I-WEB-02 / C-17 / C-21 research lane: `research.subtask` is a bounded,
 * read-only typed child fenced to its parent run. Evidence is on the actual
 * child ledger rows and the single adapter the child may call.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('e'.repeat(32)),SITE_ORIGIN:'https://oron.example'};
(globalThis as unknown as Data).__oronResearchEnv=environment;
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__oronResearchEnv',shortCircuit:true};
 if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts')?'':'.ts'}`,import.meta.url).href,shortCircuit:true};
 if(specifier.startsWith('.')&&!/\.[A-Za-z0-9]+$/.test(specifier))return nextResolve(`${specifier}.ts`,context);
 return nextResolve(specifier,context);
}});
const research=await import('../lib/oron/research-subtask');
const contracts=await import('../lib/oron/workflow-contracts');
const operations=await import('../lib/oron/integration-operations');
type Context={after:(fn:()=>void)=>void};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<unknown>;all:()=>Promise<{results:unknown[]}>;run:()=>Promise<{meta:{changes:number}}>};
const NOW=Date.now();
function fixture(t:Context){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>Promise.all(statements.map(statement=>statement.run()))};
 const parent={fence:7,status:'running',leaseUntil:Date.now()+120_000,privacyRevision:0};
 const probe=async(runId:string)=>runId==='wfrun-parent'?{...parent}:null;
 const calls:{query:string;signal?:AbortSignal}[]=[];
 const adapter=async(query:string,signal?:AbortSignal)=>{calls.push({query,signal});return [{title:'Atlas launch coverage',url:'https://example.com/atlas',content:'Atlas '.repeat(400)},{title:'insecure',url:'http://example.com/plain',content:'dropped'},...Array.from({length:7},(_,i)=>({title:`More ${i}`,url:`https://example.com/${i}`,content:'x'}))];};
 const rows=()=>sqlite.prepare("SELECT id,kind,data FROM records WHERE kind='workflow-child'").all() as {id:string;kind:string;data:string}[];
 const base={parentRunId:'wfrun-parent',parentFence:7,stepId:'research-1',requestText:'Search the web for Atlas launch coverage and brief me',now:NOW,parentPrivacyRevision:0};
 return {sqlite,parent,probe,adapter,calls,rows,base};
}

test('research.subtask is a registered read-only child operation with a public_query-only module contract',()=>{
 const researchModule=contracts.WORKFLOW_MODULES['research.subtask'];
 assert.ok(researchModule);assert.equal(researchModule.sideEffect,'none');assert.equal(researchModule.capability,'research.subtask');
 assert.deepEqual(Object.keys(researchModule.inputs),['query']);assert.equal(researchModule.inputs.query.type,'public_query');assert.deepEqual(researchModule.inputs.query.sources,['slot']);
 assert.equal(researchModule.selectedScopeAllowed,false,'a child never narrows into private selected sources');
 const operation=operations.operationForModule('research.subtask');
 assert.equal(operation?.id,'research.subtask');assert.equal(operation?.kind,'read');assert.equal(operation?.executor,'research.child');assert.equal(operation?.approval,'none');
});

test('validated public query only: words outside the request or private-app wording are refused before any adapter call',async t=>{
 const f=fixture(t);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'Atlas competitor pricing'}),(error:Error)=>/only use words from your request/.test(error.message)&&(error as unknown as {status:number}).status===400);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'search my gmail for Atlas',requestText:'search my gmail for Atlas'}),/private app/);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:''}),/1–200 characters/);
 assert.equal(f.calls.length,0);assert.equal(f.rows().length,0,'no child row is written for a refused query');
});

test('create is idempotent per parent/fence/step and run returns structured https-only cited evidence within caps',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 const again=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 assert.equal(again.id,child.id);assert.match(child.id,/^wfchild-[0-9a-f]{64}$/);assert.equal(child.status,'queued');assert.equal(child.budget.deadlineAt,NOW+20_000);
 const done=await research.runResearchChild('owner',child.id,f.adapter,f.probe,{now:NOW+10});
 assert.equal(done.status,'done');assert.equal(f.calls.length,1);assert.equal(f.calls[0].query,'Atlas launch coverage');
 assert.equal(done.evidence.length,6,'citation cap');assert.ok(done.evidence.every(item=>item.url.startsWith('https://')));
 assert.equal(done.evidence[0].title,'Atlas launch coverage');assert.ok(done.evidence[0].snippet.length<=600);
 assert.ok(done.evidence.every(item=>['title','url','snippet','fetchedAt','binding'].every(key=>key in item)),'PublicEvidence shape only');
 const joined=await research.joinResearchChild('owner',child.id,f.probe);
 assert.equal(joined.status,'ok');assert.equal(joined.status==='ok'&&joined.evidence.length,6);
 const stored=JSON.parse(f.rows()[0].data) as Data;assert.equal(stored.operation,'research.subtask');assert.equal(stored.parentRunId,'wfrun-parent');
 const rerun=await research.runResearchChild('owner',child.id,f.adapter,f.probe,{now:NOW+20});
 assert.equal(rerun.status,'done');assert.equal(f.calls.length,1,'a done child never re-runs');
});

test('parent fence: a re-leased or terminal parent cancels the child and makes its evidence unjoinable',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 f.parent.fence=8;
 const cancelled=await research.runResearchChild('owner',child.id,f.adapter,f.probe,{now:NOW+10});
 assert.equal(cancelled.status,'cancelled');assert.equal(f.calls.length,0,'no adapter call once the parent lease moved');
 f.parent.fence=7;
 const second=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 const done=await research.runResearchChild('owner',second.id,f.adapter,f.probe,{now:NOW+10});
 assert.equal(done.status,'done');
 f.parent.status='cancelled';
 const joined=await research.joinResearchChild('owner',second.id,f.probe);
 assert.equal(joined.status,'unavailable');
 const third=await research.createResearchChild('owner',{...f.base,stepId:'research-3',publicQuery:'Atlas launch coverage'});
 assert.equal((await research.runResearchChild('owner',third.id,f.adapter,f.probe,{now:NOW+10})).status,'cancelled');
 assert.equal(f.calls.length,1);
});

test('budget/deadline and adapter failure: expired or failed children carry a detail and never partial evidence',async t=>{
 const f=fixture(t);
 const late=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage',budgetMs:5_000});
 const expired=await research.runResearchChild('owner',late.id,f.adapter,f.probe,{now:NOW+6_000});
 assert.equal(expired.status,'expired');assert.equal(f.calls.length,0);
 const failing=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 const failed=await research.runResearchChild('owner',failing.id,async()=>{throw Object.assign(new Error('503'),{status:503});},f.probe,{now:NOW+10});
 assert.equal(failed.status,'failed');assert.deepEqual(failed.evidence,[]);assert.equal(failed.detail,'Public research was unavailable.');
 const slow=await research.createResearchChild('owner',{...f.base,stepId:'research-3',publicQuery:'Atlas launch coverage',budgetMs:1_000,now:Date.now()});
 const aborted=await research.runResearchChild('owner',slow.id,(_q,signal)=>new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(new Error('aborted')))),f.probe,{now:Date.now()});
 assert.equal(aborted.status,'expired','an abort at the deadline is an expiry, not a provider failure');
 assert.equal((await research.joinResearchChild('owner',slow.id,f.probe)).status,'unavailable');
});

test('cancel/resume: cancelChildrenOf stops queued children of one parent only; a cancelled child stays cancelled on resume',async t=>{
 const f=fixture(t);
 const a=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 const b=await research.createResearchChild('owner',{...f.base,parentRunId:'wfrun-parent',stepId:'research-2',publicQuery:'Atlas launch coverage'});
 const other=await research.createResearchChild('owner',{...f.base,parentRunId:'wfrun-other',stepId:'research-1',publicQuery:'Atlas launch coverage'});
 const cancelled=await research.cancelChildrenOf('owner','wfrun-parent');
 assert.equal(cancelled.length,2);assert.ok(cancelled.every(child=>child?.status==='cancelled'));
 assert.equal((await research.getResearchChild('owner',other.id))?.status,'queued','the other parent’s child is untouched');
 assert.equal((await research.runResearchChild('owner',a.id,f.adapter,f.probe,{now:NOW+10})).status,'cancelled');
 assert.equal((await research.runResearchChild('owner',b.id,f.adapter,f.probe,{now:NOW+10})).status,'cancelled');
 assert.equal(f.calls.length,0);
 assert.equal((await research.getResearchChild('owner','wfchild-missing')),null);
 await assert.rejects(research.runResearchChild('owner','wfchild-missing',f.adapter,f.probe),/Unknown research child/);
});

// ---- Packet 2 (3a close-out): atomic identity, concurrency, parent probe/lease/privacy, in-flight cancellation, provenance, replay ----
test('atomic identity: same (owner,parent,fence,step) with a changed query or budget is rejected; no second row or provider call',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'Atlas coverage'}),(error:Error)=>/different query or budget/.test(error.message)&&(error as unknown as {status:number}).status===409);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage',budgetMs:5_000}),/different query or budget/);
 assert.equal(f.rows().length,1);assert.equal(f.calls.length,0);
 const raced=await Promise.all([1,2,3].map(()=>research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'})));
 assert.ok(raced.every(item=>item.id===child.id));assert.equal(f.rows().length,1,'concurrent creates collapse to one row');
});
test('concurrency: parallel runs of one child cause exactly one provider call; the losers return the stored child; attempts are bounded',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const slow=async(query:string,signal?:AbortSignal)=>{await gate;return f.adapter(query,signal);};
 const first=research.runResearchChild('owner',child.id,slow,f.probe,{now:NOW+10});
 await new Promise(resolve=>setTimeout(resolve,20));
 const second=await research.runResearchChild('owner',child.id,slow,f.probe,{now:NOW+15});
 assert.equal(second.status,'running','a second worker never re-dispatches an in-flight child');
 release();
 const done=await first;
 assert.equal(done.status,'done');assert.equal(f.calls.length,1,'exactly one provider call');assert.equal(done.attempts,1);
 const stuck=await research.createResearchChild('owner',{...f.base,stepId:'research-9',publicQuery:'Atlas launch coverage'});
 await research.runResearchChild('owner',stuck.id,async()=>{throw new Error('boom');},f.probe,{now:NOW+10});
 const reloaded=await research.getResearchChild('owner',stuck.id);
 assert.equal(reloaded?.status,'failed');assert.equal(reloaded?.attempts,1,'a definite provider failure is terminal, never silently retried');
});
test('parent probe: an expired parent lease, a privacy-revision change or a different conversation cancels the child with zero provider calls',async t=>{
 const f=fixture(t);
 const a=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 f.parent.leaseUntil=NOW-1;
 assert.equal((await research.runResearchChild('owner',a.id,f.adapter,f.probe,{now:NOW+10})).status,'cancelled');
 f.parent.leaseUntil=NOW+120_000;f.parent.privacyRevision=3;
 const b=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 assert.equal((await research.runResearchChild('owner',b.id,f.adapter,f.probe,{now:NOW+10})).status,'cancelled');
 f.parent.privacyRevision=0;
 const c=await research.createResearchChild('owner',{...f.base,stepId:'research-3',publicQuery:'Atlas launch coverage'});
 assert.equal((await research.runResearchChild('owner',c.id,f.adapter,async()=>null,{now:NOW+10})).status,'cancelled','an unknown parent never runs');
 assert.equal(f.calls.length,0);
});
test('in-flight cancellation: cancelChildrenOf during the provider call wins; the late completion loses its write and the parent abort signal cancels an in-flight child',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 const racing=async(query:string,signal?:AbortSignal)=>{await research.cancelChildrenOf('owner','wfrun-parent');return f.adapter(query,signal);};
 const result=await research.runResearchChild('owner',child.id,racing,f.probe,{now:NOW+10});
 assert.equal(result.status,'cancelled');assert.deepEqual(result.evidence,[]);
 assert.equal((await research.getResearchChild('owner',child.id))?.status,'cancelled','late evidence never overwrote the cancellation');
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe)).status,'unavailable');
 assert.equal((await research.runResearchChild('owner',child.id,f.adapter,f.probe,{now:NOW+20})).status,'cancelled','no restart after cancellation');
 assert.equal(f.calls.length,1);
 const parentAbort=new AbortController();
 const second=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 let sawAbort=false;
 const hanging=(_q:string,signal?:AbortSignal)=>new Promise<never>((_,reject)=>{signal?.addEventListener('abort',()=>{sawAbort=true;reject(new Error('aborted'));});});
 const pending=research.runResearchChild('owner',second.id,hanging,f.probe,{now:Date.now(),signal:parentAbort.signal});
 await new Promise(resolve=>setTimeout(resolve,10));parentAbort.abort();
 const cancelled=await pending;
 assert.equal(sawAbort,true,'the parent signal reaches the in-flight adapter');assert.equal(cancelled.status,'cancelled');assert.match(String(cancelled.detail),/cancelled during research/);
});
test('typed join: parent/step mismatch, a superseded fence after completion (stale replay) and malformed stored evidence are unjoinable; duplicate/malformed citations are dropped',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 const messy=async()=>[{title:'A',url:'https://example.com/a',content:'first'},{title:'A again',url:'https://example.com/a#frag',content:'dup'},{title:'bad',url:'not a url',content:'x'},{title:'creds',url:'https://user:pw@example.com/b',content:'x'},{title:'empty',url:'https://example.com/empty',content:'   '},{title:'B',url:'https://example.com/b',content:'second',retrievedAt:NOW-5,binding:'model_claim_context' as const}];
 const done=await research.runResearchChild('owner',child.id,messy,f.probe,{now:NOW+10});
 assert.deepEqual(done.evidence.map(item=>[item.url,item.binding]),[['https://example.com/a','limited_summary'],['https://example.com/b','model_claim_context']]);
 assert.equal(done.evidence[1].fetchedAt,NOW-5,'citation-specific retrieval time is retained');
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe,{parentRunId:'wfrun-other',stepId:'research-1'})).status,'unavailable','parent mismatch');
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe,{parentRunId:'wfrun-parent',stepId:'research-2'})).status,'unavailable','step mismatch');
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe,{parentRunId:'wfrun-parent',stepId:'research-1',parentFence:7})).status,'ok');
 f.parent.fence=8;
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe,{parentRunId:'wfrun-parent',stepId:'research-1'})).status,'unavailable','a done child is not replayable into a re-leased parent');
 f.parent.fence=7;
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.evidence[0].url','http://example.com/a') WHERE id=?").run(child.id);
 assert.equal((await research.joinResearchChild('owner',child.id,f.probe)).status,'unavailable','tampered/malformed stored evidence fails validation');
 assert.equal((await research.joinResearchChild('other-owner',child.id,f.probe)).status,'unavailable');
});
test('P3-3 durable watcher: a cancellation written by another worker aborts the blocked adapter promptly; a stuck running child expires without re-dispatch',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage',budgetMs:30_000,now:Date.now()});
 let abortedAt=0;const cancelledAt=Date.now()+40;
 setTimeout(()=>{research.cancelChildrenOf('owner','wfrun-parent');},40);
 const blocked=(_q:string,signal?:AbortSignal)=>new Promise<never>((_,reject)=>{signal?.addEventListener('abort',()=>{abortedAt=Date.now();reject(new Error('aborted'));},{once:true});});
 const result=await research.runResearchChild('owner',child.id,blocked,f.probe,{now:Date.now(),watchMs:50});
 assert.equal(result.status,'cancelled');assert.ok(abortedAt>0&&abortedAt-cancelledAt<1_000,'abort within one watcher interval');
 const stuck=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage',budgetMs:1_000,now:NOW-5_000});
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','running','$.attempts',1) WHERE id=?").run(stuck.id);
 const expired=await research.runResearchChild('owner',stuck.id,f.adapter,f.probe,{now:NOW});
 assert.equal(expired.status,'expired');assert.equal(f.calls.length,0,'a crashed worker’s running child is never re-dispatched');
});
