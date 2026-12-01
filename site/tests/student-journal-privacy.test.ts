import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {studentWorkspaceScope} from '../lib/oron/student-workspace.ts';
import {studentFixture} from './student-workspace-fixture.ts';

const student='student-a',peer='student-b',base='/api/student-workspace/journal';
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 t.mock.method(Date,'now',()=>Date.parse('2026-12-01T12:00:00Z'));
 const post=(actor:string,body:object)=>f.request(actor,base+'/preferences','POST',body);
 const view=async(actor:string)=>{const response=await f.request(actor,base);assert.equal(response.status,200);return await response.json() as {preferences:{enabled:boolean;overview:boolean};preferencesRevision:string|null;entries:unknown[];overview:unknown|null};};
 const consentKey=()=>{const row=f.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'wellbeing-journal-consent:%'").get() as {key:string}|undefined;assert.ok(row);return row.key;};
 return {...f,post,view,consentKey};
}

test('revision-aware preference writes fence stale elevation while legacy clients remain restrictive and compatible',async t=>{
 const f=setup(t);
 // Older callers remain compatible until a revision-aware write has opted this row into the new contract.
 assert.deepEqual(await (await f.post(student,{enabled:true,overview:true})).json(),{enabled:true,overview:true});
 await f.post(student,{enabled:false,overview:false});
 await f.post(student,{enabled:true,overview:true});
 const before=await f.view(student),revision=before.preferencesRevision;
 assert.match(revision??'',/^[a-f0-9-]{36}$/i);
 assert.deepEqual(before.preferences,{enabled:true,overview:true});

 // A versioned no-op marks this pre-existing UUID row as modern without rotating its witness.
 assert.equal((await f.post(student,{enabled:true,overview:true,preferencesRevision:revision})).status,200);
 const marked=await f.view(student);
 assert.equal(marked.preferencesRevision,revision);
 const consentKey=f.consentKey();
 const stored=JSON.parse(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(consentKey)!.value as string);
 assert.equal(stored.revisionAware,true);

 // A competing write after read but before SQL commit must fail the exact raw-value CAS.
 f.onNext('INSERT INTO keys',()=>f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(JSON.stringify({enabled:true,overview:false,revision:crypto.randomUUID(),revisionAware:true}),Date.now(),consentKey));
 assert.equal((await f.post(student,{enabled:true,overview:false,preferencesRevision:revision})).status,409);
 const paused=await f.view(student);
 assert.notEqual(paused.preferencesRevision,revision);
 assert.deepEqual(paused.preferences,{enabled:true,overview:false});
 // The old token cannot turn overview back on, and an old client cannot use the
 // stale full-form write to re-enable it either.
 assert.equal((await f.post(student,{enabled:true,overview:true,preferencesRevision:revision})).status,409);
 assert.equal((await f.post(student,{enabled:true,overview:true})).status,409);

 // A stale request may still apply a strictly more restrictive pause.
 assert.equal((await f.post(student,{enabled:false,overview:false,preferencesRevision:revision})).status,200);
 assert.deepEqual((await f.view(student)).preferences,{enabled:false,overview:false});
 // Once revision-aware, legacy re-enablement is refused; exact no-op remains safe.
 assert.equal((await f.post(student,{enabled:true,overview:true})).status,409);
 assert.equal((await f.post(student,{enabled:false,overview:true})).status,200);
 assert.deepEqual((await f.view(peer)).preferences,{enabled:false,overview:false});
});

test('old consent rows without UUIDs get deterministic read revisions and accept a fenced modern update',async t=>{
 const f=setup(t),scope=await studentWorkspaceScope('private-owner',student),consentKey='wellbeing-journal-consent:'+scope;
 f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?)').run(consentKey,JSON.stringify({enabled:true,overview:true}),Date.now());
 const before=await f.view(student);
 assert.match(before.preferencesRevision??'',/^legacy:[a-f0-9]{64}$/);
 assert.equal((await f.post(student,{enabled:true,overview:false,preferencesRevision:before.preferencesRevision})).status,200);
 const after=await f.view(student);
 assert.notEqual(after.preferencesRevision,before.preferencesRevision);
 assert.deepEqual(after.preferences,{enabled:true,overview:false});
 const stored=JSON.parse(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(consentKey)!.value as string);
 assert.equal(stored.revisionAware,true);
});

test('a consent epoch change during the journal read cannot return a weekly report after off then on',async t=>{
 const f=setup(t);
 await f.post(student,{enabled:true,overview:true});
 const now='2026-12-01';
 const saved=await f.request(student,base,'POST',{date:now,mood:4,note:'Private test reflection',requestId:crypto.randomUUID()});
 assert.equal(saved.status,201);
 const before=await f.view(student);assert.ok(before.overview);assert.equal((before.overview as {ratingCount:number}).ratingCount,1);
 const consentKey=f.consentKey();
 const prior=f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(consentKey)!.value as string;
 f.onNext('SELECT id,data FROM records WHERE owner=? AND kind=?',()=>{
  f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(JSON.stringify({enabled:false,overview:false,revision:crypto.randomUUID()}),Date.now(),consentKey);
  f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(JSON.stringify({enabled:true,overview:true,revision:crypto.randomUUID()}),Date.now(),consentKey);
 });
 const during=await f.view(student);
 assert.notEqual(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(consentKey)!.value,prior);
 assert.equal(during.overview,null);
 assert.equal(during.entries.length,1);
 assert.equal((await f.view(peer)).entries.length,0);
});
