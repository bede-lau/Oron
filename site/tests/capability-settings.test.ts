import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store';

const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false',SITE_OWNER_PRIVATE:'true',TOKEN_ENCRYPTION_KEY:btoa('k'.repeat(32)),GENERATION_FALLBACK_API_KEY:'fallback-key',GENERATION_FALLBACK_BASE_URL:'https://fallback.fixture.test/v1',GENERATION_FALLBACK_MODEL:'fixture-model'};(globalThis as unknown as Data).__oronCapEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-cap:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-cap:identity',shortCircuit:true};if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='oron-cap:env')return {format:'module',source:'export const env=globalThis.__oronCapEnv;export const waitUntil=(promise)=>{void promise;};',shortCircuit:true};if(url==='oron-cap:identity')return {format:'module',source:'export const getChatGPTUser=async()=>({userId:"owner",fullName:"Owner"});',shortCircuit:true};return next(url,context);}});

const {GET:ROUTE_GET,POST:ROUTE_POST}=await import('../app/api/[...path]/route.ts');
const {settings}=await import('../lib/oron/store.ts');
const {ingestVoiceMessage}=await import('../lib/oron/voice-input.ts');

type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{const results=[];for(const stmt of statements)results.push(await stmt.run());return results;}};
 return {sqlite};
}
const post=(path:string,body:unknown)=>ROUTE_POST(new Request(`https://oron.test/api/${path}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
const get=(path:string)=>ROUTE_GET(new Request(`https://oron.test/api/${path}`));

test('settings accept the skill-improvement and failover opt-ins with validation, and the state payload reflects them',async t=>{
 fixture(t);
 assert.equal((await post('settings',{skillImprovementEnabled:'yes'})).status,400);
 assert.equal((await post('settings',{generationFailover:{enabled:'no'}})).status,400);
 assert.equal((await post('settings',{generationFailover:{enabled:true,fallbackDataRoutes:['secret']}})).status,400,'an empty route list is refused');
 assert.equal((await post('settings',{skillImprovementEnabled:true,generationFailover:{enabled:true,fallbackDataRoutes:['public','private','bogus']}})).status,200);
 const saved=await settings('owner');
 assert.equal(saved.skillImprovementEnabled,true);assert.deepEqual(saved.generationFailover,{enabled:true,fallbackDataRoutes:['public','private']});
 const state=await (await get('state')).json() as Data;
 assert.equal(state.settings.skillImprovementEnabled,true);assert.deepEqual(state.settings.generationFailover,{enabled:true,fallbackDataRoutes:['public','private']});
 assert.equal((await post('settings',{skillImprovementEnabled:false,generationFailover:{enabled:false}})).status,200);
 const off=await (await get('state')).json() as Data;
 assert.equal(off.settings.skillImprovementEnabled,false);assert.deepEqual(off.settings.generationFailover,{enabled:false,fallbackDataRoutes:['public']});
});

test('the failover view lists providers without any key material and the voice list shows transcripts without expired ones',async t=>{
 fixture(t);
 const view=await (await get('failover')).json() as Data;
 assert.deepEqual(view.settings,{enabled:false,fallbackDataRoutes:['public']});
 assert.deepEqual(view.providers.map((p:Data)=>[p.id,p.host,p.active]),[['openai','api.openai.com',true],['fallback','fallback.fixture.test',false]]);
 const raw=JSON.stringify(view);
 assert.ok(!raw.includes('fallback-key')&&!raw.includes('fixture-key'),'no keys in the failover view');
 const adapter=(text:string)=>({id:'fixture',transcribe:async()=>({text,confidence:0.9})});
 const download=async()=>new Uint8Array(8);
 const base={updateId:1,messageId:1,chatId:'1',fileId:'f',durationSec:3,mimeType:'audio/ogg',fileSize:100,caption:null};
 await ingestVoiceMessage('owner',{...base,fileUniqueId:'fresh'},{download,adapter:adapter('What is on today'),now:Date.now()});
 await ingestVoiceMessage('owner',{...base,fileUniqueId:'old',updateId:2},{download,adapter:adapter('old note'),now:1});
 const list=await (await get('voice-transcripts')).json() as Data;
 assert.deepEqual(list.transcripts.map((item:Data)=>[item.text,item.status]),[['What is on today','transcribed']]);
 const jobs=await (await get('jobs')).json() as Data;
 assert.deepEqual(jobs.summary.uncertain,[]);
});
