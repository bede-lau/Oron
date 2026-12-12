import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { Data } from '../lib/oron/store.ts';

const owner={userId:'synthetic-owner',email:'owner@fixture.invalid',fullName:'Owner Fixture'};
const origin='https://oron-fixture.chatgpt.site';
const environment:Data={};
Object.assign(globalThis,{__oronOwnerConsentTest:{owner,environment}});
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__oronOwnerConsentTest.environment;export const waitUntil=()=>{};',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'data:text/javascript,export const getChatGPTUser=async()=>globalThis.__oronOwnerConsentTest.owner;',shortCircuit:true};
  return next(specifier,context);
 },
});
const {GET,POST}=await import('../app/api/[...path]/route.ts');
const {settings,saveSettings,seal,keyGet}=await import('../lib/oron/store.ts');
type FixtureStatement={
 sql:string;values:SQLInputValue[];
 bind(...values:SQLInputValue[]):FixtureStatement;
 first():Promise<unknown>;
 all():Promise<{results:unknown[]}>;
 run():Promise<{meta:{changes:number}}>;
};

function fixture(t:{after(fn:()=>void):void}){
 for(const key of Object.keys(environment))delete environment[key];
 Object.assign(environment,{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:btoa('s'.repeat(32)),
  GOOGLE_CLIENT_ID:'synthetic-client',GOOGLE_CLIENT_SECRET:'synthetic-provider-credential'});
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)');
 const execute=(sql:string,values:SQLInputValue[])=>({meta:{changes:Number(db.prepare(sql).run(...values).changes)}});
 let pendingSettingWrite:(()=>Promise<void>)|undefined;
 const prepare=(sql:string,values:SQLInputValue[]=[]):FixtureStatement=>({
  sql,values,
  bind:(...bound)=>prepare(sql,bound),
  first:async()=>db.prepare(sql).get(...values)??null,
  all:async()=>({results:db.prepare(sql).all(...values)}),
  run:async()=>{
   if(pendingSettingWrite&&/^\s*(?:INSERT INTO|UPDATE) keys\b/.test(sql)&&values.includes('settings:'+owner.userId)){
    const write=pendingSettingWrite;
    pendingSettingWrite=undefined;
    await write();
   }
   return execute(sql,values);
  },
 });
 environment.DB={prepare,batch:async(items:FixtureStatement[])=>{
  db.exec('BEGIN');
  try{
   const results=items.map(item=>execute(item.sql,item.values));
   db.exec('COMMIT');
   return results;
  }catch(error){db.exec('ROLLBACK');throw error;}
 }};
 const original=globalThis.fetch;
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const exchanges:string[]=[];
 globalThis.fetch=async(input,init)=>{
  assert.equal(String(input),'https://oauth2.googleapis.com/token','all provider responses are synthetic');
  const code=new URLSearchParams(String(init?.body)).get('code')!;
  assert.equal(init?.redirect,'manual');
  exchanges.push(code);
  if(code==='old-consent'){entered.resolve();await release.promise;}
  return Response.json({access_token:'access-'+code,refresh_token:'refresh-'+code,expires_in:3600});
 };
 t.after(()=>{release.resolve();globalThis.fetch=original;db.close();});
 return {entered,release,exchanges,beforeSettingWrite(fn:()=>Promise<void>){pendingSettingWrite=fn;}};
}

async function post(path:string,body:Data={}){
 return POST(new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)}));
}
async function start(){
 const response=await post('/api/google/start');
 assert.equal(response.status,200);
 const {url}=await response.json() as {url:string};
 return new URL(url).searchParams.get('state')!;
}
const callback=(state:string,code:string)=>GET(new Request(origin+'/api/google/callback?'+new URLSearchParams({state,code})));

test('an owner Google consent response cannot restore a connection after acknowledged disconnect',async t=>{
 const {entered,release}=fixture(t);
 await saveSettings(owner.userId,{googleAccessToken:await seal('seed-access',owner.userId),googleConnectionId:'seed-google'});
 const pending=callback(await start(),'old-consent');
 await entered.promise;
 try{
  const disconnect=await post('/api/integrations/disconnect',{provider:'google'});
  assert.equal(disconnect.status,200);
 }finally{release.resolve();}
 assert.equal((await pending).status,409);
 assert.equal((await settings(owner.userId)).googleAccessToken,undefined);
});

test('a newer Google consent request supersedes a callback which is already exchanging',async t=>{
 const {entered,release,exchanges}=fixture(t);
 const pending=callback(await start(),'old-consent');
 await entered.promise;
 let newer:string;
 try{newer=await start();}
 finally{release.resolve();}
 assert.equal((await pending).status,409);
 assert.equal((await settings(owner.userId)).googleConnectionId,undefined);
 assert.equal((await callback(newer,'new-consent')).status,302);
 assert.ok((await settings(owner.userId)).googleConnectionId);
 assert.deepEqual(exchanges,['old-consent','new-consent']);
 assert.equal(await keyGet('google-oauth:'+owner.userId),null);
});

test('an owner Google consent remains one use and preserves unrelated settings',async t=>{
 const {exchanges}=fixture(t);
 const state=await start();
 const preference=await post('/api/settings',{briefTime:'06:14'});
 assert.equal(preference.status,200);
 const first=await callback(state,'new-consent');
 assert.equal(first.status,302);
 assert.equal((await settings(owner.userId)).briefTime,'06:14');
 assert.equal((await callback(state,'replay')).status,400);
 assert.deepEqual(exchanges,['new-consent']);
});

test('an owner source disconnect preserves unrelated settings changed before its write',async t=>{
 const {beforeSettingWrite}=fixture(t);
 await saveSettings(owner.userId,{notionToken:await seal('synthetic-notion',owner.userId),notionConnectionId:'old-notion'});
 beforeSettingWrite(async()=>{
  const changed=await post('/api/settings',{skillImprovementEnabled:true});
  assert.equal(changed.status,200);
 });
 const result=await post('/api/integrations/disconnect',{provider:'notion'});
 assert.equal(result.status,200);
 const current=await settings(owner.userId);
 assert.equal(current.notionToken,undefined);
 assert.equal(current.skillImprovementEnabled,true);
});
