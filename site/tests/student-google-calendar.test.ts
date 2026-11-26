import assert from 'node:assert/strict';
import test from 'node:test';
import {api,googleFixture,type GoogleOptions} from './student-google-calendar-fixture.ts';
const a='student-a',b='student-b',subA='100000000000001001',subB='100000000000002002';
const read=(version:string)=>({operation:'read',version,day:'tomorrow',zone:'America/New_York'});
test('two signed-in students independently review and read their own primary calendar on demand',async t=>{
 const f=googleFixture();t.after(f.close);const start=await f.begin(a,subA);
 assert.equal(start.auth.origin,'https://accounts.google.com');
 const q=start.auth.searchParams;assert.equal(q.get('scope'),'openid https://www.googleapis.com/auth/calendar.events.owned.readonly');
 assert.equal(q.get('include_granted_scopes'),'false');assert.equal(q.get('code_challenge_method'),'S256');
 assert.equal((await f.request(b,start.path)).status,409);assert.equal((await f.request(null,start.path)).status,401);
 assert.equal((await f.request(a,start.path+'&state=extra')).status,409);assert.equal(f.calls.length,0);
 const callback=await f.request(a,start.path);assert.equal(callback.status,303);assert.equal(callback.headers.get('location'),'/#student-google-calendar');
 const review=await f.status(a);assert.equal(review.phase,'review');assert.equal(review.account,'001001');
 assert.equal((await f.op(a,read(review.version))).status,409);assert.equal((await f.request(a,start.path)).status,409);
 assert.equal((await f.op(b,{operation:'confirm',version:review.version})).status,409);
 assert.equal((await f.op(a,{operation:'confirm',version:review.version})).status,200);
 const one=await f.status(a);assert.equal(one.phase,'connected');assert.equal(f.calls.filter(c=>c.path.endsWith('/events')).length,0);
 const duplicate=await f.begin(b,subA);assert.equal((await f.request(b,duplicate.path)).status,409);
 const two=await f.connect(b,subB);
 const day=await f.op(a,read(one.version));assert.equal(day.status,200);
 const output=await day.text();assert.match(output,new RegExp('Seminar '+subA));assert.match(output,/"partial":true/);assert.doesNotMatch(output,/Cancelled meeting|private detail excluded|fixture-access/);
 assert.equal((await f.op(b,read(one.version))).status,409);
 assert.match(await (await f.op(b,read(two.version))).text(),new RegExp('Seminar '+subB));
 assert.equal((await f.op('private-owner',read(one.version))).status,404);
 const before=await f.request(a,api);assert.equal(before.headers.get('cache-control'),'no-store');
 const db=JSON.stringify(f.sqlite.prepare("SELECT * FROM keys WHERE key GLOB 'student-google-calendar:*'").all());assert.doesNotMatch(db,/fixture-access-|fixture-refresh-|10000000000000|Seminar/);
 assert.equal((await f.op(a,{operation:'disconnect',version:two.version})).status,409);
 assert.equal((await f.op(a,{operation:'disconnect',version:one.version})).status,200);assert.equal((await f.status(a)).phase,'disconnected');
 assert.equal((await f.op(a,read(one.version))).status,409);assert.equal((await f.status(b)).phase,'connected');
});
test('bad grants, identities and signatures are refused before any calendar read',async t=>{
 const f=googleFixture();t.after(f.close);
 for(const options of [{scope:'openid https://www.googleapis.com/auth/calendar'},{scope:'openid'},{nonce:'other'},{audience:'other-client'},{issuer:'https://untrusted.invalid'},{expired:true},{badSignature:true},{accessSub:subB}] as GoogleOptions[]){
  const flow=await f.begin(a,subA,options);assert.equal((await f.request(a,flow.path)).status,409);
  assert.equal((await f.status(a)).phase,'disconnected');
 }
 assert.equal(f.calls.some(c=>c.path.endsWith('/events')),false);
 const flow=await f.begin(a,subA);
 await f.request('private-owner','/api/student-workspace-access','POST',{actor:a,active:false,generation:null});
 assert.equal((await f.request(a,flow.path)).status,404);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM keys WHERE key GLOB 'student-google-calendar:*'").get()?.n,0);
});
test('dedicated project required, stale pending consent expires, and missing configuration still permits local disconnect',async t=>{
 const f=googleFixture();t.after(f.close);
 assert.equal((await f.landing(a)).props.googleCalendar,true);
 f.config.STUDENT_GOOGLE_CALENDAR_PARTICIPANTS='[]';assert.equal((await f.request(a,api)).status,404);assert.equal((await f.landing(a)).props.googleCalendar,false);
 f.config.STUDENT_GOOGLE_CALENDAR_PARTICIPANTS=JSON.stringify([a,b]);
 f.config.OWNER_GOOGLE_PROJECT_NUMBER=f.config.STUDENT_GOOGLE_PROJECT_NUMBER;assert.equal((await f.op(a,{operation:'start'})).status,503);f.config.OWNER_GOOGLE_PROJECT_NUMBER='991133';
 f.sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:private-owner',JSON.stringify({googleClientId:'771122-other.apps.googleusercontent.com',googleAccessToken:'owner-never-used'}),Date.now());
 assert.equal((await f.op(a,{operation:'start'})).status,503);assert.equal(f.calls.length,0);
 f.sqlite.prepare("UPDATE keys SET value='{}' WHERE key='settings:private-owner'").run();
 const expired=await f.begin(a,subA);await (await import('../lib/oron/student-google-calendar.ts')).purgeStudentGoogleReviews(Date.now()+11*60_000);assert.equal((await f.request(a,expired.path)).status,409);
 const active=await f.connect(a,subA);delete f.config.STUDENT_GOOGLE_CLIENT_SECRET;
 assert.equal((await f.status(a)).phase,'stale');assert.equal((await f.op(a,{operation:'disconnect',version:active.version})).status,200);
});
test('read and refresh cannot return or restore a removed binding',async t=>{
 const f=googleFixture();t.after(f.close);const one=await f.connect(a,subA);
 f.atEvents(async()=>{assert.equal((await f.op(a,{operation:'disconnect',version:one.version})).status,200);});
 assert.equal((await f.op(a,read(one.version))).status,409);assert.equal((await f.status(a)).phase,'disconnected');f.atEvents();
 const renewed=await f.connect(a,subA,{short:true});
 f.atRefresh(async()=>{assert.equal((await f.op(a,read(renewed.version))).status,409);assert.equal((await f.op(a,{operation:'disconnect',version:renewed.version})).status,200);});
 assert.equal((await f.op(a,read(renewed.version))).status,409);assert.equal((await f.status(a)).phase,'disconnected');
});
test('refresh preserves the bound subject and omitted scopes, refuses expanded scope and changed access identity',async t=>{
 const f=googleFixture();t.after(f.close);
 const active=await f.connect(a,subA,{short:true});
 assert.equal((await f.op(a,read(active.version))).status,200);assert.equal((await f.status(a)).version,active.version);
 assert.equal((await f.op(a,read(active.version))).status,200);assert.equal(f.calls.filter(c=>c.path.endsWith('/token')).length,2);
 await f.op(a,{operation:'disconnect',version:active.version});
 const other=await f.connect(a,subA,{short:true,refreshScope:'openid https://www.googleapis.com/auth/calendar'});assert.equal((await f.op(a,read(other.version))).status,409);
 await f.op(a,{operation:'disconnect',version:other.version});
 const switched=await f.connect(a,subA,{short:true,refreshSub:subB});assert.equal((await f.op(a,read(switched.version))).status,409);
 assert.equal(f.calls.filter(c=>c.path.endsWith('/events')).length,2);
});
