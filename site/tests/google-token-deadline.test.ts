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

test('an aborted refresh-error body retains a confirmed Google 401 for guarded revocation',async t=>{
 fixture(t);const access=await seal('expired-access','owner'),refresh=await seal('refresh-token','owner');await saveSettings('owner',{googleAccessToken:access,googleRefreshToken:refresh,googleExpires:0,googleConnectionId:'same-connection'});
 const controller=new AbortController(),previousFetch=globalThis.fetch;let requestSignal:AbortSignal|undefined;globalThis.fetch=(async(input,init)=>{assert.equal(String(input),'https://oauth2.googleapis.com/token');requestSignal=init?.signal??undefined;const response=new Response('{"error":"invalid_grant"}',{status:401});Object.defineProperty(response,'json',{value:async()=>{if(requestSignal?.aborted)throw new DOMException('aborted','AbortError');return await new Promise<never>((_resolve,reject)=>requestSignal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}});queueMicrotask(()=>controller.abort());return response;}) as typeof fetch;t.after(()=>{globalThis.fetch=previousFetch;});
 await assert.rejects(googleToken('owner',controller.signal),(error:unknown)=>error instanceof Error&&(error as {status?:number}).status===401&&error.message==='Google access expired or was revoked. Reconnect in Settings.');assert.ok(requestSignal?.aborted,'the shared scheduler deadline reaches the token response body');const saved=JSON.parse((await keyGet('settings:owner'))!);assert.equal(await unseal(saved.googleAccessToken,'owner'),'expired-access');assert.equal(await unseal(saved.googleRefreshToken,'owner'),'refresh-token');
});
