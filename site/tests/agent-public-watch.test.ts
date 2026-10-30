import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = { OPENAI_API_KEY:'fixture-key', MODEL_FIRST_ROUTER:'false' };
(globalThis as unknown as Data).__oronPublicWatchAgentEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url:'oron-public-watch-agent:env', shortCircuit:true };
    if (specifier === '@/app/chatgpt-auth') return { url:'oron-public-watch-agent:identity', shortCircuit:true };
    if (specifier.startsWith('@/')) return { url:new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit:true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-public-watch-agent:env') return { format:'module', source:'export const env=globalThis.__oronPublicWatchAgentEnv;', shortCircuit:true };
    if (url === 'oron-public-watch-agent:identity') return { format:'module', source:'export async function getChatGPTUser(){return null;}', shortCircuit:true };
    return next(url, context);
  },
});

const { ask } = await import('../lib/oron/agent.ts');
const { executeTurn } = await import('../lib/oron/turns.ts');

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results:T[] }>;
  run: () => Promise<{ meta:{ changes:number } }>;
};
function fixture(t:{after:(callback:()=>void)=>void}) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);');
  t.after(()=>sqlite.close());
  const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({
    bind:(...bound)=>prepare(sql,bound),
    first:async<T,>()=>(sqlite.prepare(sql).get(...values) as T|undefined)??null,
    all:async<T,>()=>({results:sqlite.prepare(sql).all(...values) as T[]}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}}),
  });
  environment.DB={prepare,batch:async(statements:Statement[])=>{
    sqlite.exec('BEGIN');
    try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}
    catch(error){sqlite.exec('ROLLBACK');throw error;}
  }};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(async(input)=>{throw new Error(`Unexpected fetch while confirming a deferred public search: ${String(input)}`);}) as typeof fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('current','owner','conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),Date.now(),Date.now());
  const run=(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
  return {sqlite,run};
}

test('safe Instagram and retailer URLs become explicit confirmed topic watches without fetching', {concurrency:false}, async t=>{
  const {sqlite,run}=fixture(t);
  const requests:{message:string;host:string;queryTerms?:string[]}[]=[
    {message:'Monitor https://www.instagram.com/explore/tags/studenthousing/ for London student rental posts daily',host:'instagram.com'},
    {message:'Watch https://www.nike.com/gb/w/new-shoes for Nike shoe price drops weekly',host:'nike.com'},
    {message:'Watch https://www.nike.com/gb/w/basketball-shoes for basketball shoes UK 9 under £80 weekly',host:'nike.com',queryTerms:['basketball shoes','UK 9','under £80']},
  ];
  for(const [index,request] of requests.entries()){
    const proposal=await run(`proposal-${index}`,request.message);
    assert.equal(proposal.kind,'completed');
    if(proposal.kind==='completed'){
      assert.match(proposal.result.reply.followUp||'',/confirm watch/i);
      assert.match(proposal.result.reply.summary,/public web sources|public search/i);
    }
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,index,'a URL proposal must not start its watch');
    const confirmation=await run(`confirm-${index}`,'confirm watch');
    assert.equal(confirmation.kind,'completed');
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,index+1);
    const watch=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='watch' ORDER BY created_at DESC LIMIT 1").get()?.data));
    assert.equal(watch.condition,'topic_watch');
    assert.equal(watch.baselinePending,true);
    assert.match(watch.query,new RegExp(request.host.replace('.','\\.')));
    if(request.queryTerms)for(const term of request.queryTerms)assert.ok(watch.query.toLocaleLowerCase('en-GB').includes(term.toLocaleLowerCase('en-GB')),`retailer query retains qualifier: ${term}`);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='source' AND json_extract(data,'$.provider')='web-search-watch'").get()?.n,index+1);
  }
});

test('a private IP or query-bearing URL is rejected without creating a proposal or watch', {concurrency:false}, async t=>{
  const {sqlite,run}=fixture(t);
  const rejected=await run('unsafe-url','Monitor https://127.0.0.1/search?filter=private for new results daily');
  assert.equal(rejected.kind,'completed');
  if(rejected.kind==='completed') assert.equal(rejected.result.reply.followUp,null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='source'").get()?.n,0);
});
