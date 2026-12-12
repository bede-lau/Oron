import test from 'node:test';
import assert from 'node:assert/strict';
import {eventApi,googleFixture,type GoogleOptions} from './student-google-calendar-fixture.ts';
const a='student-a',b='student-b',sub='100000000000000101';
const year=new Date().getUTCFullYear()+1;
const fields={title:'Algebra workshop',start:year+'-06-15T15:00',end:year+'-06-15T16:15',zone:'Europe/London',location:'Science Hall'};
async function fixture(t:{after:(fn:()=>void)=>void}){
 const g=googleFixture();t.after(g.close);g.enableWrites();
 const read=await g.connect(a,sub);
 async function op(actor:string,body:object){
  const r=await g.request(actor,eventApi,'POST',body);return {status:r.status,data:await r.json() as {version:string;phase:string;eventId?:string;url:string;fields:typeof fields;source?:'group-plan'}};
 }
 const state=async(actor=a)=>await (await g.request(actor,eventApi)).json() as {version:string;phase:string;fields:typeof fields};
 const review=async(v:string|null=null,input:object=fields)=>op(a,{operation:'review',version:v,readVersion:read.version,fields:input});
 async function auth(v:string,account=sub,options:GoogleOptions={}){
  const result=await op(a,{operation:'authorize',version:v});assert.equal(result.status,200);
  const url=new URL(result.data.url);assert.equal(url.searchParams.get('scope'),'openid https://www.googleapis.com/auth/calendar.events.owned');
  assert.equal(url.searchParams.get('access_type'),'online');assert.equal(url.searchParams.get('include_granted_scopes'),'false');
  return g.approvalPath(url,account,options);
 }
 async function ready(){
  const proposal=await review();assert.equal(proposal.status,200);const url=await auth(proposal.data.version);
  assert.equal((await g.request(a,url)).status,303);return state();
 }
 return {...g,read,op,state,review,auth,ready};
}
test('write consent and final confirmation independently gate a precise single primary-calendar event',async t=>{
 const f=await fixture(t);assert.equal((await f.state()).phase,'empty');
 const reviewed=await f.review();assert.equal(reviewed.status,200);
 assert.equal((await f.op(a,{operation:'create',version:reviewed.data.version})).status,409);assert.equal(f.inserts.length,0);
 const path=await f.auth(reviewed.data.version);assert.equal((await f.request(b,path)).status,409);assert.equal((await f.request(null,path)).status,401);
 const cb=await f.request(a,path);assert.equal(cb.status,303);assert.equal((await f.request(a,path)).status,409);
 const ready=await f.state();assert.equal(ready.phase,'ready');assert.deepEqual(ready.fields,fields);assert.equal(f.inserts.length,0);
 assert.equal((await f.op(b,{operation:'create',version:ready.version})).status,409);assert.equal((await f.op('private-owner',{operation:'create',version:ready.version})).status,404);
 const created=await f.op(a,{operation:'create',version:ready.version});assert.equal(created.status,200);assert.equal(created.data.phase,'verified');
 const [insert]=f.inserts;assert.equal(insert.sub,sub);assert.equal(insert.body.id,created.data.eventId);assert.equal(insert.body.summary,fields.title);
 assert.deepEqual(insert.body.start,{dateTime:year+'-06-15T14:00:00.000Z',timeZone:'Europe/London'});assert.equal(insert.body.visibility,'private');
 assert.equal(insert.body.attendees,undefined);assert.deepEqual(insert.body.reminders,{useDefault:false});
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
 assert.equal((await f.state(b)).phase,'empty');assert.equal((await f.status(a)).phase,'connected');
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-google-event:*'").all()),/Algebra workshop|fixture-access-|Science Hall|oronReview/);
});
test('lost insert response and mismatched readback never authorize a duplicate post',async t=>{
 const f=await fixture(t),ready=await f.ready();f.hideRead(true);f.loseInsert(true);
 const result=await Promise.all([f.op(a,{operation:'create',version:ready.version}),f.op(a,{operation:'create',version:ready.version})]);
 assert.equal(f.inserts.length,1);assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);const waiting=await f.state();assert.equal(waiting.phase,'checking');
 assert.equal((await f.review(waiting.version)).status,409);
 f.hideRead(false);const [key,original]=[...f.providerEvents.entries()][0];f.providerEvents.set(key,{...original,summary:'Another event'});
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'checking');
 f.providerEvents.set(key,{...original,extendedProperties:{private:{oronReview:'unrelated'}}});
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'checking');
 f.providerEvents.set(key,original);
 assert.equal((await f.op(a,{operation:'check',version:waiting.version})).data.phase,'verified');assert.equal(f.inserts.length,1);
});
test('write and readback redirects stay checking until an explicit exact GET proves the event',async t=>{
 const f=await fixture(t),ready=await f.ready();f.redirectInsert(true);f.redirectRead(true);
 const redirected=await f.op(a,{operation:'create',version:ready.version});assert.equal(redirected.status,200);assert.equal(redirected.data.phase,'checking');
 assert.equal(f.inserts.length,1);assert.equal(f.providerEvents.size,1);
 assert.equal(f.calls.some(call=>call.path.startsWith('attacker.example/')),false);
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
 f.redirectInsert(false);f.redirectRead(false);
 const waiting=await f.state();const reconciled=await f.op(a,{operation:'check',version:waiting.version});
 assert.equal(reconciled.status,200);assert.equal(reconciled.data.phase,'verified');assert.equal(reconciled.data.eventId,f.inserts[0].body.id);
 assert.equal(f.inserts.length,1);assert.equal(f.calls.some(call=>call.path.startsWith('attacker.example/')),false);
});
test('edited or cancelled review, mismatching Google subject and incorrect write scope cannot dispatch',async t=>{
 const f=await fixture(t);let p=await f.review();assert.equal((await f.request(a,await f.auth(p.data.version,'other-sub'))).status,409);
 p=await f.review();assert.equal((await f.request(a,await f.auth(p.data.version,sub,{scope:'openid https://www.googleapis.com/auth/calendar'}))).status,409);
 const ready=await f.ready(),edited=await f.review(ready.version,{...fields,title:'Updated seminar'});assert.equal(edited.data.phase,'review');
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);
 const path=await f.auth(edited.data.version);const pending=await f.state();
 assert.equal((await f.op(a,{operation:'discard',version:pending.version})).status,200);assert.equal((await f.request(a,path)).status,409);
 assert.equal(f.inserts.length,0);assert.equal((await f.status(a)).phase,'connected');
});
test('feature default-off, project isolation, clock validation and private read unlink invalidate the write path',async t=>{
 const f=await fixture(t);
 f.config.STUDENT_GOOGLE_EVENT_PARTICIPANTS='[]';assert.equal((await f.request(a,eventApi)).status,404);assert.equal((await f.status(a)).phase,'connected');f.enableWrites();
 assert.equal((await f.review(null,{...fields,attendees:['nobody@example.test']})).status,400);
 const lastSunday=(month:number)=>new Date(Date.UTC(year,month,0)).getUTCDate()-new Date(Date.UTC(year,month,0)).getUTCDay();
 for(const m of [3,10]){
  const date=year+'-'+String(m).padStart(2,'0')+'-'+String(lastSunday(m)).padStart(2,'0');
  assert.equal((await f.review(null,{...fields,start:date+'T01:30',end:date+'T04:00'})).status,400);
 }
 let p=await f.review();f.config.STUDENT_GOOGLE_WRITE_PROJECT_NUMBER='771122';assert.equal((await f.op(a,{operation:'authorize',version:p.data.version})).status,503);f.enableWrites();
 const cb=await f.auth(p.data.version);assert.equal((await f.request(a,cb)).status,303);p={status:200,data:{...p.data,...await f.state()}};
 await f.request(a,'/api/student-workspace/google-calendar','POST',{operation:'disconnect',version:f.read.version});
 assert.equal((await f.op(a,{operation:'create',version:p.data.version})).status,409);assert.equal(f.inserts.length,0);
});
test('a definite refusal plus absent readback is reported and an HTTP 409 needs matching readback',async t=>{
 const f=await fixture(t),first=await f.ready();f.refuseInsert(true);
 const failed=await f.op(a,{operation:'create',version:first.version});assert.equal(failed.data.phase,'rejected');
 assert.equal((await f.op(a,{operation:'create',version:first.version})).status,409);
 f.refuseInsert(false);f.duplicateInsert(true);const revised=await f.review(failed.data.version);assert.equal(revised.data.phase,'review');
 assert.equal((await f.request(a,await f.auth(revised.data.version))).status,303);const second=await f.state();
 assert.equal((await f.op(a,{operation:'create',version:second.version})).data.phase,'verified');assert.equal(f.inserts.length,2);
});
test('unlink while an accepted request is being verified suppresses stale receipt and leaves provider state alone',async t=>{
 const f=await fixture(t),ready=await f.ready();f.atExactRead(async()=>{
  assert.equal((await f.request(a,'/api/student-workspace/google-calendar','POST',{operation:'disconnect',version:f.read.version})).status,200);
 });
 const returned=await f.op(a,{operation:'create',version:ready.version});assert.equal(returned.status,409);
 assert.equal(f.inserts.length,1);assert.equal(f.providerEvents.size,1);assert.equal((await f.state()).phase,'empty');
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
});

test('group plan review derives exact fields, fences changes, and reconciles an uncertain write',async t=>{
 const f=await fixture(t);Object.assign(f.config,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b])});
 const id=crypto.randomUUID(),planId=crypto.randomUUID(),start=Math.ceil((Date.now()+86_400_000)/1000)*1000;
 const group={title:'Group',revision:crypto.randomUUID(),members:[a,b].map(actor=>({actor,state:'joined',availability:[{start:start-1000,end:start+3_600_000}]})),tasks:[],plan:{id:planId,title:'Group study',start,end:start+3_600_000,proposer:a,acceptedBy:[a,b]}};
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,a,'coordination-group',JSON.stringify(group),Date.now(),Date.now());
 const body={operation:'review-group-plan',groupId:id,groupRevision:group.revision,planId,readVersion:f.read.version,version:null};
 assert.equal((await f.op(a,{...body,fields})).status,400);
 assert.equal((await f.op(b,body)).status,409);
 let p=await f.op(a,body);assert.equal(p.status,200);assert.equal(p.data.source,'group-plan');
 assert.equal(p.data.fields.title,'Group study');assert.equal(p.data.fields.zone,'UTC');assert.equal(p.data.fields.location,'');
 assert.equal((await f.op(a,{operation:'authorize',version:p.data.version})).status,200);
 group.revision=crypto.randomUUID();group.plan.acceptedBy=[a];
 f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(group),id);
 assert.equal((await f.op(a,{operation:'authorize',version:(await f.state()).version})).status,409);assert.equal(f.inserts.length,0);
 group.plan.acceptedBy=[a,b];group.revision=crypto.randomUUID();f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(group),id);
 p=await f.op(a,{...body,groupRevision:group.revision,version:(await f.state()).version});assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);const ready=await f.state();
 f.loseInsert(true);f.atExactRead(async()=>{group.revision=crypto.randomUUID();group.plan.acceptedBy=[a];f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(group),id);});
 const result=await f.op(a,{operation:'create',version:ready.version});assert.equal(result.status,200);assert.equal(result.data.phase,'verified');assert.equal(f.inserts.length,1);
 assert.equal(f.inserts[0].body.summary,'Group study');assert.equal(f.inserts[0].body.attendees,undefined);
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,1);
});

test('group membership, atomic claim and stable identity fence repeated writes',async t=>{
 const f=await fixture(t),roster=JSON.stringify([a,b,'student-c']);
 Object.assign(f.config,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:roster});await f.connect(b,'100000000000000102');
 const id=crypto.randomUUID(),planId=crypto.randomUUID(),start=Math.ceil((Date.now()+86_400_000)/1000)*1000;
 const group={title:'Private group',revision:crypto.randomUUID(),members:[{actor:a,state:'joined',availability:[{start:start-1000,end:start+3_600_000}]},{actor:'student-c',state:'joined',availability:[{start:start-1000,end:start+3_600_000}]}],tasks:[],plan:{id:planId,title:'Seminar',start,end:start+3_600_000,proposer:a,acceptedBy:[a,'student-c']}};
 const save=()=>f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(group),id);
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,a,'coordination-group',JSON.stringify(group),Date.now(),Date.now());
 const request={operation:'review-group-plan',groupId:id,groupRevision:group.revision,planId,readVersion:f.read.version,version:null};
 assert.equal((await f.op(b,request)).status,404);
 let p=await f.op(a,request);assert.equal(p.status,200);assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);
 let ready=await f.state();
 f.config.GROUP_COORDINATION_PILOT_PARTICIPANTS=JSON.stringify([a,b]);
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,0);
 f.config.GROUP_COORDINATION_PILOT_PARTICIPANTS=roster;
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{group.revision=crypto.randomUUID();group.plan.acceptedBy=[a];save();});
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,0);
 group.revision=crypto.randomUUID();group.plan.acceptedBy=[a,'student-c'];save();
 p=await f.op(a,{...request,groupRevision:group.revision,version:ready.version});assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);ready=await f.state();
 const first=await f.op(a,{operation:'create',version:ready.version});assert.equal(first.data.phase,'verified');
 p=await f.op(a,{...request,groupRevision:group.revision,version:first.data.version});assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);ready=await f.state();
 const again=await f.op(a,{operation:'create',version:ready.version});assert.equal(again.data.phase,'verified');
 assert.equal(f.providerEvents.size,1);assert.equal(f.inserts[0].body.id,f.inserts[1].body.id);
});

test('source change after claim but before POST leaves a recoverable rejection',async t=>{
 const f=await fixture(t);Object.assign(f.config,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([a,b])});
 const id=crypto.randomUUID(),planId=crypto.randomUUID(),start=Math.ceil((Date.now()+86_400_000)/1000)*1000;
 const group={title:'Group',revision:crypto.randomUUID(),members:[a,b].map(actor=>({actor,state:'joined',availability:[{start:start-1000,end:start+3_600_000}]})),tasks:[],plan:{id:planId,title:'Study',start,end:start+3_600_000,proposer:a,acceptedBy:[a,b]}};
 f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,a,'coordination-group',JSON.stringify(group),Date.now(),Date.now());
 const body={operation:'review-group-plan',groupId:id,groupRevision:group.revision,planId,readVersion:f.read.version,version:null};
 const p=await f.op(a,body);assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);const ready=await f.state();
 f.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>f.onNext('SELECT id,owner,data FROM records',()=>{group.revision=crypto.randomUUID();group.plan.acceptedBy=[a];f.sqlite.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify(group),id);}));
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);assert.equal(f.inserts.length,0);
 const rejected=await f.state();assert.equal(rejected.phase,'rejected');
 assert.equal((await f.review(rejected.version)).status,200);
});

test('capture review fences source changes and reads back a one-shot timed or all-day event',async t=>{
 const f=await fixture(t);f.config.STUDENT_CALENDAR_CAPTURE_PARTICIPANTS=JSON.stringify([a]);
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts'),{seal}=await import('../lib/oron/store.ts');
 const access=await studentWorkspace(a);assert.equal(access.mode,'student');if(access.mode!=='student')throw Error('missing grant');
 const g=access.grant,key='student-calendar-capture-review:'+g.scope,aad=JSON.stringify(['student-calendar-file',g.scope,g.generation]);
 const make=async(allDay=false)=>{
  const revision=crypto.randomUUID(),expires=Date.now()+600000;
  const fields={title:'Captured event',location:'Library',start:year+'-06-15'+(allDay?'':'T15:00:00+01:00'),end:year+'-06-16'+(allDay?'':'T16:00:00+01:00'),timeZone:'Europe/London',allDay};
  const token=await seal(JSON.stringify({revision,expires,readable:true,fields,question:null,eventId:crypto.randomUUID(),stamp:Date.now(),source:{name:'secret.pdf',fingerprint:'a'.repeat(64)}}),aad);
  f.sqlite.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,revision,Date.now());
  return {token,revision,fields};
 };
 let capture=await make();
 const review=async(token:string,version:string|null=null)=>f.op(a,{operation:'review-capture',token,version,readVersion:f.read.version});
 assert.equal((await f.op(b,{operation:'review-capture',token:capture.token,version:null,readVersion:f.read.version})).status,409);
 assert.equal((await f.op(a,{operation:'review-capture',token:capture.token,version:null,readVersion:f.read.version,fields:{}})).status,400);
 let p=await review(capture.token);assert.equal(p.status,200);assert.equal(p.data.source,'capture');assert.equal(f.inserts.length,0);
 f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(crypto.randomUUID(),key);
 assert.equal((await f.op(a,{operation:'authorize',version:p.data.version})).status,409);assert.equal(f.inserts.length,0);
 capture=await make();p=await review(capture.token,p.data.version);assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);let ready=await f.state();
 f.atExactRead(async()=>{f.sqlite.prepare('UPDATE keys SET value=? WHERE key=?').run(crypto.randomUUID(),key);});
 let result=await f.op(a,{operation:'create',version:ready.version});assert.equal(result.data.phase,'verified');assert.equal(f.inserts.length,1);
 assert.equal(f.inserts[0].body.summary,'Captured event');assert.equal((f.inserts[0].body.start as {dateTime:string}).dateTime,year+'-06-15T14:00:00.000Z');
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-google-event:*'").all()),/secret.pdf|Captured event/);
 capture=await make(true);p=await review(capture.token,result.data.version);assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);ready=await f.state();
 result=await f.op(a,{operation:'create',version:ready.version});assert.equal(result.data.phase,'verified');
 assert.deepEqual(f.inserts[1].body.start,{date:year+'-06-15'});assert.deepEqual(f.inserts[1].body.end,{date:year+'-06-16'});
 assert.equal(f.inserts[1].body.attendees,undefined);assert.deepEqual(f.inserts[1].body.reminders,{useDefault:false});
 const firstId=f.inserts[0].body.id;capture=await make();p=await review(capture.token,result.data.version);assert.equal(p.status,200);
 assert.equal((await f.request(a,await f.auth(p.data.version))).status,303);ready=await f.state();
 result=await f.op(a,{operation:'create',version:ready.version});assert.equal(result.data.phase,'verified');assert.equal(f.inserts[2].body.id,firstId);
});

test('cancellation is a separately reviewed, exact, account-bound action with a tombstone receipt',async t=>{
 const f=await fixture(t),ready=await f.ready();
 const created=await f.op(a,{operation:'create',version:ready.version});assert.equal(created.status,200);assert.equal(created.data.phase,'verified');
 const eventId=created.data.eventId!;const eventKey=sub+'/'+eventId,existing=f.providerEvents.get(eventKey);assert.ok(existing);
 f.providerEvents.set(eventKey,{...existing,organizer:{self:true},attendees:[],attendeesOmitted:false});
 const state=await f.state() as unknown as Record<string,unknown>;assert.equal(state.phase,'verified');assert.equal(state.canCancel,true);
 const deletes:Array<{sub:string;id:string;etag:string|null;sendUpdates:string|null;body:unknown}> = [];
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.hostname==='www.googleapis.com'&&url.pathname===`/calendar/v3/calendars/primary/events/${eventId}`&&init?.method==='DELETE'){
   const headers=new Headers(init.headers),current=f.providerEvents.get(eventKey);
   deletes.push({sub,id:eventId,etag:headers.get('If-Match'),sendUpdates:url.searchParams.get('sendUpdates'),body:init.body??null});
   if(!current||headers.get('If-Match')!==current.etag)return Response.json({error:{code:412}},{status:412});
   f.providerEvents.set(eventKey,{...current,status:'cancelled',etag:'"fixture-cancelled"'});
   return new Response(null,{status:204});
  }
  return originalFetch(input,init);
 };
 try{
  const review=await f.op(a,{operation:'reviewCancel',readVersion:f.read.version,version:state.version});
  assert.equal(review.status,200);assert.equal(review.data.phase,'review');assert.equal((review.data as unknown as Record<string,unknown>).cancellation,true);
  assert.equal(deletes.length,0);
  const peer=await f.op(b,{operation:'reviewCancel',readVersion:f.read.version,version:review.data.version});assert.notEqual(peer.status,200);
  const swapped=await f.op(a,{operation:'move',version:review.data.version});assert.notEqual(swapped.status,200);assert.equal(deletes.length,0);
  const auth=await f.auth(review.data.version);assert.equal((await f.request(a,auth)).status,303);
  const authorized=await f.state() as unknown as Record<string,unknown>;assert.equal(authorized.phase,'ready');assert.equal(authorized.cancellation,true);assert.equal(deletes.length,0);
  assert.notEqual((await f.op(a,{operation:'cancel',version:review.data.version})).status,200);assert.equal(deletes.length,0);
  const cancelled=await f.op(a,{operation:'cancel',version:String(authorized.version)});
  assert.equal(cancelled.status,200);assert.equal(cancelled.data.phase,'cancelled');
  assert.equal(cancelled.data.eventId,eventId);assert.equal(typeof (cancelled.data as unknown as Record<string,unknown>).verifiedAt,'number');
  assert.deepEqual(deletes,[{sub,id:eventId,etag:existing.etag,sendUpdates:'none',body:null}]);
  assert.equal((f.providerEvents.get(eventKey) as Record<string,unknown>).status,'cancelled');
  assert.notEqual((await f.op(a,{operation:'cancel',version:String(authorized.version)})).status,200);assert.equal(deletes.length,1);
  assert.equal((await f.state(b)).phase,'empty');
 }finally{globalThis.fetch=originalFetch;}
});

test('cancellation discard restores the verified event and a changed ETag blocks deletion',async t=>{
 const f=await fixture(t),ready=await f.ready();const created=await f.op(a,{operation:'create',version:ready.version});
 assert.equal(created.data.phase,'verified');const eventId=created.data.eventId!,eventKey=sub+'/'+eventId,existing=f.providerEvents.get(eventKey);assert.ok(existing);
 f.providerEvents.set(eventKey,{...existing,organizer:{self:true},attendees:[],attendeesOmitted:false});
 const deletes:string[]=[],originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.hostname==='www.googleapis.com'&&url.pathname===`/calendar/v3/calendars/primary/events/${eventId}`&&init?.method==='DELETE'){deletes.push(eventId);return new Response(null,{status:204});}
  return originalFetch(input,init);
 };
 try{
  let state=await f.state() as unknown as Record<string,unknown>;
  const first=await f.op(a,{operation:'reviewCancel',readVersion:f.read.version,version:state.version});assert.equal(first.status,200);
  const discarded=await f.op(a,{operation:'discard',version:first.data.version});assert.equal(discarded.status,200);assert.equal(discarded.data.phase,'verified');
  state=await f.state() as unknown as Record<string,unknown>;assert.equal(state.canCancel,true);assert.equal(deletes.length,0);
  const second=await f.op(a,{operation:'reviewCancel',readVersion:f.read.version,version:state.version});assert.equal(second.status,200);
  const auth=await f.auth(second.data.version);assert.equal((await f.request(a,auth)).status,303);
  const approved=await f.state() as unknown as Record<string,unknown>;
  f.providerEvents.set(eventKey,{...(f.providerEvents.get(eventKey) as Record<string,unknown>),etag:'"changed-in-Google"'});
  const stale=await f.op(a,{operation:'cancel',version:String(approved.version)});
  assert.equal(stale.status,409);const rejected=await f.state() as unknown as Record<string,unknown>;
  assert.equal(rejected.phase,'rejected');assert.equal(rejected.cancellation,true);
  assert.equal(deletes.length,0);assert.equal((f.providerEvents.get(eventKey) as Record<string,unknown>).status,'confirmed');
 }finally{globalThis.fetch=originalFetch;}
});

test('lost cancellation acknowledgement uses GET-only recovery; 404 and wrong-ID reads are not receipts',async t=>{
 const f=await fixture(t),ready=await f.ready();const created=await f.op(a,{operation:'create',version:ready.version});
 assert.equal(created.data.phase,'verified');const eventId=created.data.eventId!,eventKey=sub+'/'+eventId,existing=f.providerEvents.get(eventKey);assert.ok(existing);
 f.providerEvents.set(eventKey,{...existing,organizer:{self:true},attendees:[],attendeesOmitted:false});
 const deletes:string[]=[],originalFetch=globalThis.fetch;let loseAck=true,hideCancellationReads=false;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.hostname==='www.googleapis.com'&&url.pathname===`/calendar/v3/calendars/primary/events/${eventId}`&&(!init?.method||init.method==='GET')&&hideCancellationReads)
   return Response.json({error:{code:404}},{status:404});
  if(url.hostname==='www.googleapis.com'&&url.pathname===`/calendar/v3/calendars/primary/events/${eventId}`&&init?.method==='DELETE'){
   const current=f.providerEvents.get(eventKey) as Record<string,unknown>;deletes.push(eventId);
   assert.equal(new Headers(init.headers).get('If-Match'),current.etag);assert.equal(url.searchParams.get('sendUpdates'),'none');
   f.providerEvents.set(eventKey,{...current,status:'cancelled',etag:'"fixture-cancelled"'});
   hideCancellationReads=true;
   if(loseAck){loseAck=false;throw new Error('Synthetic cancellation acknowledgement lost');}
   return new Response(null,{status:204});
  }
  return originalFetch(input,init);
 };
 try{
  const state=await f.state() as unknown as Record<string,unknown>;
  const review=await f.op(a,{operation:'reviewCancel',readVersion:f.read.version,version:state.version});assert.equal(review.status,200);
  const auth=await f.auth(review.data.version);assert.equal((await f.request(a,auth)).status,303);
  const approved=await f.state() as unknown as Record<string,unknown>;
  const pending=await f.op(a,{operation:'cancel',version:String(approved.version)});assert.equal(pending.status,200);assert.equal(pending.data.phase,'checking');
  assert.equal(deletes.length,1);
  assert.notEqual((await f.op(a,{operation:'cancel',version:String(pending.data.version)})).status,200);assert.equal(deletes.length,1);
  const absent=await f.op(a,{operation:'check',version:pending.data.version});assert.equal(absent.status,200);assert.equal(absent.data.phase,'checking');assert.equal(deletes.length,1);
  hideCancellationReads=false;
  const tombstone=f.providerEvents.get(eventKey) as Record<string,unknown>;f.providerEvents.set(eventKey,{...tombstone,id:'another-event-id'});
  const wrongId=await f.op(a,{operation:'check',version:pending.data.version});assert.equal(wrongId.data.phase,'checking');assert.equal(deletes.length,1);
  f.providerEvents.set(eventKey,tombstone);
  const checked=await f.op(a,{operation:'check',version:(await f.state() as unknown as Record<string,unknown>).version});
  assert.equal(checked.status,200);assert.equal(checked.data.phase,'cancelled');assert.equal(checked.data.eventId,eventId);
  assert.equal(deletes.length,1);assert.equal((await f.state(b)).phase,'empty');
 }finally{globalThis.fetch=originalFetch;}
});

for(const status of [302,307,308])test('historical Calendar redirect receipt stays unverified for '+status,async t=>{
 const f=await fixture(t),ready=await f.ready(),provider=globalThis.fetch;
 const transport:{method:string;policy:RequestRedirect|undefined}[]=[];
 let redirected=true;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(!url.pathname.startsWith('/calendar/v3/calendars/primary/events'))return provider(input,init);
  transport.push({method:init?.method??'GET',policy:init?.redirect});
  const response=await provider(input,init);
  return redirected?new Response(response.body,{status,headers:{location:'https://calendar-fixture.example.invalid/unverified'}}):response;
 };
 const attempted=await f.op(a,{operation:'create',version:ready.version});
 assert.equal(attempted.status,200);assert.equal(attempted.data.phase,'checking');
 assert.equal(attempted.data.eventId,undefined);
 assert.deepEqual(transport,[{method:'POST',policy:'manual'},{method:'GET',policy:'manual'}]);
 assert.equal(f.inserts.length,1);
 assert.equal((await f.op(a,{operation:'create',version:ready.version})).status,409);
 assert.equal(transport.length,2);
 redirected=false;
 const waiting=await f.state(),verified=await f.op(a,{operation:'check',version:waiting.version});
 assert.equal(verified.data.phase,'verified');assert.equal(verified.data.eventId,f.inserts[0].body.id);
 assert.equal(f.inserts.length,1);
 assert.deepEqual(transport[2],{method:'GET',policy:'manual'});
});
