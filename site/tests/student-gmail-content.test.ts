import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi,contentApi} from './student-google-calendar-fixture.ts';
const actor='student-a',sub='fixture-a-111111';
async function setup(t:import('node:test').TestContext){
 const f=googleFixture();f.enableMail();f.enableContent();f.allowGoals(['student-a','student-b']);t.after(f.close);
 const post=(api:string,body:object,who=actor)=>f.request(who,api,'POST',body);
 const status=async(api:string)=>await (await f.request(actor,api)).json() as {phase:string;version:string};
 const review=async(api:string,account:string)=>{
  const started=await post(api,{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json() as {url:string}).url);
  assert.equal(auth.searchParams.get('scope'),api===mailApi?'openid https://www.googleapis.com/auth/gmail.metadata':'openid https://www.googleapis.com/auth/gmail.readonly');
  assert.equal((await f.request(actor,f.approvalPath(auth,account))).status,303);
  return (await status(api)).version;
 };
 const mv=await review(mailApi,sub);assert.equal((await post(mailApi,{operation:'confirm',version:mv})).status,200);
 const metadataVersion=(await status(mailApi)).version;
 const selected=await (await post(mailApi,{operation:'read',version:metadataVersion,mode:'subject',subject:'Review <b>notes</b>'})).json() as {headers:{contentSelection:string;selection:string}[]};
 const selection=selected.headers[0].contentSelection,studySelection=selected.headers[0].selection;assert.ok(selection);assert.ok(studySelection);
 return {...f,post,status,review,metadataVersion,selection,studySelection};
}
test('separate content consent reads only selected message without persistence',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);
 assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version;
 const body={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 assert.equal((await f.post(contentApi,{...body,consent:false})).status,400);assert.equal(f.contentCalls.length,0);
 assert.equal((await f.post(contentApi,body,'student-b')).status,409);assert.equal(f.contentCalls.length,0);
 const response=await f.post(contentApi,body);assert.equal(response.status,200);
 const value=await response.json() as {header:{subject:string};body:string;checkedAt:number};
 assert.equal(value.header.subject,'Review <b>notes</b>');assert.equal(value.body,'Private message for '+sub+'\nKeep <b>this literal</b>.');assert.ok(value.checkedAt);
 assert.equal(f.contentCalls.length,1);assert.match(f.contentCalls[0],/\/m0\?/);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all()),/Private message|Keep <b>this literal/);
 assert.equal((await f.post(contentApi,{operation:'disconnect',version})).status,200);
 assert.equal((await f.post(contentApi,body)).status,409);
 assert.equal((await f.post(mailApi,{operation:'read',version:f.metadataVersion,mode:'recent'})).status,200);
});
test('mismatched Google account cannot confirm content access',async t=>{
 const f=await setup(t),review=await f.review(contentApi,'different-account');
 assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,409);
 assert.equal(f.contentCalls.length,0);
});
test('provider redirect and revocation during read discard content',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version,body={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 f.atContentRead(async()=>new Response(null,{status:302,headers:{Location:'https://example.test/'}}));assert.equal((await f.post(contentApi,body)).status,502);
 f.atContentRead(async()=>{assert.equal((await f.post(contentApi,{operation:'disconnect',version})).status,200);});
 const response=await f.post(contentApi,body);assert.equal(response.status,409);assert.doesNotMatch(await response.text(),/Private message/);
});
test('only bounded inline plain text from the exact current header is returned',async t=>{
 const f=await setup(t),review=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:review})).status,200);
 const version=(await f.status(contentApi)).version,request={operation:'readContent',version,metadataVersion:f.metadataVersion,selection:f.selection,consent:'read'};
 const mail=(payload:object,overrides:object={})=>Response.json({id:'m0',labelIds:['INBOX'],internalDate:String(Date.UTC(2026,10,25,8,0)),payload:{headers:[{name:'Subject',value:'Review <b>notes</b>'},{name:'From',value:sub+'@example.test'}],...payload},...overrides});
 const data=(text:string)=>Buffer.from(text).toString('base64url');
 f.atContentRead(async()=>mail({mimeType:'multipart/mixed',parts:[{mimeType:'text/plain',headers:[{name:'Content-Disposition',value:'attachment'}],body:{data:data('hidden attachment')}},{mimeType:'text/html',body:{data:data('<p>hidden HTML</p>')}},{mimeType:'text/plain',body:{data:data('safe plain')}}]}));
 const result=await f.post(contentApi,request);assert.equal(result.status,200);assert.equal((await result.json() as {body:string}).body,'safe plain');
 f.atContentRead(async()=>mail({mimeType:'text/html',body:{data:data('<p>HTML only</p>')}}));assert.equal((await f.post(contentApi,request)).status,422);
 f.atContentRead(async()=>mail({mimeType:'text/plain',body:{data:data('private')}},{labelIds:['TRASH']}));assert.equal((await f.post(contentApi,request)).status,409);
 f.atContentRead(async()=>mail({mimeType:'text/plain',body:{data:data('private')}},{internalDate:'1'}));assert.equal((await f.post(contentApi,request)).status,409);
 f.atContentRead(async()=>new Response('null',{headers:{'Content-Type':'application/json'}}));assert.equal((await f.post(contentApi,request)).status,502);
});

function selectedBody(text:string,from=sub+'@example.test'){
 const data=Buffer.from(text).toString('base64url');
 return Response.json({id:'m0',labelIds:['INBOX'],internalDate:String(Date.UTC(2026,10,25,8,0)),payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Review <b>notes</b>'},{name:'From',value:from}],body:{size:Buffer.byteLength(text),data}}});
}
async function commitmentSetup(t:import('node:test').TestContext,text='Maya asked me to share the seminar slides by tomorrow at 14:00'){
 const f=await setup(t);f.atContentRead(async()=>selectedBody(text));
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts'),{readStudentGmailContent}=await import('../lib/oron/student-gmail-content.ts');
 const contentReview=await f.review(contentApi,sub);assert.equal((await f.post(contentApi,{operation:'confirm',version:contentReview})).status,200);
 const version=(await f.status(contentApi)).version,workspace=await studentWorkspace(actor);assert.equal(workspace.mode,'student');
 const message=await readStudentGmailContent(workspace.grant,version,f.metadataVersion,f.selection,'read') as Awaited<ReturnType<typeof readStudentGmailContent>>&{commitmentProof?:string};
 assert.ok(message.commitmentProof);
 const {gmailBodyCommitment}=await import('../lib/oron/student-gmail-commitment.ts');
 return {...f,grant:workspace.grant,version,commitmentProof:message.commitmentProof!,gmailBodyCommitment};
}
test('selected body is reread for an editable private commitment and exact save is idempotent',async t=>{
 const f=await commitmentSetup(t),draft=await f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:f.commitmentProof,timeZone:'Europe/London'}) as {phase:string;header:{subject:string};fields:{task:string;person:string;personState:string;date:string;time:string;timeZone:string};draftToken:string};
 assert.equal(draft.phase,'draft');assert.equal(draft.header.subject,'Review <b>notes</b>');
 assert.equal(draft.fields.task,'share the seminar slides');assert.equal(draft.fields.person,'Maya');assert.equal(draft.fields.personState,'named');
 assert.equal(draft.fields.date,'2026-11-26');assert.equal(draft.fields.time,'14:00');assert.equal(draft.fields.timeZone,'Europe/London');
 const realNow=Date.now;Date.now=()=>Date.UTC(2026,10,25,8);t.after(()=>{Date.now=realNow;});
 const reviewed=await f.gmailBodyCommitment(f.grant,{operation:'reviewBodyCommitment',draftToken:draft.draftToken,fields:{task:draft.fields.task,person:draft.fields.person,personState:'named',date:draft.fields.date,time:draft.fields.time,timeZone:draft.fields.timeZone,followUp:null}}) as {phase:string;token:string;fields:{task:string;person:string|null}};
 assert.equal(reviewed.phase,'review');assert.deepEqual(reviewed.fields,{task:'share the seminar slides',person:'Maya',personState:'named',date:'2026-11-26',time:'14:00',timeZone:'Europe/London',followUp:null});
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
 const saved=await f.gmailBodyCommitment(f.grant,{operation:'confirmBodyCommitment',token:reviewed.token,approved:true}) as {phase:string;id:string;fields:{task:string;person:string|null}};
 assert.equal(saved.phase,'saved');assert.ok(saved.id);assert.equal(saved.fields.task,'share the seminar slides');assert.equal(saved.fields.person,'Maya');
 const retry=await f.gmailBodyCommitment(f.grant,{operation:'confirmBodyCommitment',token:reviewed.token,approved:true});assert.deepEqual(retry,saved);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='student-study-goal' AND id=?").get(f.grant.scope,saved.id)?.n,1);
 const records=JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all());assert.doesNotMatch(records,/Maya asked me to share the seminar slides/);
 const {studentStudyGoals}=await import('../lib/oron/student-study-goals.ts'),goals=await studentStudyGoals(f.grant);
 assert.equal(goals.length,1);assert.equal(goals[0].workspaceOnly,true);assert.equal(goals[0].hasGmailSource,true);assert.equal(goals[0].telegram,undefined);assert.equal(goals[0].commitment?.person,'Maya');
 assert.equal(f.contentCalls.length,4);
});
test('source correction, quote-only text and foreign draft proof cannot create a goal',async t=>{
 const f=await commitmentSetup(t),draft=await f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:f.commitmentProof,timeZone:'UTC'}) as {draftToken:string};
 const peer=await (await import('../lib/oron/student-workspace.ts')).studentWorkspace('student-b');assert.equal(peer.mode,'student');
 await assert.rejects(()=>f.gmailBodyCommitment(peer.grant,{operation:'reviewBodyCommitment',draftToken:draft.draftToken,fields:{task:'share slides',person:'',personState:'none',date:'2026-11-26',time:'14:00',timeZone:'UTC'}}),{status:409});
 f.atContentRead(async()=>selectedBody('A different message body by tomorrow at 14:00'));
 await assert.rejects(()=>f.gmailBodyCommitment(f.grant,{operation:'reviewBodyCommitment',draftToken:draft.draftToken,fields:{task:'share the seminar slides',person:'Maya',personState:'named',date:'2026-11-26',time:'14:00',timeZone:'UTC'}}),{status:409});
 f.atContentRead(async()=>selectedBody('> Maya asked me to share the seminar slides by tomorrow at 14:00'));
 const {readStudentGmailContent}=await import('../lib/oron/student-gmail-content.ts');
 const proof=await readStudentGmailContent(f.grant,f.version,f.metadataVersion,f.selection,'read') as Awaited<ReturnType<typeof readStudentGmailContent>>&{commitmentProof?:string};
 await assert.rejects(()=>f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:proof.commitmentProof,timeZone:'UTC'}),{status:422});
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0);
});
test('sender identity is never copied into the commitment person field',async t=>{
 const f=await commitmentSetup(t,'I can send the notes by tomorrow at 14:00');
 const draft=await f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:f.commitmentProof,timeZone:'UTC'}) as {fields:{person:string;personState:string}};
 assert.equal(draft.fields.person,'');assert.equal(draft.fields.personState,'unresolved');
});
test('a body changed after review cannot be saved',async t=>{
 const f=await commitmentSetup(t),draft=await f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:f.commitmentProof,timeZone:'Europe/London'}) as {fields:{task:string;person:string;date:string;time:string;timeZone:string};draftToken:string};
 const review=await f.gmailBodyCommitment(f.grant,{operation:'reviewBodyCommitment',draftToken:draft.draftToken,fields:{...draft.fields,personState:'named',date:'2027-01-10',time:'14:00',followUp:null}}) as {token:string};
 f.atContentRead(async()=>selectedBody('Maya asked me to share a different item by tomorrow at 14:00'));
 await assert.rejects(()=>f.gmailBodyCommitment(f.grant,{operation:'confirmBodyCommitment',token:review.token,approved:true}),{status:409});
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='student-study-goal'").get(f.grant.scope)?.n,0);
});
test('no-person choice is explicit and stores no sender or follow-up reminder',async t=>{
 const f=await commitmentSetup(t,'Please read chapter one by tomorrow at 14:00');
 const draft=await f.gmailBodyCommitment(f.grant,{operation:'draftBodyCommitment',commitmentProof:f.commitmentProof,timeZone:'UTC'}) as {fields:{task:string;person:string;personState:string;date:string;time:string;timeZone:string};draftToken:string};
 assert.equal(draft.fields.personState,'unresolved');assert.equal(draft.fields.person,'');
 const realNow=Date.now;Date.now=()=>Date.UTC(2026,10,25,8);t.after(()=>{Date.now=realNow;});
 const fields={...draft.fields,person:'',personState:'none' as const,followUp:null};
 const review=await f.gmailBodyCommitment(f.grant,{operation:'reviewBodyCommitment',draftToken:draft.draftToken,fields}) as {phase:string;token:string};assert.equal(review.phase,'review');
 const saved=await f.gmailBodyCommitment(f.grant,{operation:'confirmBodyCommitment',token:review.token,approved:true}) as {id:string;fields:{person:string;personState:string;followUp:null}};
 const goals=await (await import('../lib/oron/student-study-goals.ts')).studentStudyGoals(f.grant);
 assert.equal(saved.fields.person,'');assert.equal(saved.fields.personState,'none');assert.equal(saved.fields.followUp,null);
 assert.equal(goals[0].commitment?.person,null);assert.equal(goals[0].commitment?.followUp,null);assert.equal(goals[0].nextDueAt,null);
});

test('Gmail source proofs preserve their own signing purpose, grant and required claims',async t=>{
 const f=googleFixture();f.enableMail();f.enableContent();f.allowGoals([actor]);t.after(f.close);
 const capture='STUDENT_CALENDAR_CAPTURE_PARTICIPANTS';f.config[capture]=JSON.stringify([actor]);
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
 const current=await studentWorkspace(actor);assert.equal(current.mode,'student');
 const {grant}=current;
 const {seal}=await import('../lib/oron/store.ts');
 const {openStudentGmailCalendarProof,openStudentGmailCommitmentProof}=await import('../lib/oron/student-gmail-content.ts');
 const now=Date.UTC(2026,11,10,12),clock=Date.now;Date.now=()=>now;t.after(()=>{Date.now=clock;});
 const claims={generation:grant.generation,version:'body-v1',metadataVersion:'headers-v1',selection:'synthetic-source',digest:'synthetic-digest',expires:now+1};
 const calendarContext=JSON.stringify(['student-calendar-gmail-proof-v1',grant.scope,grant.generation]);
 const commitmentContext=JSON.stringify(['student-gmail-commitment-proof-v1',grant.scope,grant.generation]);
 const stale={status:409,message:'The selected Inbox message or connection changed. Read the Inbox again.'};
 const arms=[
  {purpose:'calendar',open:openStudentGmailCalendarProof,expected:claims,context:calendarContext,other:commitmentContext},
  {purpose:'commitment',open:openStudentGmailCommitmentProof,expected:{...claims,studySelection:'synthetic-study-selection'},context:commitmentContext,other:calendarContext},
 ];
 for(const {purpose,open,expected,context,other} of arms){
  const signed=(value:unknown,aad=context)=>seal(JSON.stringify(value),aad);
  const token=await signed(expected);
  assert.deepEqual(await open(grant,token),expected,purpose);
  const invalidValues=[null,42,[],{}, {...expected,expires:now}, {...expected,expires:String(now+1)},{...expected,generation:'different-generation'}];
  for(const key of ['version','metadataVersion','selection','digest',...(purpose==='commitment'?['studySelection']:[])]){
   invalidValues.push({...expected,[key]:false});
  }
  for(const value of invalidValues){
   const malformed=await signed(value);
   await assert.rejects(()=>open(grant,malformed),stale,purpose);
  }
  const wrongPurpose=await signed(expected,other),wrongScope=await signed(expected,context.replace(grant.scope,'different-scope'));
  for(const malformed of [null,'tampered','x'.repeat(10001),wrongPurpose,wrongScope]){
   await assert.rejects(()=>open(grant,malformed),stale,purpose);
  }
  if(purpose==='calendar')f.config[capture]='[]';
  else f.allowGoals([]);
  await assert.rejects(()=>open(grant,token),stale,purpose+' capability disabled');
  f.config[capture]=JSON.stringify([actor]);f.allowGoals([actor]);
  f.config.STUDENT_GMAIL_CONTENT_PARTICIPANTS='[]';
  await assert.rejects(()=>open(grant,token),stale,purpose+' content access disabled');
  f.enableContent();
 }
 assert.deepEqual(f.calls,[],'local token opening must make no provider calls');
});
