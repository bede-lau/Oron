import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {Log,LogLevel,Miniflare} from 'miniflare';

// Run from site/ after build. All Google traffic is intercepted by this fixture.
const base='/api/student-workspace';
const origin='https://student-google-fixture.chatgpt.site';
const a='student-a',b='student-b';
const lanes={
 calendar:{path:base+'/google-calendar',env:'STUDENT_GOOGLE_',project:'771122',scope:'calendar.events.owned.readonly'},
 gmail:{path:base+'/gmail',env:'STUDENT_GMAIL_',project:'661144',scope:'gmail.metadata'},
 contacts:{path:base+'/contacts',env:'STUDENT_CONTACTS_',project:'550011',scope:'contacts.readonly'},
 event:{path:base+'/google-event',env:'STUDENT_GOOGLE_WRITE_',project:'881133',scope:'calendar.events.owned'},
};
const client=lane=>lane.project+'-fixture.apps.googleusercontent.com';
const secret=lane=>'synthetic-client-secret-'+lane.project;
const grants=lane=>'openid https://www.googleapis.com/auth/'+lane.scope;
const redirect=body=>Response.json(body,{status:302,headers:{Location:'https://fixture-redirect.invalid/'}});
const tokenUrl='https://oauth2.googleapis.com/token';
const certsUrl='https://www.googleapis.com/oauth2/v3/certs';
const userInfo='https://openidconnect.googleapis.com/v1/userinfo';
const collection='/calendar/v3/calendars/primary/events';
const inbox='/gmail/v1/users/me/messages';
const fixtureName='Ali Fixture';

async function setup(t,{study=false}={}){
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==cfg.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const {publicKey,privateKey}=await generateKeyPair('RS256');
 const jwk={...await exportJWK(publicKey),kid:'compiled-fixture-key',alg:'RS256',use:'sig'};
 const roster=JSON.stringify([a,b]),flows=new Map(),tokens=new Map(),events=new Map(),calls=[],unexpected=[];
 const blocked=new Set(),changedInbox=new Set(),archivedInbox=new Set();
 const received=String(Date.now());
 let calendarGate;
 const bindings={SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,15).toString('base64'),
  STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_GOOGLE_CALENDAR_PARTICIPANTS:roster,
  STUDENT_GOOGLE_EVENT_PARTICIPANTS:roster,STUDENT_GMAIL_PARTICIPANTS:roster,STUDENT_CONTACTS_PARTICIPANTS:roster,
  OWNER_GOOGLE_PROJECT_NUMBER:'991133'};
 if(study)bindings.STUDENT_STUDY_GOAL_PARTICIPANTS=roster;
 for(const lane of Object.values(lanes))Object.assign(bindings,{
  [lane.env+'PROJECT_NUMBER']:lane.project,[lane.env+'CLIENT_ID']:client(lane),[lane.env+'CLIENT_SECRET']:secret(lane),
 });
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),bindings,
  async outboundService(request){
   const url=new URL(request.url),auth=request.headers.get('authorization');
   const identity=tokens.get(auth);
   if(url.href===certsUrl){
    calls.push('certs');
    assert.equal(auth,null);
    return blocked.has('certs')?redirect({keys:[jwk]}):Response.json({keys:[jwk]});
   }
   if(url.href===tokenUrl){
    calls.push('exchange');
    assert.equal(request.method,'POST');
    assert.equal(auth,null);
    const form=new URLSearchParams(await request.text()),flow=flows.get(form.get('code'));
    assert.ok(flow);
    const {lane,nonce,challenge,sub}=flow;
    const computed=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(form.get('code_verifier')))).toString('base64url');
    assert.equal(computed,challenge);
    assert.equal(form.get('grant_type'),'authorization_code');
    assert.equal(form.get('client_id'),client(lane));
    assert.equal(form.get('client_secret'),secret(lane));
    assert.equal(form.get('redirect_uri'),origin+lane.path+'/callback');
    if(blocked.has('exchange'))return redirect({error:'invalid_grant'});
    const access='fixture-access-'+crypto.randomUUID();
    tokens.set('Bearer '+access,flow);
    const now=Math.floor(Date.now()/1000);
    const id=await new SignJWT({nonce}).setProtectedHeader({alg:'RS256',kid:jwk.kid}).setIssuer('https://accounts.google.com')
     .setAudience(client(lane)).setSubject(sub).setIssuedAt(now).setExpirationTime(now+300).sign(privateKey);
    return Response.json({access_token:access,token_type:'Bearer',expires_in:3600,id_token:id,scope:grants(lane),
     ...(lane===lanes.event?{}:{refresh_token:'fixture-refresh-'+crypto.randomUUID()})});
   }
   if(url.href===userInfo&&identity){
    calls.push('identity');
    return Response.json({sub:identity.sub});
   }
   if(url.origin==='https://www.googleapis.com'&&url.pathname===collection&&request.method==='POST'&&identity?.lane===lanes.event){
    calls.push('create');
    const body=await request.json();
    assert.equal(body.visibility,'private');
    assert.deepEqual(body.reminders,{useDefault:false});
    assert.equal(body.attendees,undefined);
    assert.equal(events.has(body.id),false);
    events.set(body.id,{...body,status:'confirmed'});
    return blocked.has('create')?redirect({id:body.id,error:{code:403}}):Response.json({id:body.id});
   }
   if(url.origin==='https://www.googleapis.com'&&identity?.lane===lanes.calendar&&request.method==='GET'){
    if(url.pathname===collection){
     calls.push('calendar');
     if(calendarGate){const current=calendarGate;calendarGate=undefined;current.markStarted();await current.response;}
     const {searchParams:q}=url;
     assert.equal(q.get('maxResults'),'50');
     assert.doesNotMatch(q.get('fields'),/attendees|description/);
     const item={summary:'Seminar '+identity.actor,start:{dateTime:q.get('timeMin')},end:{dateTime:q.get('timeMax')},
      status:'confirmed',description:'fixture detail excluded'};
     return blocked.has('calendar')?redirect({items:[item]}):Response.json({items:[item],...(blocked.has('partial-agenda')?{nextPageToken:'fixture-more'}:{})});
    }
    if(url.pathname.startsWith(collection+'/')){
     calls.push('readback');
     const found=events.get(url.pathname.slice(collection.length+1));
     if(blocked.has('readback'))return redirect(found);
     return found?Response.json(found):Response.json({error:{code:404}},{status:404});
    }
   }
   if(url.origin==='https://gmail.googleapis.com'&&identity?.lane===lanes.gmail&&request.method==='GET'){
    calls.push('gmail');
    if(url.pathname===inbox){
     assert.equal(url.searchParams.get('labelIds'),'INBOX');
     return blocked.has('gmail')?redirect({messages:[]}):Response.json({messages:[{id:'fixture-header'}]});
    }
    assert.equal(url.pathname,inbox+'/fixture-header');
    assert.equal(url.searchParams.get('format'),'metadata');
    return Response.json({id:'fixture-header',labelIds:archivedInbox.has(identity.actor)?[]:['INBOX'],internalDate:received,
     payload:{headers:[{name:'Subject',value:(changedInbox.has(identity.actor)?'Updated header ':'Header ')+identity.actor},{name:'From',value:'example@example.invalid'}],body:{data:'fixture mail body excluded'}}});
   }
   if(url.origin==='https://people.googleapis.com'&&url.pathname==='/v1/people:searchContacts'&&identity?.lane===lanes.contacts&&request.method==='GET'){
    calls.push('contacts');
    assert.equal(url.searchParams.get('sources'),'READ_SOURCE_TYPE_CONTACT');
    assert.equal(url.searchParams.get('readMask'),'names');
    if(blocked.has('contacts'))return redirect({results:[]});
    if(!url.searchParams.get('query'))return Response.json({});
    return Response.json({results:[{person:{resourceName:'people/fixture',names:[{metadata:{source:{type:'CONTACT'}},displayName:fixtureName}]}}]});
   }
   unexpected.push({host:url.host,path:url.pathname,hasCredential:!!auth});
   throw new Error('Unexpected fixture provider request');
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner','fixture-owner',Date.now()).run();
 async function request(actor,path,body,expected=200){
  const res=await worker.dispatchFetch(origin+path,{method:body?'POST':'GET',redirect:'manual',
   headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'},
   ...(body?{body:JSON.stringify(body)}:{})});
  assert.match(res.headers.get('cache-control')||'',/no-store/);
  if(expected===303){
   assert.equal(res.status,expected);
   assert.match(res.headers.get('location')||'',/^\/#student-/);
   return;
  }
  const data=await res.json();
  assert.equal(res.status,expected,JSON.stringify({status:res.status,error:data.error}));
  return data;
 }
 function callback(actor,lane,authUrl){
  const auth=new URL(authUrl),q=auth.searchParams;
  assert.equal(auth.origin,'https://accounts.google.com');
  assert.equal(q.get('scope'),grants(lane));
  assert.equal(q.get('code_challenge_method'),'S256');
  assert.equal(q.get('include_granted_scopes'),'false');
  const code=crypto.randomUUID();
  flows.set(code,{lane,actor,challenge:q.get('code_challenge'),nonce:q.get('nonce'),sub:actor+'-synthetic-subject'});
  return lane.path+'/callback?'+new URLSearchParams({state:q.get('state'),code});
 }
 async function start(actor,lane){
  const result=await request(actor,lane.path,{operation:'start'});
  return callback(actor,lane,result.url);
 }
 async function connect(actor,lane){
  await request(actor,await start(actor,lane),undefined,303);
  const review=await request(actor,lane.path);
  assert.equal(review.phase,'review');
  const ready=await request(actor,lane.path,{operation:'confirm',version:review.version});
  assert.equal(ready.phase,'connected');
  return ready.version;
 }
 function holdCalendarRead(){
  const started=Promise.withResolvers(),response=Promise.withResolvers();
  calendarGate={markStarted:started.resolve,response:response.promise};
  t.after(response.resolve);
  return {started:started.promise,release:response.resolve};
 }
 return {request,start,connect,callback,blocked,calls,unexpected,db,events,changedInbox,archivedInbox,holdCalendarRead};
}

test('compiled explicit private brief includes current Calendar evidence and survives provider failure',{timeout:45_000},async t=>{
 const f=await setup(t,{study:true}),path=base+'/day',calendarPath=lanes.calendar.path;
 const link=await f.connect(a,lanes.calendar);
 await f.connect(b,lanes.calendar);
 const reminder='return the lab notebook';
 const draft=await f.request(a,path,{text:'Remind me to '+reminder+' tomorrow at 16:00 UTC',timeZone:'UTC'});
 assert.equal(draft.stage,'review');
 assert.equal((await f.request(a,path,{text:'confirm reminder',version:draft.version})).stage,'saved');
 const calls=()=>f.calls.filter(x=>x==='calendar').length;
 const before=calls(),ordinary=await f.request(a,path+'?day=tomorrow&zone=UTC');
 assert.equal(ordinary.items.length,1);
 assert.equal(ordinary.googleCalendar,undefined);
 assert.equal(calls(),before);
 const input={operation:'calendar-brief',day:'tomorrow',zone:'UTC',expectedDate:ordinary.date};
 f.blocked.add('partial-agenda');
 const left=await f.request(a,path,input);
 assert.equal(left.googleCalendar.state,'checked');
 assert.equal(left.googleCalendar.partial,true);
 assert.ok(Number.isFinite(left.googleCalendar.checkedAt));
 assert.deepEqual(left.googleCalendar.events,[{title:'Seminar '+a,time:'00:00'}]);
 assert.equal(left.items[0].title,reminder);
 assert.doesNotMatch(JSON.stringify(left),/fixture detail excluded/);
 f.blocked.delete('partial-agenda');
 const right=await f.request(b,path,input);
 assert.deepEqual(right.items,[]);
 assert.deepEqual(right.googleCalendar.events,[{title:'Seminar '+b,time:'00:00'}]);
 assert.equal(right.googleCalendar.partial,false);

 const beforeStale=calls();
 await f.request(a,path,{...input,expectedDate:'2020-01-01'},409);
 assert.equal(calls(),beforeStale);
 f.blocked.add('calendar');
 const failed=await f.request(a,path,input);
 assert.deepEqual(failed.googleCalendar,{state:'unavailable'});
 assert.equal(failed.items[0].title,reminder);
 f.blocked.delete('calendar');
 const pending=f.holdCalendarRead(),inFlight=f.request(a,path,input);
 await Promise.race([pending.started,inFlight.then(()=>assert.fail('Calendar request did not reach the provider'))]);
 try{await f.request(a,calendarPath,{operation:'disconnect',version:link});}finally{pending.release();}
 const retired=await inFlight;
 assert.ok(['disconnected','unavailable'].includes(retired.googleCalendar.state));
 assert.equal(retired.googleCalendar.events,undefined);
 assert.equal(retired.items[0].title,reminder);
 const disconnected=await f.request(a,path,input);
 assert.deepEqual(disconnected.googleCalendar,{state:'disconnected'});
 assert.equal(calls(),beforeStale+2);
 assert.deepEqual(f.unexpected,[]);
});

test('compiled student reply drafts save and reopen privately without any mailbox write',{timeout:45_000},async t=>{
 const f=await setup(t),path=lanes.gmail.path;
 const versionA=await f.connect(a,lanes.gmail),versionB=await f.connect(b,lanes.gmail);
 const action=(actor,operation,fields={},expected=200)=>f.request(actor,path,{operation,version:actor===a?versionA:versionB,...fields},expected);
 const pick=async actor=>(await action(actor,'read',{mode:'recent'})).headers[0].draftSelection;
 const apply=(actor,token,expected)=>action(actor,'confirmReplyDraft',{token,confirmed:true},expected);
 const review=(actor,selection,body,expected)=>action(actor,'reviewReplyDraft',{selection,body},expected);
 const open=(actor,selection,expected)=>action(actor,'openReplyDraft',{selection},expected);
 const original='Thanks for checking.\n\n  I can bring the revised notes.';
 const second='Could we use the original time? <fixture-tag>';
 const savedRows=()=>f.db.prepare("SELECT data FROM records WHERE kind='student-gmail-reply-draft'").all();
 const selectionA=await pick(a),selectionB=await pick(b);
 assert.equal(typeof selectionA,'string');
 assert.equal(typeof selectionB,'string');
 assert.notEqual(selectionA,selectionB);
 assert.deepEqual(await open(a,selectionA),{body:null});
 await open(b,selectionA,409);
 const superseded=await review(a,selectionA,'First pass');
 assert.equal(superseded.header.subject,'Header '+a);
 const pending=await review(a,selectionA,original);
 assert.equal(pending.body,original);
 assert.equal((await savedRows()).results.length,0);
 await apply(a,superseded.token,409);
 await apply(b,pending.token,409);
 const written=await Promise.all([apply(a,pending.token),apply(a,pending.token)]);
 assert.deepEqual(written,[{saved:true,body:original},{saved:true,body:original}]);
 assert.deepEqual(await open(a,await pick(a)),{body:original});
 assert.deepEqual(await open(b,selectionB),{body:null});

 const edit=await review(a,selectionA,second);
 assert.equal(edit.body,second);
 assert.deepEqual(await action(a,'cancelReplyDraft',{token:edit.token}),{cancelled:true});
 assert.deepEqual(await action(a,'cancelReplyDraft',{token:edit.token}),{cancelled:true});
 await apply(a,edit.token,409);
 assert.deepEqual(await open(a,await pick(a)),{body:original});
 const changed=await review(a,selectionA,second);
 f.changedInbox.add(a);
 await apply(a,changed.token,409);
 assert.deepEqual(await open(a,await pick(a)),{body:null});
 f.changedInbox.delete(a);
 const archived=await review(a,selectionA,second);
 f.archivedInbox.add(a);
 await apply(a,archived.token,409);
 f.archivedInbox.delete(a);
 assert.deepEqual(await open(a,await pick(a)),{body:original});

 const records=await savedRows();
 assert.equal(records.results.length,1);
 assert.doesNotMatch(JSON.stringify(records.results),/bring the revised notes|fixture-tag|example@example\.invalid/);
 assert.deepEqual(f.unexpected,[]);
 assert.ok(f.calls.includes('gmail'));
});

test('compiled Google consent, private reads and independently verified calendar mutation',{timeout:45_000},async t=>{
 const f=await setup(t);
 const denied=await f.start(b,lanes.calendar);
 await f.request(a,denied,undefined,409);
 assert.deepEqual(f.calls,[]);
 f.blocked.add('exchange');
 await f.request(b,denied,undefined,502);
 assert.equal((await f.request(b,lanes.calendar.path)).phase,'disconnected');
 f.blocked.clear();
 f.blocked.add('certs');
 await f.request(b,await f.start(b,lanes.calendar),undefined,409);
 assert.equal((await f.request(b,lanes.calendar.path)).phase,'disconnected');
 f.blocked.clear();
 const calendar=await f.connect(a,lanes.calendar);
 const gmail=await f.connect(b,lanes.gmail);
 const contacts=await f.connect(a,lanes.contacts);
 const reads=[
  [a,lanes.calendar,{operation:'read',version:calendar,day:'today',zone:'Europe/London'},/Seminar student-a/],
  [b,lanes.gmail,{operation:'read',version:gmail,mode:'recent'},/Header student-b/],
  [a,lanes.contacts,{operation:'search',version:contacts,name:fixtureName},/Ali Fixture/],
 ];
 for(const [actor,lane,input,expected] of reads){
  const data=JSON.stringify(await f.request(actor,lane.path,input));
  assert.match(data,expected);
  assert.doesNotMatch(data,/fixture-access|fixture detail excluded|fixture mail body excluded/);
 }
 for(const [actor,lane,input] of reads){
  const key=Object.keys(lanes).find(name=>lanes[name]===lane);
  f.blocked.add(key);
  await f.request(actor,lane.path,input,502);
  assert.equal((await f.request(actor,lane.path)).version,input.version);
  f.blocked.delete(key);
 }
 await f.request(b,lanes.calendar.path,reads[0][2],409);

 const year=new Date().getUTCFullYear()+1;
 const fields={title:'Reviewed seminar',start:year+'-06-15T15:00',end:year+'-06-15T16:15',zone:'Europe/London',location:'Fixture Library'};
 const review=await f.request(a,lanes.event.path,{operation:'review',version:null,readVersion:calendar,fields});
 const auth=await f.request(a,lanes.event.path,{operation:'authorize',version:review.version});
 await f.request(a,f.callback(a,lanes.event,auth.url),undefined,303);
 const ready=await f.request(a,lanes.event.path);
 assert.equal(ready.phase,'ready');
 assert.equal(f.events.size,0);
 f.blocked.add('create');f.blocked.add('readback');
 const waiting=await f.request(a,lanes.event.path,{operation:'create',version:ready.version});
 assert.equal(waiting.phase,'checking');
 assert.equal(f.events.size,1);
 await f.request(a,lanes.event.path,{operation:'create',version:ready.version},409);
 await f.request(b,lanes.event.path,{operation:'check',version:waiting.version},409);
 assert.equal((await f.request(a,lanes.event.path,{operation:'check',version:waiting.version})).phase,'checking');
 f.blocked.delete('readback');
 const verified=await f.request(a,lanes.event.path,{operation:'check',version:waiting.version});
 assert.equal(verified.phase,'verified');
 assert.equal(f.events.get(verified.eventId).summary,fields.title);
 assert.equal(f.calls.filter(value=>value==='create').length,1);
 assert.equal((await f.request(b,lanes.event.path)).phase,'empty');
 assert.deepEqual(f.unexpected,[]);
 const persisted=JSON.stringify((await f.db.prepare('SELECT value FROM keys').all()).results);
 assert.doesNotMatch(persisted,/fixture-access-|fixture-refresh-|Reviewed seminar|fixture mail body excluded/);
});
