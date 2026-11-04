import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const env:Record<string,unknown>={};
(globalThis as Record<string,unknown>).__oronCodegraphEnv=env;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-codegraph:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-codegraph:env')return {format:'module',source:'export const env=globalThis.__oronCodegraphEnv;',shortCircuit:true};return next(url,context);}});
const {codegraphQuestion,requestCodegraph,codegraphService}=await import('../lib/oron/codegraph.ts');
const {queryCodegraph,runBridge}=await import('../scripts/codegraph-bridge.mjs');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<unknown>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 env.DB={prepare};return sqlite;
}
const request=(body:unknown)=>new Request('https://example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});

test('only explicit bounded CodeGraph requests trigger code access',()=>{
 assert.equal(codegraphQuestion('How does this repo work?'),null);
 assert.equal(codegraphQuestion('/codegraph explain the router'),'explain the router');
 assert.throws(()=>codegraphQuestion('/codegraph'),/followed by/);
 assert.throws(()=>codegraphQuestion('/codegraph '+ 'a'.repeat(501)),/500/);
});

test('jobs are owner-scoped and expired or completed leases cannot be replayed',async t=>{
 const sqlite=fixture(t),now=Date.now();
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('codegraph:pending:alice',JSON.stringify({id:'job',state:'queued',question:'router',expiresAt:now+5000}),now);
 assert.deepEqual(await codegraphService('bob',request({}),'claim'),{job:null});
 const claimed=await codegraphService('alice',request({}),'claim') as {job:{id:string;lease:string}};
 assert.equal(claimed.job.id,'job');
 await assert.rejects(codegraphService('bob',request({id:'job',lease:claimed.job.lease,ok:true,result:'code'}),'complete'),/expired/);
 await assert.rejects(codegraphService('alice',request({id:'job',lease:'wrong',ok:true,result:'code'}),'complete'),/expired/);
 await codegraphService('alice',request({id:'job',lease:claimed.job.lease,ok:true,result:'code'}),'complete');
 await assert.rejects(codegraphService('alice',request({id:'job',lease:claimed.job.lease,ok:true,result:'code'}),'complete'),/expired/);
 sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(JSON.stringify({id:'old',state:'queued',question:'old',expiresAt:now-1}),'codegraph:pending:alice');
 assert.deepEqual(await codegraphService('alice',request({}),'claim'),{job:null});
});

test('a pending request cannot be overwritten and an idle claim performs no write',async t=>{
 const sqlite=fixture(t),now=Date.now();
 assert.deepEqual(await codegraphService('alice',request({}),'claim'),{job:null});
 assert.equal((sqlite.prepare('SELECT count(*) AS n FROM keys').get() as {n:number}).n,0);
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('codegraph:pending:alice',JSON.stringify({id:'first',state:'queued',question:'first',expiresAt:now+5000}),now);
 await assert.rejects(requestCodegraph('alice','second'),/already pending/);
 assert.equal(JSON.parse(String((sqlite.prepare('SELECT value FROM keys').get() as {value:string}).value)).id,'first');
});

test('CodeGraph query is passed as one argument without a shell and bounded',async()=>{
 let args:unknown[]=[];
 const execute=async (...received:unknown[])=>{args=received;return {stdout:'x'.repeat(25_000)};};
 const result=await queryCodegraph('/allowed/repo','--help; touch /tmp/nope',execute as never);
 assert.equal(args[0],'codegraph');assert.deepEqual(args[1],['explore','--path','/allowed/repo','--max-files','3','--','--help; touch /tmp/nope']);
 assert.ok(result.length<=24_000);assert.match(result,/truncated/);
});

test('a local companion completes a queued request and the evidence is deleted after retrieval',async t=>{
 const sqlite=fixture(t),root=await mkdtemp(join(tmpdir(),'oron-codegraph-'));t.after(()=>{void rm(root,{recursive:true,force:true});});
 await mkdir(join(root,'.codegraph'));await writeFile(join(root,'.codegraph','codegraph.db'),'index');
 const controller=new AbortController();
 const fetcher=async (url:string,init:RequestInit)=>{
  const operation=new URL(url).pathname.split('/').at(-1)!;
  assert.equal((init.headers as Record<string,string>)['OAI-Sites-Authorization'],'Bearer test-token');
  const result=await codegraphService('alice',new Request(url,init),operation);
  if(operation==='complete')controller.abort();
  return Response.json(result);
 };
 const answer=requestCodegraph('alice','where is the router?');
 const bridge=runBridge({origin:'https://example.chatgpt.site',token:'test-token',project:root,fetcher:fetcher as never,execute:(async()=>({stdout:'router.ts:12 router implementation'})) as never,signal:controller.signal});
 assert.equal(await answer,'router.ts:12 router implementation');await bridge;
 assert.equal((sqlite.prepare('SELECT count(*) AS n FROM keys').get() as {n:number}).n,0);
});
