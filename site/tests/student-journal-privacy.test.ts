import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {studentWorkspaceScope} from '../lib/oron/student-workspace.ts';
import {studentFixture} from './student-workspace-fixture.ts';

const student='student-a',peer='student-b',base='/api/student-workspace/journal';
function setup(t:TestContext,now=()=>Date.parse('2026-12-01T12:00:00Z')){
 const f=studentFixture();t.after(f.close);
 t.mock.method(Date,'now',now);
 const post=(actor:string,body:object)=>f.request(actor,base+'/preferences','POST',body);
 const view=async(actor:string,suffix='')=>{const response=await f.request(actor,base+suffix);assert.equal(response.status,200);return await response.json() as {preferences:{enabled:boolean;overview:boolean};preferencesRevision:string|null;entries:{id:string;revision:string;note:string}[];overview:unknown|null;today:string};};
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
 const during=await f.view(student,'?through=2026-11-20');
 assert.notEqual(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(consentKey)!.value,prior);
 assert.equal(during.overview,null);
 assert.equal(during.entries.length,1);
 assert.equal((await f.view(peer)).entries.length,0);
});

test('historical report selects an inclusive seven-day week and adjacent comparison without changing today or peer scope',async t=>{
 const f=setup(t);
 await f.post(student,{enabled:true,overview:true});
 const rows=[
  ['2026-11-07',2],['2026-11-10',3],['2026-11-13',4],
  ['2026-11-14',1],['2026-11-17',3],['2026-11-20',5],
  ['2026-11-21',2],['2026-12-01',4],
 ] as const;
 for(const [date,mood] of rows){
  const saved=await f.request(student,base,'POST',{date,mood,note:`Synthetic ${date}`,requestId:crypto.randomUUID()});
  assert.equal(saved.status,201);
 }
 await f.post(peer,{enabled:true,overview:true});
 const peerEntry=await f.request(peer,base,'POST',{date:'2026-11-18',mood:1,note:'Peer only',requestId:crypto.randomUUID()});
 assert.equal(peerEntry.status,201);
 const response=await f.request(student,base+'?through=2026-11-20');
 assert.equal(response.status,200);
 const view=await response.json() as {today:string;entries:{date:string}[];overview:{period:{start:string;end:string};entryCount:number;ratingCount:number;dates:string[];comparison:{start:string;end:string;median:number|null}[]|null}};
 assert.equal(view.today,'2026-12-01');
 assert.equal(view.overview.period.start,'2026-11-14');assert.equal(view.overview.period.end,'2026-11-20');
 assert.equal(view.overview.entryCount,3);assert.equal(view.overview.ratingCount,3);
 assert.deepEqual(view.overview.dates,['2026-11-14','2026-11-17','2026-11-20']);
 assert.deepEqual(view.overview.comparison?.map(period=>({start:period.start,end:period.end})),[
  {start:'2026-11-14',end:'2026-11-20'},{start:'2026-11-07',end:'2026-11-13'},
 ]);
 assert.equal(view.entries.length,8,'the historical selector changes the report window, not the journal entry list');
 const peerView=await f.request(peer,base+'?through=2026-11-20');
 assert.equal(peerView.status,200);
 assert.equal(((await peerView.json()) as {overview:{entryCount:number}}).overview.entryCount,1);
});

test('historical through rejects malformed, impossible-lower-bound, future and repeated dates',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});
 for(const suffix of [
  '?through=2026-02-30','?through=0000-01-13','?through=2026-12-02',
  '?through=2026-11-20&through=2026-11-21','?through=',
 ]){
  const response=await f.request(student,base+suffix);
  assert.equal(response.status,400,suffix);
 }
 const earliest=await f.request(student,base+'?through=0000-01-14');assert.equal(earliest.status,200);
 const report=await earliest.json() as {overview:{period:{start:string;end:string}}};
 assert.deepEqual(report.overview.period,{start:'0000-01-08',end:'0000-01-14'});
});

test('historical window stays unavailable when overview consent is off',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:false});
 const response=await f.request(student,base+'?through=2026-11-20');assert.equal(response.status,200);
 const view=await response.json() as {overview:unknown|null;today:string};
 assert.equal(view.today,'2026-12-01');assert.equal(view.overview,null);
});

test('reviewed journal clear works while paused, removes only journal entries, and preserves scope and growth reminders',async t=>{
 const f=setup(t);
 await f.post(student,{enabled:true,overview:true});await f.post(peer,{enabled:true,overview:true});
 const current=await f.view(student),peerCurrent=await f.view(peer);
 assert.equal((await f.request(student,base,'POST',{date:'2026-12-01',mood:4,note:'Student private reflection',requestId:crypto.randomUUID(),preferencesRevision:current.preferencesRevision})).status,201);
 assert.equal((await f.request(peer,base,'POST',{date:'2026-12-01',mood:2,note:'Peer private reflection',requestId:crypto.randomUUID(),preferencesRevision:peerCurrent.preferencesRevision})).status,201);
 const scope=await studentWorkspaceScope('private-owner',student);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('growth-reminder',scope,'student-study-goal',JSON.stringify({fixture:'independent reminder'}),Date.now(),Date.now());
 const before=await f.view(student);
 assert.equal((await f.post(student,{enabled:false,overview:false,preferencesRevision:before.preferencesRevision})).status,200);
 const paused=await f.view(student);assert.equal(paused.entries.length,1);assert.equal(paused.overview,null);
 const request=(actor:string,body:object)=>f.request(actor,base+'/clear','POST',body);
 const review=await request(student,{operation:'review',preferencesRevision:paused.preferencesRevision});assert.equal(review.status,200);
 const claim=await review.json() as {phase:string;token:string;count:number;expiresAt:number};assert.deepEqual([claim.phase,claim.count],['review',1]);
 assert.doesNotMatch(JSON.stringify(claim),/Student private reflection|Peer private reflection/);
 assert.equal((await f.view(student)).entries.length,1,'dropping the review token cancels without deleting');
 const confirm=await request(student,{operation:'confirm',token:claim.token});assert.equal(confirm.status,200);
 const receipt=await confirm.json() as {phase:string;clearedAt:number};assert.deepEqual(Object.keys(receipt).sort(),['clearedAt','phase']);assert.equal(receipt.phase,'cleared');
 assert.deepEqual(await (await request(student,{operation:'confirm',token:claim.token})).json(),receipt,'an interrupted clear recovers the exact minimal receipt');
 const cleared=await f.view(student);assert.deepEqual(cleared.preferences,{enabled:false,overview:false});assert.equal(cleared.entries.length,0);assert.equal(cleared.overview,null);
 assert.equal((await f.view(peer)).entries.length,1,'peer journal is untouched');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE owner=? AND kind='student-study-goal'").get(scope)?.n,1,'separately stored growth reminder remains');
 const emptyReview=await request(student,{operation:'review',preferencesRevision:cleared.preferencesRevision});assert.equal(emptyReview.status,200);
 const emptyClaim=await emptyReview.json() as {token:string;count:number};assert.equal(emptyClaim.count,0,'review is still available while paused');
 assert.equal((await request(student,{operation:'confirm',token:emptyClaim.token})).status,200,'a second clear claim succeeds after the first receipt');
});

test('clear rejects a changed exact entry set and serializes concurrent confirmation to one receipt',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});
 const add=async(note:string)=>{const view=await f.view(student);return f.request(student,base,'POST',{date:'2026-12-01',mood:4,note,requestId:crypto.randomUUID(),preferencesRevision:view.preferencesRevision});};
 await add('First synthetic reflection');
 const view=await f.view(student),review=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:view.preferencesRevision});
 const claim=await review.json() as {token:string};
 assert.equal((await add('Late synthetic reflection')).status,201);
 assert.equal((await f.request(student,base+'/clear','POST',{operation:'confirm',token:claim.token})).status,409);
 assert.equal((await f.view(student)).entries.length,2,'a late entry invalidates the whole reviewed clear');
 const current=await f.view(student),editReview=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:current.preferencesRevision});
 const editToken=(await editReview.json() as {token:string}).token,edited=current.entries[0];
 const update=await f.request(student,base+'/'+encodeURIComponent(edited.id),'PATCH',{date:'2026-12-01',mood:5,note:'Corrected synthetic reflection',revision:edited.revision,preferencesRevision:current.preferencesRevision});
 assert.equal(update.status,200);assert.equal((await f.request(student,base+'/clear','POST',{operation:'confirm',token:editToken})).status,409,'a changed revision invalidates the reviewed set even when its count stays fixed');
 assert.ok((await f.view(student)).entries.some(item=>item.note==='Corrected synthetic reflection'));
 const updated=await f.view(student),retryReview=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:updated.preferencesRevision});
 const retryClaim=await retryReview.json() as {token:string};
 const confirms=await Promise.all([1,2].map(()=>f.request(student,base+'/clear','POST',{operation:'confirm',token:retryClaim.token})));
 assert.deepEqual(confirms.map(response=>response.status),[200,200]);
 const receipts=await Promise.all(confirms.map(response=>response.json()));assert.deepEqual(receipts[0],receipts[1]);
 assert.equal((await f.view(student)).entries.length,0);
});

test('fresh preference revision fences writes after clear and old receipts cannot erase resumed entries',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});
 const before=await f.view(student);
 await f.request(student,base,'POST',{date:'2026-12-01',mood:4,note:'Before clear',requestId:crypto.randomUUID(),preferencesRevision:before.preferencesRevision});
 const clear=async(revision:string|null)=>{
  const reviewed=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:revision});assert.equal(reviewed.status,200);
  const token=(await reviewed.json() as {token:string}).token;
  const confirmed=await f.request(student,base+'/clear','POST',{operation:'confirm',token});assert.equal(confirmed.status,200);
  return {token,receipt:await confirmed.json()};
 };
 const first=await clear(before.preferencesRevision),afterFirst=await f.view(student);
 assert.equal((await f.post(student,{enabled:true,overview:true,preferencesRevision:afterFirst.preferencesRevision})).status,200);
 const resumed=await f.view(student);
 const entry={date:'2026-12-01',mood:3,note:'After clear',requestId:crypto.randomUUID()};
 assert.equal((await f.request(student,base,'POST',entry)).status,409,'generation-positive journals require the fresh signed preference revision');
 assert.equal((await f.request(student,base,'POST',{...entry,preferencesRevision:before.preferencesRevision})).status,409,'a pre-clear preference revision cannot write after resumption');
 assert.equal((await f.request(student,base,'POST',{...entry,preferencesRevision:resumed.preferencesRevision})).status,201);
 const afterEntry=await f.view(student),second=await clear(afterEntry.preferencesRevision);
 const afterSecond=await f.view(student);
 assert.equal((await f.post(student,{enabled:true,overview:true,preferencesRevision:afterSecond.preferencesRevision})).status,200);
 const finalView=await f.view(student);
 assert.equal((await f.request(student,base,'POST',{date:'2026-12-01',mood:5,note:'Fresh after second clear',requestId:crypto.randomUUID(),preferencesRevision:finalView.preferencesRevision})).status,201);
 assert.deepEqual(await (await f.request(student,base+'/clear','POST',{operation:'confirm',token:first.token})).json(),first.receipt);
 assert.deepEqual(await (await f.request(student,base+'/clear','POST',{operation:'confirm',token:second.token})).json(),second.receipt);
 assert.deepEqual((await f.view(student)).entries.map(item=>item.note),['Fresh after second clear'],'replaying either old exact token does not erase resumed data');
});

test('clear token is bound to one student and a full 200-entry journal fits the bounded review',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});await f.post(peer,{enabled:true,overview:true});
 const studentScope=await studentWorkspaceScope('private-owner',student);
 const first=await f.view(student),peerView=await f.view(peer);
 await f.request(student,base,'POST',{date:'2026-12-01',mood:4,note:'Scoped reflection',requestId:crypto.randomUUID(),preferencesRevision:first.preferencesRevision});
 await f.request(peer,base,'POST',{date:'2026-12-01',mood:2,note:'Peer reflection',requestId:crypto.randomUUID(),preferencesRevision:peerView.preferencesRevision});
 const scoped=await f.view(student),scopedReview=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:scoped.preferencesRevision});
 const scopedClaim=await scopedReview.json() as {token:string};
 assert.equal((await f.request(peer,base+'/clear','POST',{operation:'confirm',token:scopedClaim.token})).status,409);
 assert.equal((await f.view(peer)).entries.length,1);
 assert.equal((await f.request(student,base+'/clear','POST',{operation:'confirm',token:scopedClaim.token})).status,200);
 const ownerReview=await f.request('private-owner','/api/journal/clear','POST',{operation:'review',preferencesRevision:null});assert.equal(ownerReview.status,200,'owner route uses the same reviewed contract');
 const ownerClaim=await ownerReview.json() as {token:string;count:number};assert.equal(ownerClaim.count,0);
 assert.equal((await f.request('private-owner','/api/journal/clear','POST',{operation:'confirm',token:ownerClaim.token})).status,200);
 const fullRevision=(await f.view(student)).preferencesRevision;
 for(let i=0;i<200;i++){
  const id=crypto.randomUUID(),revision=crypto.randomUUID();
  f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,studentScope,'wellbeing-journal',JSON.stringify({revision,payload:'fixture'}),Date.now(),Date.now());
 }
 const fullReview=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:fullRevision});assert.equal(fullReview.status,200);
 const fullClaim=await fullReview.json() as {token:string;count:number};assert.equal(fullClaim.count,200);assert.ok(fullClaim.token.length<48_000);
 assert.equal((await f.request(student,base+'/clear','POST',{operation:'confirm',token:fullClaim.token})).status,200);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE owner=? AND kind='wellbeing-journal'").get(studentScope)?.n,0);
});

test('clear generation fences an in-flight read and an in-flight entry write',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});
 const save=async(note:string)=>{const current=await f.view(student);return f.request(student,base,'POST',{date:'2026-12-01',mood:4,note,requestId:crypto.randomUUID(),preferencesRevision:current.preferencesRevision});};
 await save('Existing synthetic entry');
 const key=f.consentKey();
 f.onNext('SELECT id,data FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC,id LIMIT ?',()=>{
  const raw=f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key)!.value as string,prefs=JSON.parse(raw);
  f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(JSON.stringify({...prefs,revision:crypto.randomUUID(),generation:(prefs.generation??0)+1,revisionAware:true}),Date.now(),key);
 });
 const racedRead=await f.view(student);
 assert.deepEqual(racedRead.preferences,{enabled:true,overview:true});assert.deepEqual(racedRead.entries,[],'a clear that commits after row selection fences the old read even after a re-enable');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE owner=? AND kind='wellbeing-journal'").get(await studentWorkspaceScope('private-owner',student))?.n,1,'the read fence does not delete entries itself');

 const current=await f.view(student);
 f.onNext('INSERT INTO records(id,owner,kind,data,created_at,updated_at)',()=>{
  const raw=f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(key)!.value as string,prefs=JSON.parse(raw);
  f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(JSON.stringify({...prefs,enabled:false,overview:false,revision:crypto.randomUUID(),generation:(prefs.generation??0)+1}),Date.now(),key);
 });
 const write=await f.request(student,base,'POST',{date:'2026-12-01',mood:2,note:'Raced synthetic write',requestId:crypto.randomUUID(),preferencesRevision:current.preferencesRevision});
 assert.equal(write.status,409,'the captured raw preference witness blocks an in-flight save after clear');
 assert.equal((await f.view(student)).entries.length,1);
});

test('a clear review that expires at the first database write cannot erase entries',async t=>{
 let now=Date.parse('2026-12-01T12:00:00Z');
 const f=setup(t,()=>now);
 await f.post(student,{enabled:true,overview:true});
 const before=await f.view(student);
 const saved=await f.request(student,base,'POST',{date:'2026-12-01',mood:3,note:'Synthetic reflection',requestId:crypto.randomUUID(),preferencesRevision:before.preferencesRevision});
 assert.equal(saved.status,201);
 const response=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:before.preferencesRevision});
 assert.equal(response.status,200);
 const {token,expiresAt}=await response.json() as {token:string;expiresAt:number};
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{now=expiresAt;});
 assert.equal((await f.request(student,base+'/clear','POST',{operation:'confirm',token})).status,409);
 const after=await f.view(student);
 assert.deepEqual(after.preferences,before.preferences);
 assert.equal(after.preferencesRevision,before.preferencesRevision);
 assert.deepEqual(after.entries.map(entry=>entry.note),['Synthetic reflection']);
});

test('a clear review cannot cross a student grant revocation and regrant',async t=>{
 const f=setup(t);await f.post(student,{enabled:true,overview:true});
 const current=await f.view(student);
 await f.request(student,base,'POST',{date:'2026-12-01',mood:4,note:'Grant-scoped synthetic entry',requestId:crypto.randomUUID(),preferencesRevision:current.preferencesRevision});
 const review=await f.request(student,base+'/clear','POST',{operation:'review',preferencesRevision:(await f.view(student)).preferencesRevision});
 const token=(await review.json() as {token:string}).token,scope=await studentWorkspaceScope('private-owner',student),key='student-workspace-access:'+scope;
 const revoked='revoked:'+crypto.randomUUID(),regranted='active:'+crypto.randomUUID();
 f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(key,revoked,Date.now());
 f.sqlite.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=?').run(regranted,Date.now(),key);
 const stale=await f.request(student,base+'/clear','POST',{operation:'confirm',token});assert.equal(stale.status,409);
 assert.equal((await f.view(student)).entries.length,1,'the replacement grant cannot confirm an old-generation clear');
});
