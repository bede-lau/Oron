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
type Context=Parameters<Parameters<typeof test>[1] extends infer F?F extends (t:infer T)=>unknown?(t:T)=>unknown:never:never>[0];
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<unknown>;all:()=>Promise<{results:unknown[]}>;run:()=>Promise<{meta:{changes:number}}>};
const NOW=Date.UTC(2026,9,24,9,0,0);
function fixture(t:Context){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>Promise.all(statements.map(statement=>statement.run()))};
 const parent={fence:7,status:'running'};
 const probe=async(runId:string)=>runId==='wfrun-parent'?{...parent}:null;
 const calls:{query:string;signal?:AbortSignal}[]=[];
 const adapter=async(query:string,signal?:AbortSignal)=>{calls.push({query,signal});return [{title:'Atlas launch coverage',url:'https://example.com/atlas',content:'Atlas '.repeat(400)},{title:'insecure',url:'http://example.com/plain',content:'dropped'},...Array.from({length:7},(_,i)=>({title:`More ${i}`,url:`https://example.com/${i}`,content:'x'}))];};
 const rows=()=>sqlite.prepare("SELECT id,kind,data FROM records WHERE kind='workflow-child'").all() as {id:string;kind:string;data:string}[];
 const base={parentRunId:'wfrun-parent',parentFence:7,stepId:'research-1',requestText:'Search the web for Atlas launch coverage and brief me',now:NOW};
 return {sqlite,parent,probe,adapter,calls,rows,base};
}

test('research.subtask is a registered read-only child operation with a public_query-only module contract',()=>{
 const module=contracts.WORKFLOW_MODULES['research.subtask'];
 assert.ok(module);assert.equal(module.sideEffect,'none');assert.equal(module.capability,'research.subtask');
 assert.deepEqual(Object.keys(module.inputs),['query']);assert.equal(module.inputs.query.type,'public_query');assert.deepEqual(module.inputs.query.sources,['slot']);
 assert.equal(module.selectedScopeAllowed,false,'a child never narrows into private selected sources');
 const operation=operations.operationForModule('research.subtask');
 assert.equal(operation?.id,'research.subtask');assert.equal(operation?.kind,'read');assert.equal(operation?.executor,'research.child');assert.equal(operation?.approval,'none');
});

test('validated public query only: words outside the request or private-app wording are refused before any adapter call',async t=>{
 const f=fixture(t);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'Atlas competitor pricing'}),(error:Error)=>/only use words from your request/.test(error.message)&&(error as {status:number}).status===400);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:'search my gmail for Atlas',requestText:'search my gmail for Atlas'}),/private app/);
 await assert.rejects(research.createResearchChild('owner',{...f.base,publicQuery:''}),/1–200 characters/);
 assert.equal(f.calls.length,0);assert.equal(f.rows().length,0,'no child row is written for a refused query');
});

test('create is idempotent per parent/fence/step and run returns structured https-only cited evidence within caps',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 const again=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 assert.equal(again.id,child.id);assert.match(child.id,/^wfchild-[0-9a-f]{64}$/);assert.equal(child.status,'queued');assert.equal(child.budget.deadlineAt,NOW+20_000);
 const done=await research.runResearchChild('owner',child.id,f.adapter,f.probe,NOW+10);
 assert.equal(done.status,'done');assert.equal(f.calls.length,1);assert.equal(f.calls[0].query,'Atlas launch coverage');
 assert.equal(done.evidence.length,6,'citation cap');assert.ok(done.evidence.every(item=>item.url.startsWith('https://')));
 assert.equal(done.evidence[0].title,'Atlas launch coverage');assert.ok(done.evidence[0].snippet.length<=600);
 assert.ok(done.evidence.every(item=>['title','url','snippet','fetchedAt'].every(key=>key in item)),'PublicEvidence shape only');
 const joined=await research.joinResearchChild('owner',child.id,f.probe);
 assert.equal(joined.status,'ok');assert.equal(joined.status==='ok'&&joined.evidence.length,6);
 const stored=JSON.parse(f.rows()[0].data) as Data;assert.equal(stored.operation,'research.subtask');assert.equal(stored.parentRunId,'wfrun-parent');
 const rerun=await research.runResearchChild('owner',child.id,f.adapter,f.probe,NOW+20);
 assert.equal(rerun.status,'done');assert.equal(f.calls.length,1,'a done child never re-runs');
});

test('parent fence: a re-leased or terminal parent cancels the child and makes its evidence unjoinable',async t=>{
 const f=fixture(t);
 const child=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage'});
 f.parent.fence=8;
 const cancelled=await research.runResearchChild('owner',child.id,f.adapter,f.probe,NOW+10);
 assert.equal(cancelled.status,'cancelled');assert.equal(f.calls.length,0,'no adapter call once the parent lease moved');
 f.parent.fence=7;
 const second=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 const done=await research.runResearchChild('owner',second.id,f.adapter,f.probe,NOW+10);
 assert.equal(done.status,'done');
 f.parent.status='cancelled';
 const joined=await research.joinResearchChild('owner',second.id,f.probe);
 assert.equal(joined.status,'unavailable');
 const third=await research.createResearchChild('owner',{...f.base,stepId:'research-3',publicQuery:'Atlas launch coverage'});
 assert.equal((await research.runResearchChild('owner',third.id,f.adapter,f.probe,NOW+10)).status,'cancelled');
 assert.equal(f.calls.length,1);
});

test('budget/deadline and adapter failure: expired or failed children carry a detail and never partial evidence',async t=>{
 const f=fixture(t);
 const late=await research.createResearchChild('owner',{...f.base,publicQuery:'Atlas launch coverage',budgetMs:5_000});
 const expired=await research.runResearchChild('owner',late.id,f.adapter,f.probe,NOW+6_000);
 assert.equal(expired.status,'expired');assert.equal(f.calls.length,0);
 const failing=await research.createResearchChild('owner',{...f.base,stepId:'research-2',publicQuery:'Atlas launch coverage'});
 const failed=await research.runResearchChild('owner',failing.id,async()=>{throw Object.assign(new Error('503'),{status:503});},f.probe,NOW+10);
 assert.equal(failed.status,'failed');assert.deepEqual(failed.evidence,[]);assert.equal(failed.detail,'Public research was unavailable.');
 const slow=await research.createResearchChild('owner',{...f.base,stepId:'research-3',publicQuery:'Atlas launch coverage',budgetMs:1_000,now:Date.now()});
 const aborted=await research.runResearchChild('owner',slow.id,(_q,signal)=>new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(new Error('aborted')))),f.probe,Date.now());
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
 assert.equal((await research.runResearchChild('owner',a.id,f.adapter,f.probe,NOW+10)).status,'cancelled');
 assert.equal((await research.runResearchChild('owner',b.id,f.adapter,f.probe,NOW+10)).status,'cancelled');
 assert.equal(f.calls.length,0);
 assert.equal((await research.getResearchChild('owner','wfchild-missing')),null);
 await assert.rejects(research.runResearchChild('owner','wfchild-missing',f.adapter,f.probe),/Unknown research child/);
});
