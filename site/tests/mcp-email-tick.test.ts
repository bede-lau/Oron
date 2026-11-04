import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const environment:Data={SITE_OWNER_PRIVATE:'true',SERVICE_TICKS_ENABLED:'true'};
(globalThis as unknown as Data).__oronMcpEmailEnv=environment;
(globalThis as unknown as Data).__oronMcpEmailIdentity={userId:'owner',displayName:'Owner',email:'owner@example.test',fullName:null};
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-mcp-email:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-mcp-email:identity',shortCircuit:true};
  if(specifier.startsWith('@/'))return {url:new URL(`../${specifier.slice(2)}.ts`,import.meta.url).href,shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-mcp-email:env')return {format:'module',source:'export const env=globalThis.__oronMcpEmailEnv;',shortCircuit:true};
  if(url==='oron-mcp-email:identity')return {format:'module',source:'export const getChatGPTUser=async()=>globalThis.__oronMcpEmailIdentity;',shortCircuit:true};
  return next(url,context);
 },
});

const {POST}=await import('../app/mcp/route.ts');
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','owner',1);
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare};let externalCalls=0;const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});globalThis.fetch=(async()=>{externalCalls++;throw new Error('external calls disabled');}) as typeof fetch;
 return {sqlite,externalCalls:()=>externalCalls};
}
async function call(name:string,args:unknown={},id='owner'){
 (globalThis as unknown as Data).__oronMcpEmailIdentity={userId:id,displayName:id,email:`${id}@example.test`,fullName:null};
 return POST(new Request('https://oron.example/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}));
}

test('important-email MCP tool is owner-isolated, argumentless, and runs only the narrow email tick',async t=>{
 const {externalCalls}=fixture(t);
 const listed=await POST(new Request('https://oron.example/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}));
 const listedBody=await listed.json() as {result:{tools:{name:string;description:string}[]}};const tool=listedBody.result.tools.find(item=>item.name==='oron_check_important_email');assert.ok(tool);assert.match(tool.description,/only new Gmail messages/);assert.match(tool.description,/private Telegram chat/);
 const wrongOwner=await call('oron_check_important_email',{},'other-user');assert.equal(wrongOwner.status,403);
 const invalidArgs=await call('oron_check_important_email',{query:'in:anywhere'});assert.equal(invalidArgs.status,400);
 const response=await call('oron_check_important_email');assert.equal(response.status,200);
 const body=await response.json() as {result:{structuredContent:{status:string}}};assert.equal(body.result.structuredContent.status,'not_connected');
 assert.equal(externalCalls(),0,'the MCP check makes no provider or Telegram calls when Gmail is disconnected');
});
