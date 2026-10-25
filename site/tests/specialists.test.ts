import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('e'.repeat(32)),SITE_ORIGIN:'https://oron.example'};
(globalThis as unknown as Data).__oronSpecialistEnv=environment;
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__oronSpecialistEnv',shortCircuit:true};
 if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts')?'':'.ts'}`,import.meta.url).href,shortCircuit:true};
 if(specifier.startsWith('.')&&!/\.[A-Za-z0-9]+$/.test(specifier))return nextResolve(`${specifier}.ts`,context);
 return nextResolve(specifier,context);
}});
const specialists=await import('../lib/oron/specialists');
const research=await import('../lib/oron/research-subtask');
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
 const calls:string[]=[];
 const adapter=async(query:string)=>{calls.push(query);if(query.includes('hours'))throw new Error('provider down');return [{title:`Result for ${query}`,url:`https://example.com/${encodeURIComponent(query)}`,content:`${query} `.repeat(60)},{title:'shared',url:'https://example.com/shared',content:'Shared page '.repeat(40)}];};
 const base={parentRunId:'wfrun-parent',parentFence:7,stepId:'scout-1',requestText:'Find the Corn Exchange Leeds venue address and opening hours and parking',parentPrivacyRevision:0,now:NOW};
 return {sqlite,parent,probe,adapter,calls,base};
}

test('profiles are read-only registry admissions with bounded fan-out, depth and budgets',()=>{
 const profiles=specialists.specialistProfilesData();
 assert.ok(profiles.length>=3);
 for(const profile of profiles){assert.equal(profile.writes,false);assert.equal(profile.privacySlice,'public_only');const op=operations.operationFor(profile.operation as string);assert.equal(op.kind,'read');assert.equal(op.approval,'none');assert.equal(op.executor,'research.child');}
 assert.throws(()=>specialists.validateProfile({...specialists.SPECIALIST_PROFILES['fact-checker'],operation:'gmail.send' as never}),/research\.child|read|registry|operation/i);
 assert.throws(()=>specialists.validateProfile({...specialists.SPECIALIST_PROFILES['fact-checker'],maxChildren:50}),/1–8 children/);
 assert.throws(()=>specialists.validateProfile({...specialists.SPECIALIST_PROFILES['fact-checker'],privacySlice:'private' as never}),/public data only/);
});

test('a fan-out creates fenced public-only children, joins partial results with labelled failures and emits one event',async t=>{
 const f=fixture(t);
 const fanout=await specialists.createSpecialistFanout('owner',{...f.base,profileId:'venue-scout',queries:['Corn Exchange Leeds address','Corn Exchange Leeds opening hours','Corn Exchange Leeds parking']});
 assert.equal(fanout.childIds.length,3);assert.equal(fanout.depth,0);assert.equal(fanout.status,'queued');
 assert.ok(fanout.budget.perChildMs<=specialists.SPECIALIST_PROFILES['venue-scout'].budgetMs);
 const same=await specialists.createSpecialistFanout('owner',{...f.base,profileId:'venue-scout',queries:['Corn Exchange Leeds address','Corn Exchange Leeds opening hours','Corn Exchange Leeds parking']});
 assert.equal(same.id,fanout.id,'idempotent per parent step');
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,profileId:'venue-scout',queries:['Corn Exchange Leeds address']}),/already bound/);
 const joined=await specialists.runSpecialistFanout('owner',fanout.id,f.adapter,f.probe,{now:NOW+5});
 assert.equal(joined.status,'partial');assert.equal(joined.partialFailure,true);
 assert.equal(f.calls.length,3,'each child called the adapter exactly once');
 assert.deepEqual(joined.children.map(c=>c.status),['done','failed','done']);
 assert.match(joined.children[1].reason||'',/unavailable|failed/i);
 assert.equal(joined.evidence.length,3,'duplicate URLs across children are merged');
 assert.ok(joined.evidence.every(item=>item.url.startsWith('https://')));
 assert.ok(joined.limitations.some(l=>/partial/.test(l))&&joined.limitations.some(l=>/cannot act, write or submit/.test(l)));
 const rejoined=await specialists.joinSpecialistFanout('owner',fanout.id,f.probe);
 assert.equal(rejoined.status,'partial');
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='event' AND json_extract(data,'$.type')='specialist.completed'").get()!.n,1);
 const stored=f.sqlite.prepare("SELECT data FROM records WHERE kind='specialist-fanout'").get() as {data:string};
 assert.equal(JSON.parse(stored.data).status,'partial');
});

test('fan-out, depth and privacy limits are enforced before any child exists',async t=>{
 const f=fixture(t);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,profileId:'fact-checker',queries:['Corn Exchange Leeds address','Corn Exchange Leeds parking','Corn Exchange Leeds hours']}),/at most 2 parallel queries/);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,profileId:'nope',queries:['x']}),/Unknown specialist profile/);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,profileId:'venue-scout',queries:[]}),/at least one public query/);
 // A query with words outside the owner request (private wording) is refused by the research child contract.
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,profileId:'venue-scout',queries:['Corn Exchange Leeds address','my gmail invoice secrets']}),research.ResearchChildError);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='specialist-fanout'").get()!.n,0);
 const parentFanout=await specialists.createSpecialistFanout('owner',{...f.base,profileId:'public-researcher',queries:['Corn Exchange Leeds address']});
 const nested=await specialists.createSpecialistFanout('owner',{...f.base,stepId:'scout-2',profileId:'public-researcher',queries:['Corn Exchange Leeds parking'],parentFanoutId:parentFanout.id});
 assert.equal(nested.depth,1);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,stepId:'scout-3',profileId:'public-researcher',queries:['Corn Exchange Leeds parking'],parentFanoutId:nested.id}),/depth 1/);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,stepId:'scout-4',profileId:'fact-checker',queries:['Corn Exchange Leeds parking'],parentFanoutId:parentFanout.id}),/depth 0/);
 await assert.rejects(specialists.createSpecialistFanout('owner',{...f.base,parentRunId:'wfrun-other',stepId:'scout-5',profileId:'public-researcher',queries:['Corn Exchange Leeds parking'],parentFanoutId:parentFanout.id}),/inside its parent run/);
});

test('cancellation and parent revocation stop children; a cancelled fan-out never yields evidence',async t=>{
 const f=fixture(t);
 const fanout=await specialists.createSpecialistFanout('owner',{...f.base,profileId:'public-researcher',queries:['Corn Exchange Leeds address','Corn Exchange Leeds parking']});
 const cancelled=await specialists.cancelSpecialistFanout('owner',fanout.id,'Owner stopped the task.');
 assert.equal(cancelled!.status,'cancelled');
 const joined=await specialists.runSpecialistFanout('owner',fanout.id,f.adapter,f.probe,{now:NOW+5});
 assert.equal(joined.status,'cancelled');assert.equal(joined.evidence.length,0);assert.equal(f.calls.length,0,'no provider call after cancel');
 const second=await specialists.createSpecialistFanout('owner',{...f.base,stepId:'scout-9',profileId:'fact-checker',queries:['Corn Exchange Leeds address']});
 f.parent.status='cancelled';
 const revoked=await specialists.runSpecialistFanout('owner',second.id,f.adapter,f.probe,{now:NOW+5});
 assert.equal(revoked.status,'cancelled');assert.equal(f.calls.length,0);
 f.parent.status='running';
 const done=await specialists.createSpecialistFanout('owner',{...f.base,stepId:'scout-10',profileId:'fact-checker',queries:['Corn Exchange Leeds address']});
 const ok=await specialists.runSpecialistFanout('owner',done.id,f.adapter,f.probe,{now:NOW+5});
 assert.equal(ok.status,'complete');
 f.parent.fence=8;
 const stale=await specialists.joinSpecialistFanout('owner',done.id,f.probe);
 assert.equal(stale.status,'failed','a superseded parent fence makes stored evidence unavailable');
 assert.equal(stale.evidence.length,0);
});
