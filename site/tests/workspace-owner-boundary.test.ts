import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

const env: Record<string,unknown> = { SITE_OWNER_PRIVATE:'true' };
const identity = { userId:'pilot-a',displayName:'Pilot A',email:'a@example.org',fullName:null };
Object.assign(globalThis,{__workspaceBoundaryFixture:{env,identity}});
registerHooks({
  resolve(specifier,context,next) {
    if (specifier==='cloudflare:workers') return {url:'data:text/javascript,export const env=globalThis.__workspaceBoundaryFixture.env;',shortCircuit:true};
    if (specifier==='@/app/chatgpt-auth') return {url:'data:text/javascript,export const getChatGPTUser=async()=>globalThis.__workspaceBoundaryFixture.identity;',shortCircuit:true};
    if (specifier.startsWith('./')&&!/\.[a-z]+$/i.test(specifier)) return next(specifier+'.ts',context);
    return next(specifier,context);
  },
});
const {ownerForUser,ownerUser,ownerWorkspaceAccess}=await import('../lib/oron/auth.ts');
const {get,keyGet,put}=await import('../lib/oron/store.ts');
const other={...identity,userId:'pilot-b',displayName:'Pilot B',email:'b@example.org'};

function isolatedWorkspace() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
  const prepare=(sql:string,values:SQLInputValue[]=[]):unknown=>({
    bind:(...args:SQLInputValue[])=>prepare(sql,args),
    first:async()=>sqlite.prepare(sql).get(...values)??null,
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}}),
  });
  return {sqlite, DB:{prepare}};
}

test('an invalid cross-origin mutation does not link an unlinked private workspace',async t=>{
  const {sqlite,DB}=isolatedWorkspace();t.after(()=>sqlite.close());env.DB=DB;
  const request=new Request('https://oron.example/api/chat',{method:'POST',headers:{Origin:'https://outside.example','Content-Type':'application/json'},body:'{}'});
  await assert.rejects(ownerUser(request),{status:403});
  assert.equal(await keyGet('owner'),null);
  const valid=new Request('https://oron.example/api/chat',{method:'POST',headers:{Origin:'https://oron.example','Content-Type':'application/json'},body:'{}'});
  assert.equal((await ownerUser(valid)).userId,identity.userId);
  assert.equal(await keyGet('owner'),identity.userId);
});

test('two private workspaces pin their own identity and refuse the other identity',async t=>{
  const a=isolatedWorkspace(),b=isolatedWorkspace();t.after(()=>{a.sqlite.close();b.sqlite.close();});
  env.DB=a.DB;
  assert.equal(await ownerForUser(identity),identity.userId);
  await put(identity.userId,'memory',{text:'workspace A only'},'local-test-record');
  await assert.rejects(ownerForUser(other),{status:403});
  env.DB=b.DB;
  assert.equal(await ownerForUser(other),other.userId);
  assert.equal(await get(other.userId,'memory','local-test-record'),null);
  await put(other.userId,'memory',{text:'workspace B only'},'local-test-record');
  await assert.rejects(ownerForUser(identity),{status:403});
  assert.equal((await get(other.userId,'memory','local-test-record'))?.text,'workspace B only');
  env.DB=a.DB;
  assert.equal((await get(identity.userId,'memory','local-test-record'))?.text,'workspace A only');
});

test('a guarded write collision cannot report a successful save to the other owner or kind',async t=>{
  const {sqlite,DB}=isolatedWorkspace();t.after(()=>sqlite.close());env.DB=DB;
  await put(identity.userId,'memory',{text:'original'},'stable-id');
  await assert.rejects(put(other.userId,'memory',{text:'wrong owner'},'stable-id'),{code:'record_not_saved'});
  await assert.rejects(put(identity.userId,'source',{text:'wrong kind'},'stable-id'),{code:'record_not_saved'});
  assert.equal(await get(other.userId,'memory','stable-id'),null);
  assert.equal((await get(identity.userId,'memory','stable-id'))?.text,'original');
  await put(identity.userId,'memory',{text:'correct owner and kind'},'stable-id');
  assert.equal((await get(identity.userId,'memory','stable-id'))?.text,'correct owner and kind');
});


test('workspace owner authorization reads only the pinned owner privacy revision',async t=>{
  const {sqlite,DB}=isolatedWorkspace();t.after(()=>sqlite.close());env.DB=DB;
  assert.deepEqual({...await ownerWorkspaceAccess(identity)},{owner:identity.userId,privacyRevision:0});
  await put(identity.userId,'privacy-revision',{revision:4},'privacy-revision:'+identity.userId);
  await put(other.userId,'privacy-revision',{revision:20},'privacy-revision:'+other.userId);
  assert.deepEqual({...await ownerWorkspaceAccess(identity)},{owner:identity.userId,privacyRevision:4});
  await assert.rejects(ownerWorkspaceAccess(other),{status:403});
});
