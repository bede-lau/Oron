import test from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import type {JournalView,JournalEntry} from '../lib/oron/wellbeing-journal.ts';
type JournalResponse=JournalView&JournalEntry;
type TestResponse=JournalResponse&{participants:{actor:string;active:boolean;generation:string|null}[]};

test('the main app sends only enrolled students to their private journals while owner settings, credentials and delivery remain pinned',async t=>{
 const f=studentFixture();t.after(f.close);
 const path='/api/student-workspace/journal',a='student-a',b='student-b',owner='private-owner';
 const prefs={enabled:true,overview:false};
 const call=async(actor:string|null,url:string,method='GET',body?:object,origin?:string)=>{
  const response=await f.request(actor,url,method,body,origin);
  return {status:response.status,json:await response.json() as JournalResponse};
 };
 assert.equal((await f.landing(a)).branch,'StudentShell');assert.equal((await f.landing(b)).branch,'StudentShell');
 const ownerPage=await f.landing(owner);assert.equal(ownerPage.branch,'OwnerShell');assert.equal(ownerPage.props.initialState.user.name,owner);assert.equal(ownerPage.props.initialState.user.privacyRevision,0);
 const otherPage=await f.landing('outsider');assert.equal(otherPage.props.initialState,undefined);assert.match(otherPage.props.initialError,/belongs to another/);
 await assert.rejects(f.landing(null),/redirect:/);
 assert.equal((await call(null,path)).status,401);assert.equal((await call('outsider',path)).status,404);assert.equal((await call(owner,path)).status,404);
 for(const privateApi of ['/api/journal','/api/state','/api/settings','/api/health','/api/sources','/api/bank-sandbox','/api/telegram/status']){
  assert.equal((await call(b,privateApi)).status,403,privateApi);
 }
 assert.equal((await call(b,'/api/student-workspace/settings')).status,404);
 assert.equal((await call(a,path+'/preferences','POST',prefs,'https://another.example')).status,403);
 const make=(note:string)=>({date:'2026-01-10',mood:4,note});
 await call(owner,'/api/journal/preferences','POST',prefs);
 await call(owner,'/api/journal','POST',make('Owner only entry'));
 assert.equal((await call(a,path)).json.preferences.enabled,false);
 assert.equal((await call(a,path,'POST',make('Before opt-in'))).status,409);
 for(const person of [a,b])assert.equal((await call(person,path+'/preferences','POST',prefs)).status,200);
 const first=(await call(a,path,'POST',make('A private reflection'))).json;
 const second=(await call(b,path,'POST',{...make('B private reflection'),owner:a,scope:a})).json;
 assert.deepEqual((await call(a,path)).json.entries.map((e:{id:string})=>e.id),[first.id]);
 assert.deepEqual((await call(b,path)).json.entries.map((e:{id:string})=>e.id),[second.id]);
 assert.deepEqual((await call(owner,'/api/journal')).json.entries.map((e:{note:string})=>e.note),['Owner only entry']);
 assert.equal((await call(a,path+'/'+second.id,'PATCH',{...make('Wrong owner'),revision:second.revision})).status,409);
 assert.equal((await call(b,path+'/'+first.id,'DELETE',{revision:first.revision})).status,200,'removing an absent entry is idempotent');
 assert.equal((await call(a,path)).json.entries[0].note,'A private reflection');
 const raw=f.sqlite.prepare("SELECT owner,data FROM records WHERE kind='wellbeing-journal'").all();
 assert.equal(new Set(raw.map(v=>v.owner)).size,3);assert.ok(raw.every(v=>!String(v.data).includes('private reflection')));
 await call(a,path+'/preferences','POST',{enabled:false,overview:false});
 assert.equal((await call(b,path)).json.preferences.enabled,true);
 f.allow([b]);assert.equal((await call(a,path)).status,404);
 assert.equal((await call(a,path,'POST',make('After withdrawal'))).status,404);
 assert.equal((await call(b,path)).json.entries[0].note,'B private reflection');
 assert.equal((await call(owner,'/api/journal')).json.entries[0].note,'Owner only entry');
 f.allow(['*']);assert.equal((await call(b,path)).status,404);
 f.allow([a]);f.sqlite.prepare("DELETE FROM keys WHERE key='owner'").run();
 assert.equal((await f.landing(a)).branch,'main');assert.equal((await call(a,path)).status,404);
 for(const direct of ['/api/journal','/api/settings','/api/student-workspace-access'])assert.equal((await call(a,direct)).status,403);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key='owner'").get()!.n,0);
 assert.equal((await call(owner,'/api/journal')).status,200,'ordinary owner retains first-sign-in bootstrap');
 assert.equal(f.sqlite.prepare("SELECT value FROM keys WHERE key='owner'").get()!.value,owner);
});

test('owner revocation fences stale approvals, mutations and pending reads across withdrawal and restoration',async t=>{
 const f=studentFixture();t.after(f.close);
 const actor='student-a',owner='private-owner',admin='/api/student-workspace-access',journal='/api/student-workspace/journal';
 const call=async(person:string,url:string,method='GET',body?:object)=>{
  const r=await f.request(person,url,method,body);return {status:r.status,body:await r.json() as TestResponse};
 };
 assert.equal((await call(actor,admin)).status,403);
 const list=await call(owner,admin);
 assert.deepEqual(list.body.participants.map((p:{actor:string})=>p.actor),[actor,'student-b']);
 const action=(active:boolean,generation:string|null)=>call(owner,admin,'POST',{actor,active,generation});
 const denied=await action(false,null);
 assert.equal(denied.body.participants[0].active,false);
 assert.equal((await call(actor,journal)).status,404);assert.equal((await f.landing(actor)).branch,'main');
 assert.equal((await action(true,null)).status,409);
 const restored=await action(true,denied.body.participants[0].generation);
 assert.equal(restored.body.participants[0].active,true);
 assert.equal((await call(actor,journal+'/preferences','POST',{enabled:true,overview:false})).status,200);
 const input={date:'2026-01-10',note:'original entry',mood:4,requestId:crypto.randomUUID()};
 const entry=await call(actor,journal,'POST',input);
 assert.equal(entry.status,201);
 assert.equal((await call(actor,journal,'POST',input)).body.id,entry.body.id);
 function rotate(){
  const key=String(f.sqlite.prepare("SELECT key FROM keys WHERE key LIKE 'student-workspace-access:%'").get()!.key);
  const set=f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?');
  set.run('revoked:'+crypto.randomUUID(),key);set.run('active:'+crypto.randomUUID(),key);
 }
 f.onNext('UPDATE records SET data=',rotate);
 const edit=await call(actor,journal+'/'+entry.body.id,'PATCH',{...input,note:'stale edit',revision:entry.body.revision});
 assert.equal(edit.status,409);
 f.onNext('INSERT OR IGNORE INTO keys(key,value,updated_at)',rotate);
 const stale=await call(actor,journal,'POST',{...input,note:'stale new entry',requestId:crypto.randomUUID()});
 assert.equal(stale.status,409);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM keys WHERE key LIKE 'journal-save-receipt:%'").get()!.n,1);
 f.onNext('SELECT id,data FROM records',rotate);
 const read=await call(actor,journal);assert.equal(read.status,404);assert.ok(!JSON.stringify(read.body).includes('original entry'));
 assert.deepEqual((await call(actor,journal)).body.entries.map((e:{note:string})=>e.note),['original entry']);
 assert.equal((await call('student-b',journal)).body.entries.length,0);
});

test('growth reflections stay private, use exact recent entries, and respect overview consent',async t=>{
 const f=studentFixture();t.after(f.close);
 const now=Date.parse('2026-11-27T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const path='/api/student-workspace/journal',a='student-a',b='student-b';
 const goal='Keep Thursday evenings for sketching';
 const call=async(actor:string,url=path,method='GET',body?:object)=>{
  const response=await f.request(actor,url,method,body);
  return {status:response.status,body:await response.json() as JournalResponse};
 };
 for(const actor of [a,b])assert.equal((await call(actor,path+'/preferences','POST',{enabled:true,overview:true})).status,200);
 const draft={date:'2026-11-27',note:'Tried one sketch.',mood:null,growthGoal:goal,requestId:crypto.randomUUID()};
 const first=await call(a,path,'POST',draft);
 assert.equal(first.status,201);
 assert.equal((await call(a,path,'POST',draft)).body.id,first.body.id);
 assert.equal((await call(a,path,'POST',{...draft,growthGoal:'Different goal'})).status,409);
 const second=await call(a,path,'POST',{...draft,date:'2026-11-22',note:'Tried another sketch.',requestId:crypto.randomUUID()});
 await call(a,path,'POST',{...draft,date:'2026-11-20',requestId:crypto.randomUUID()});
 assert.equal((await call(a,path,'POST',{...draft,growthGoal:'line one\nline two',requestId:crypto.randomUUID()})).status,400);
 assert.equal((await call(a,path,'POST',{...draft,growthGoal:'x'.repeat(121),requestId:crypto.randomUUID()})).status,400);
 const grouped=(await call(a)).body.overview;
 assert.deepEqual(grouped?.growth,[{goal,evidence:[{id:first.body.id,date:'2026-11-27'},{id:second.body.id,date:'2026-11-22'}]}]);
 assert.equal(grouped?.ratingCount,0);
 assert.deepEqual((await call(b)).body.overview?.growth,[]);
 assert.equal((await call(b,path+'/'+first.body.id,'PATCH',{...draft,revision:first.body.revision})).status,409);
 const oldEditor=await call(a,path+'/'+first.body.id,'PATCH',{date:draft.date,note:'An older editor revised my note.',mood:4,revision:first.body.revision});
 assert.equal(oldEditor.body.growthGoal,goal);
 const clear=await call(a,path+'/'+first.body.id,'PATCH',{date:draft.date,note:draft.note,mood:null,growthGoal:'',revision:oldEditor.body.revision});
 assert.equal(clear.status,200);assert.equal(clear.body.growthGoal,undefined);
 assert.equal((await call(a)).body.overview?.growth[0].evidence.length,1);
 assert.equal((await call(a,path+'/'+second.body.id,'DELETE',{revision:second.body.revision})).status,200);
 assert.deepEqual((await call(a)).body.overview?.growth,[]);
 assert.ok(f.sqlite.prepare("SELECT data FROM records WHERE kind='wellbeing-journal'").all().every(row=>!String(row.data).includes(goal)));
 await call(a,path+'/preferences','POST',{enabled:true,overview:false});
 const paused=await call(a);
 assert.equal(paused.body.overview,null);
 assert.ok(paused.body.entries.some(entry=>entry.growthGoal===goal));
 f.allow([b]);assert.equal((await call(a)).status,404);
});
