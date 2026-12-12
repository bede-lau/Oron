import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Record<string,unknown>={TOKEN_ENCRYPTION_KEY:btoa('g'.repeat(32)),GOOGLE_CLIENT_ID:'fixture-client',GOOGLE_CLIENT_SECRET:'fixture-secret'};(globalThis as Record<string,unknown>).__googleTokenDeadlineEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'google-token-deadline:env',shortCircuit:true};if(specifier.startsWith('./')&&!/\.[A-Za-z0-9]+$/.test(specifier))return next(`${specifier}.ts`,context);return next(specifier,context);},load(url,context,next){if(url==='google-token-deadline:env')return {format:'module',source:'export const env=globalThis.__googleTokenDeadlineEnv;',shortCircuit:true};return next(url,context);}});

type Value=string|number|null;
class Statement{
 private readonly sqlite:DatabaseSync;private readonly sql:string;private readonly values:Value[];
 constructor(sqlite:DatabaseSync,sql:string,values:Value[]=[]){this.sqlite=sqlite;this.sql=sql;this.values=values;}
 bind(...values:Value[]){return new Statement(this.sqlite,this.sql,values);}
 async first<T>(){return (this.sqlite.prepare(this.sql).get(...this.values) as T|undefined)??null;}
 async run(){return {meta:{changes:Number(this.sqlite.prepare(this.sql).run(...this.values).changes)}};}
 async all<T>(){return {results:this.sqlite.prepare(this.sql).all(...this.values) as T[]};}
}
function fixture(t:{after:(fn:()=>void|Promise<void>)=>void}){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');environment.DB={prepare:(sql:string)=>new Statement(sqlite,sql),batch:async(statements:Statement[])=>Promise.all(statements.map(statement=>statement.run()))};t.after(()=>{delete environment.DB;sqlite.close();});return sqlite;
}

const {saveSettings,seal,unseal,keyGet}=await import('../lib/oron/store.ts');
const {googleToken}=await import('../lib/oron/google.ts');

for(const [status,expected,abort] of [[401,401,true],[403,502,true],[401,401,false]] as const)test('an unreadable Google refresh-error body with HTTP '+status+' returns '+expected+(abort?' after the scheduler deadline':' before the scheduler deadline'),async t=>{
 fixture(t);const access=await seal('expired-access','owner'),refresh=await seal('refresh-token','owner');await saveSettings('owner',{googleAccessToken:access,googleRefreshToken:refresh,googleExpires:0,googleConnectionId:'same-connection'});
 const controller=new AbortController(),previousFetch=globalThis.fetch;let requestSignal:AbortSignal|undefined;globalThis.fetch=(async(input,init)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');requestSignal=init?.signal??undefined;const response=new Response('{"error":"invalid_grant"}',{status});Object.defineProperty(response,'json',{value:async()=>{if(!abort)throw new SyntaxError('incomplete response');if(requestSignal?.aborted)throw new DOMException('aborted','AbortError');return await new Promise<never>((_resolve,reject)=>requestSignal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}});if(abort)queueMicrotask(()=>controller.abort());return response;}) as typeof fetch;t.after(()=>{globalThis.fetch=previousFetch;});
 await assert.rejects(googleToken('owner',controller.signal),(error:unknown)=>error instanceof Error&&(error as {status?:number}).status===expected);assert.equal(requestSignal?.aborted,abort,'the shared scheduler signal reaches the token response body');const saved=JSON.parse((await keyGet('settings:owner'))!);assert.equal(await unseal(saved.googleAccessToken,'owner'),'expired-access');assert.equal(await unseal(saved.googleRefreshToken,'owner'),'refresh-token');
});

// Historical fix fe9aa3f6
// Historical case helper shared by both adjacent but independently replayed OAuth fixes.
function brokenTokenReply(status:number,kind:'syntax'|'stream'){
 const response=new Response('{"error":"invalid_grant"}',{status});
 Object.defineProperty(response,'json',{value:async()=>{throw kind==='syntax'?new SyntaxError('Truncated fixture JSON'):new TypeError('Fixture body stream stopped');}});
 return response;
}

for(const mode of ['syntax','stream'] as const)test('Unreadable Google 403 remains retryable despite a scheduler deadline: '+mode,async t=>{
 const sqlite=fixture(t),owner='fixture-owner';
 await saveSettings(owner,{googleAccessToken:await seal('old access',owner),googleRefreshToken:await seal('old refresh',owner),googleExpires:0,googleConnectionId:'bound'});
 const start=sqlite.prepare('SELECT value FROM keys WHERE key=?').get('settings:'+owner);
 const controller=new AbortController();const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});
 let calls=0;
 globalThis.fetch=async(input,init)=>{
  calls++;assert.equal(String(input),'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'manual');
  controller.abort();
  return brokenTokenReply(403,mode);
 };
 await assert.rejects(googleToken(owner,controller.signal),(e:unknown)=>e instanceof Error&&(e as {status?:number}).status===502);
 assert.equal(calls,1);assert.deepEqual(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('settings:'+owner),start);
});

// Historical fix 314e52fd
for(const status of [401,500])for(const mode of ['syntax','stream'] as const)test('A Google 401 remains proven before the scheduler deadline: '+status+' / '+mode,async t=>{
 const sqlite=fixture(t),owner='fixture-owner';
 await saveSettings(owner,{googleAccessToken:await seal('old access',owner),googleRefreshToken:await seal('old refresh',owner),googleExpires:0,googleConnectionId:'bound'});
 const start=sqlite.prepare('SELECT value FROM keys WHERE key=?').get('settings:'+owner);
 const controller=new AbortController();const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});
 let calls=0;
 globalThis.fetch=async(input,init)=>{
  calls++;assert.equal(String(input),'https://oauth2.googleapis.com/token');assert.equal(init?.signal?.aborted,false);
  return brokenTokenReply(status,mode);
 };
 await assert.rejects(googleToken(owner,controller.signal),(e:unknown)=>e instanceof Error&&(e as {status?:number}).status===(status===401?401:502));
 assert.equal(controller.signal.aborted,false);assert.equal(calls,1);
 assert.deepEqual(sqlite.prepare('SELECT value FROM keys WHERE key=?').get('settings:'+owner),start);
});
