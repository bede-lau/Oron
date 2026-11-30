import test from 'node:test';
import assert from 'node:assert/strict';
import {googleFixture,mailApi,type GoogleOptions} from './student-google-calendar-fixture.ts';
import type {StudentGmailDayBrief} from '../lib/oron/student-gmail.ts';

function setup(){
 const f=googleFixture();f.enableMail();
 const op=(actor:string,body:object)=>f.request(actor,mailApi,'POST',body);
 const status=async(actor:string)=>(await (await f.request(actor,mailApi)).json()) as {phase:string;version:string};
 async function flow(actor:string,sub:string,opts:GoogleOptions={}){
  const response=await op(actor,{operation:'start'});assert.equal(response.status,200);
  const auth=new URL((await response.json() as {url:string}).url);
  assert.equal(auth.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.metadata');
  assert.equal(auth.searchParams.get('include_granted_scopes'),'false');assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
  return f.approvalPath(auth,sub,opts);
 }
 async function connect(actor:string,sub:string,opts:GoogleOptions={}){
  assert.equal((await f.request(actor,await flow(actor,sub,opts))).status,303);
  const review=await status(actor);assert.equal(review.phase,'review');
  assert.equal((await op(actor,{operation:'read',mode:'recent',version:review.version})).status,409);
  assert.equal((await op(actor,{operation:'confirm',version:review.version})).status,200);
  return (await status(actor)).version;
 }
 const read=(actor:string,version:string,subject?:string)=>op(actor,{operation:'read',version,...(subject===undefined?{mode:'recent'}:{mode:'subject',subject})});
 return {...f,mailOp:op,mailStatus:status,flow,mailConnect:connect,read};
}
const a='student-a',b='student-b',sa='fixture-a-111111',sb='fixture-b-222222';
test('bounded private header read, local exact subject and independently linked Calendar and Gmail accounts',async t=>{
 const f=setup();t.after(f.close);
 const cal=await f.connect(a,'other-calendar-account');
 const one=await f.mailConnect(a,sa);
 assert.equal((await f.request(b,await f.flow(b,sa))).status,409);
 const two=await f.mailConnect(b,sb);assert.equal(f.mailCalls.length,0);
 for(const who of [null,'outsider','private-owner'])assert.ok((await f.request(who,mailApi)).status>=400);
 assert.equal((await f.read(b,one)).status,409);
 const exact=await f.read(a,one,' rEVIEw <b>notes</b> ');
 assert.equal(exact.status,200);assert.equal(exact.headers.get('cache-control'),'no-store');
 const result=await exact.json() as {checked:number;skipped:number;more:boolean;headers:{from:string;subject:string}[]};
 assert.equal(result.checked,10);assert.equal(result.skipped,2);assert.equal(result.more,true);
 assert.equal(result.headers.length,1);assert.equal(result.headers[0].subject,'Review <b>notes</b>');assert.equal(result.headers[0].from,sa+'@example.test');
 assert.equal(f.mailCalls.length,13);assert.equal((await (await f.read(a,one,'Review')).json() as typeof result).headers.length,0);
 const unicode=await (await f.read(a,one,'RÉSUMÉ'.normalize('NFD'))).json() as typeof result;assert.equal(unicode.headers.length,1);assert.equal(unicode.headers[0].subject,'Résumé');
 const recent=await (await f.read(b,two)).text();assert.match(recent,/fixture-b-222222/);assert.doesNotMatch(recent,/fixture-a|private body|private snippet|payload|fixture-access/);
 const stored=JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all());assert.doesNotMatch(stored,/fixture-a-111111|fixture-b-222222|fixture-access-|fixture-refresh-|Review <b>|example.test/);
 assert.equal((await f.mailOp(a,{operation:'read',mode:'recent',version:one,q:'in:anywhere'})).status,400);
 assert.equal((await f.mailOp(a,{operation:'disconnect',version:one})).status,200);assert.equal((await f.status(a)).version,cal.version);
 assert.equal((await f.mailStatus(b)).version,two);assert.equal((await f.read(a,one)).status,409);
});

test('an explicit Your day Gmail check reads at most three scoped headers and preserves the independent day on failure',async t=>{
 const f=setup();t.after(f.close);f.allowGoals([a,b]);
 const day='/api/student-workspace/day',input={operation:'gmail-brief'};
 const check=async(actor:string,b:object=input)=>{
  const response=await f.request(actor,day,'POST',b);
  return {status:response.status,cache:response.headers.get('Cache-Control'),data:await response.json() as StudentGmailDayBrief};
 };
 f.config.STUDENT_GMAIL_PARTICIPANTS=JSON.stringify([a]);
 assert.deepEqual((await check(b)).data,{state:'not-enabled'});
 assert.deepEqual((await check(a)).data,{state:'disconnected'});
 assert.equal((await check(a,{...input,maxResults:100})).status,400);
 assert.equal((await f.request(a,day,'POST',input,'https://unrelated.example')).status,403);
 assert.deepEqual(f.mailCalls,[]);
 f.enableMail();const one=await f.mailConnect(a,sa);await f.mailConnect(b,sb);await f.connect(a,'calendar-brief');
 const proposal=await (await f.request(a,day,'POST',{text:'Remind me to bring my textbook tomorrow at 9am Europe/London',timeZone:'Europe/London'})).json() as {version:string};
 assert.equal((await f.request(a,day,'POST',{text:'confirm reminder',version:proposal.version})).status,200);
 assert.deepEqual(f.mailCalls,[]);
 const started=Date.now(),first=await check(a);
 assert.equal(first.status,200);assert.equal(first.cache,'no-store');
 assert.equal(first.data.state,'checked');assert.ok(first.data.checkedAt>=started&&first.data.checkedAt<=Date.now());
 assert.equal(first.data.partial,true);assert.equal(first.data.headers.length,3);
 assert.deepEqual(first.data.headers.map(v=>v.subject),['Résumé','Re: Review <b>notes</b>','Review <b>notes</b>']);
 for(const header of first.data.headers){
  assert.deepEqual(Object.keys(header).sort(),['from','received','subject']);assert.equal(header.from,sa+'@example.test');
 }
 assert.equal(f.mailCalls.length,4);assert.equal(new URL(f.mailCalls[0]).searchParams.get('maxResults'),'3');
 assert.ok(f.mailCalls.slice(1).every(url=>new URL(url).searchParams.get('format')==='metadata'));
 const second=await check(b);assert.equal(second.data.state,'checked');
 assert.ok(second.data.headers.every(header=>header.from===sb+'@example.test'));
 assert.doesNotMatch(JSON.stringify([first,second]),/draftSelection|contentSelection|private body|private snippet|fixture-access/);
 assert.equal(f.contentCalls.length,0);assert.equal(f.searchCalls.length,0);assert.equal(f.inserts.length,0);
 const calendar={operation:'calendar-brief',day:'tomorrow',zone:'Europe/London'};
 const beforeCalendar=f.mailCalls.length;
 const daily=await (await f.request(a,day,'POST',calendar)).text();
 assert.match(daily,/bring my textbook/i);assert.match(daily,/Seminar calendar-brief/);assert.equal(f.mailCalls.length,beforeCalendar);
 f.atInbox(async()=>{throw new Error('private provider detail');});
 assert.deepEqual((await check(a)).data,{state:'unavailable'});
 assert.match(await (await f.request(a,day+'?day=tomorrow&zone=Europe%2FLondon')).text(),/bring my textbook/i);
 f.atInbox(async()=>{assert.equal((await f.mailOp(a,{operation:'disconnect',version:one})).status,200);});
 const beforeRevocation=f.mailCalls.length;
 assert.deepEqual((await check(a)).data,{state:'unavailable'});assert.equal(f.mailCalls.length,beforeRevocation+1);
 f.atInbox();assert.deepEqual((await check(a)).data,{state:'disconnected'});assert.equal((await check(b)).data.state,'checked');
});
test('exact grant, caller, identity and project checks before Gmail access',async t=>{
 const f=setup();t.after(f.close);delete f.config.STUDENT_GOOGLE_CLIENT_ID;delete f.config.STUDENT_GOOGLE_CLIENT_SECRET;
 for(const opts of [{scope:'openid https://www.googleapis.com/auth/gmail.readonly'},{accessSub:sb},{nonce:'mismatch'},{badSignature:true}]){
  const path=await f.flow(a,sa,opts);assert.equal((await f.request(b,path)).status,409);assert.equal((await f.request(a,path)).status,409);
 }
 const active=await f.mailConnect(a,sa,{short:true,refreshSub:sb});assert.equal((await f.read(a,active)).status,409);assert.equal(f.mailCalls.length,0);
 f.config.STUDENT_GMAIL_PROJECT_NUMBER='771122';f.config.STUDENT_GMAIL_CLIENT_ID='771122-same.apps.googleusercontent.com';
 assert.equal((await f.mailOp(b,{operation:'start'})).status,503);
 f.config.STUDENT_GMAIL_PARTICIPANTS=JSON.stringify([a]);assert.equal((await f.request(b,mailApi)).status,404);assert.equal((await f.landing(b)).props.gmail,false);
});
test('revocation during read discards the result, restored student must reconnect; stale refresh cannot resurrect',async t=>{
 const f=setup();t.after(f.close);const one=await f.mailConnect(a,sa);
 const admin='/api/student-workspace-access';
 f.atInbox(async()=>{assert.equal((await f.request('private-owner',admin,'POST',{actor:a,active:false,generation:null})).status,200);});
 assert.ok((await f.read(a,one)).status>=400);assert.equal(f.mailCalls.length,1);
 const grant=f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-workspace-access:*'").get()!.value;
 assert.equal((await f.request('private-owner',admin,'POST',{actor:a,active:true,generation:grant})).status,200);
 assert.equal((await f.mailStatus(a)).phase,'disconnected');assert.equal((await f.read(a,one)).status,409);f.atInbox();
 const active=await f.mailConnect(a,sa,{short:true});f.atRefresh(async()=>{assert.equal((await f.mailOp(a,{operation:'disconnect',version:active})).status,200);});
 assert.equal((await f.read(a,active)).status,409);assert.equal((await f.mailStatus(a)).phase,'disconnected');
});

type Pick={subject:string;from:string;received:string;selection:string};
type Draft={token:string;header:Pick;task:string;due:number};
async function followFixture(t:import('node:test').TestContext){
 const f=setup();t.after(f.close);let now=Date.now();t.mock.method(Date,'now',()=>now);
 f.allowGoals([a,b]);const av=await f.mailConnect(a,sa),bv=await f.mailConnect(b,sb);
 const pick=async(who:string,version:string)=>((await (await f.read(who,version,'Review <b>notes</b>')).json()) as {headers:Pick[]}).headers[0];
 const selected=await pick(a,av),peer=await pick(b,bv);
 const op=async(who:string,input:object)=>{const r=await f.mailOp(who,input);return {status:r.status,data:await r.json() as Draft&{saved?:boolean;cancelled?:boolean;error?:string}};};
 const year=new Date(now).getUTCFullYear()+1,monthEnd=new Date(Date.UTC(year,3,0));
 const springGap=new Date(Date.UTC(year,2,monthEnd.getUTCDate()-monthEnd.getUTCDay())).toISOString().slice(0,10);
 const fields={operation:'reviewFollowup',version:av,selection:selected.selection,task:'Ask about my seminar',date:year+'-03-26',time:'15:45',timeZone:'Europe/London'};
 const confirm=(draft:Draft,who=a,version=av)=>op(who,{operation:'confirmFollowup',confirmed:true,token:draft.token,version});
 const day=async(who:string)=>(await (await f.request(who,'/api/student-workspace/day?day=tomorrow&zone=Europe%2FLondon')).json()) as {commitments:{id:string;version:string;gmailSource?:boolean;fields:Record<string,string>}[]};
 return {...f,av,bv,pick,selected,peer,op,fields,springGap,confirm,day,advance:(ms:number)=>{now+=ms;}};
}

test('source-bound Gmail follow-up requires exact dual enrollment, editable review and one private workspace receipt',async t=>{
 const f=await followFixture(t);
 assert.equal((await f.op(b,{...f.fields,version:f.bv})).status,409);
 f.allowGoals([b]);assert.equal((await f.op(a,f.fields)).status,404);assert.equal((await f.pick(a,f.av)).selection,undefined);f.allowGoals([a,b]);
 const first=await f.op(a,f.fields);assert.equal(first.status,200);assert.equal(first.data.header.from,sa+'@example.test');
 assert.deepEqual((await f.day(a)).commitments,[]);
 assert.equal((await f.op(a,{...f.fields,notifyTelegram:true})).status,400);
 assert.equal((await f.op(a,{...f.fields,date:f.springGap,time:'01:30'})).status,400);
 const revised=await f.op(a,{...f.fields,task:'Send my own seminar notes',time:'16:30'});
 assert.equal((await f.confirm(first.data)).status,409);assert.equal((await f.confirm(revised.data,b,f.bv)).status,409);
 const saved=await Promise.all([f.confirm(revised.data),f.confirm(revised.data)]);assert.ok(saved.every(r=>r.status===200));
 const one=(await f.day(a)).commitments;assert.equal(one.length,1);assert.equal(one[0].fields.task,'Send my own seminar notes');assert.equal(one[0].fields.time,'16:30');assert.equal(one[0].gmailSource,true);
 assert.deepEqual((await f.day(b)).commitments,[]);
 const general=await (await f.request(a,'/api/student-workspace/study-goals')).json() as {goals:{hasGmailSource:boolean;commitment:{person:string|null}}[]};
 assert.equal(general.goals[0].hasGmailSource,true);assert.deepEqual(general.goals[0].commitment,{person:null});
 for(const response of [general,await f.day(a)])assert.ok(!JSON.stringify(response).includes(f.selected.selection));
 const source={operation:'followupSource',id:one[0].id,itemVersion:one[0].version};
 assert.equal((await f.op(a,source)).data.header.subject,'Review <b>notes</b>');assert.equal((await f.op(b,source)).status,409);
 const {studentWorkspace}=await import('../lib/oron/student-workspace.ts'),{studentDayBrief}=await import('../lib/oron/student-reminder-brief.ts');
 const access=await studentWorkspace(a);assert.equal(access.mode,'student');if(access.mode==='student')assert.doesNotMatch(JSON.stringify(await studentDayBrief(access.grant,'tomorrow','Europe/London',Date.now(),true)),/seminar notes|gmailSource|example.test/i);
 f.advance(600001);const calls=f.mailCalls.length;assert.equal((await f.confirm(revised.data)).status,200);assert.equal(f.mailCalls.length,calls);
 assert.doesNotMatch(JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all()),/seminar notes|review <b>|example.test|gmail-access/i);
 await f.op(a,{operation:'disconnect',version:f.av});assert.equal((await f.op(a,source)).status,409);assert.equal((await f.confirm(revised.data)).status,409);
 assert.equal((await f.day(a)).commitments[0].fields.task,'Send my own seminar notes');assert.equal(f.inserts.length,0);
});

test('changed, missing, archived or inaccessible Gmail headers cannot create a task; explicit cancellation, expiry and final revocation block writes',async t=>{
 const f=await followFixture(t);
 const original=globalThis.fetch;let disposition='normal';
 globalThis.fetch=async(target,init)=>{
  const answer=await original(target,init);
  if(!String(target).includes('/gmail/v1/users/me/messages/m0?')||disposition==='normal')return answer;
  if(disposition==='missing')return new Response(null,{status:404});
  if(disposition==='forbidden')return new Response(null,{status:403});
  const data=await answer.json() as {labelIds:string[];payload:{headers:{value:string}[]}};if(disposition==='archived')data.labelIds=['STARRED'];else data.payload.headers[0].value='Someone changed the subject';
  return Response.json(data);
 };
 const cancel=await f.op(a,f.fields);assert.equal((await f.op(a,{operation:'cancelFollowup',version:f.av,token:cancel.data.token})).status,200);assert.equal((await f.confirm(cancel.data)).status,409);
 for(const mode of ['changed','archived','missing','forbidden']){
  disposition='normal';const draft=await f.op(a,f.fields);assert.equal(draft.status,200);
  disposition=mode;assert.equal((await f.confirm(draft.data)).status,409);assert.deepEqual((await f.day(a)).commitments,[]);
 }
 disposition='normal';const expired=await f.op(a,f.fields);f.advance(600001);assert.equal((await f.confirm(expired.data)).status,409);
 const fresh=await f.pick(a,f.av),last=await f.op(a,{...f.fields,selection:fresh.selection});assert.equal(last.status,200);
 f.onNext('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT',()=>{
  f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.version','replaced') WHERE key GLOB 'student-gmail:*' AND json_extract(value,'$.version')=?").run(f.av);
 });
 assert.equal((await f.confirm(last.data)).status,409);assert.deepEqual((await f.day(a)).commitments,[]);
});

test('revising the saved private task preserves its verified origin; forgetting it during a source read discards the late header and blocks replay',async t=>{
 const f=await followFixture(t),draft=(await f.op(a,f.fields)).data;await f.confirm(draft);
 const dayPath='/api/student-workspace/day';
 const mutate=async(body:object)=>{
  const r=await f.request(a,dayPath,'POST',body);assert.equal(r.status,200);return await r.json() as Record<string,unknown>;
 };
 const initial=(await f.day(a)).commitments[0],{id}=initial;
 const review=await mutate({operation:'review-commitment-change',id,version:initial.version,action:'edit',fields:{...initial.fields,task:'Check the revised choice',time:'17:45'}});
 await mutate({...review,operation:'confirm-commitment-change'});
 const revised=(await f.day(a)).commitments[0],source={operation:'followupSource',id,itemVersion:revised.version};
 assert.equal(revised.gmailSource,true);assert.equal((await f.op(a,{...source,itemVersion:initial.version})).status,409);
 assert.equal((await f.op(a,source)).data.header.subject,f.selected.subject);
 f.advance(600001);const before=f.mailCalls.length;
 assert.equal((await f.confirm(draft)).status,200);assert.equal(f.mailCalls.length,before);assert.equal((await f.day(a)).commitments[0].fields.task,'Check the revised choice');
 const done=await mutate({operation:'review-commitment-change',id,version:revised.version,action:'complete'});
 await mutate({...done,operation:'confirm-commitment-change'});
 const completed=(await f.day(a)).commitments[0];source.itemVersion=completed.version;
 assert.equal((await f.confirm(draft)).status,200);assert.equal(f.mailCalls.length,before);assert.equal((await f.day(a)).commitments.length,1);
 const forgotten=await mutate({operation:'review-commitment-change',id,version:completed.version,action:'forget'});
 const original=globalThis.fetch;let drop=true;
 globalThis.fetch=async(target,init)=>{
  const r=await original(target,init);
  if(drop&&String(target).includes('/gmail/v1/users/me/messages/m0?')){drop=false;await mutate({...forgotten,operation:'confirm-commitment-change'});}
  return r;
 };
 const late=await f.op(a,source);assert.equal(late.status,409);assert.equal(late.data.header,undefined);
 assert.equal((await f.confirm(draft)).status,409);assert.deepEqual((await f.day(a)).commitments,[]);
 const tomb=f.sqlite.prepare('SELECT data FROM records WHERE id=?').get(id);assert.ok(tomb);assert.doesNotMatch(String(tomb.data),/gmail|source|payload|task|seminar|@/i);
});

test('two indistinguishable Inbox header labels keep distinct message identities; a late first approval or revoked source proof returns no data',async t=>{
 const f=await followFixture(t),original=globalThis.fetch;let originalMissing=false,advanceOnMessage=false;
 globalThis.fetch=async(target,init)=>{
  const r=await original(target,init),path=new URL(String(target)).pathname;
  if(!path.endsWith('/messages/m0')&&!path.endsWith('/messages/m1'))return r;
  if(advanceOnMessage){advanceOnMessage=false;f.advance(2);}
  if(originalMissing&&path.endsWith('/messages/m0'))return new Response(null,{status:404});
  const data=await r.json() as {internalDate:string;payload:{headers:{value:string}[]}};
  data.internalDate=String(Date.UTC(2026,10,25,8,0));data.payload.headers[0].value='Review <b>notes</b>';
  return Response.json(data);
 };
 const read=async()=>((await (await f.read(a,f.av,'Review <b>notes</b>')).json()) as {headers:Pick[]}).headers;
 const [one,two]=await read();assert.equal(one.subject,two.subject);assert.equal(one.received,two.received);
 assert.notEqual(one.selection,two.selection);
 const first=await f.op(a,{...f.fields,selection:one.selection});originalMissing=true;
 assert.equal((await f.confirm(first.data)).status,409);assert.deepEqual((await f.day(a)).commitments,[]);
 const second=await f.op(a,{...f.fields,selection:two.selection});f.advance(600000-1);advanceOnMessage=true;
 assert.equal((await f.confirm(second.data)).status,409);assert.deepEqual((await f.day(a)).commitments,[]);
 const [still]=await read(),fresh=await f.op(a,{...f.fields,selection:still.selection});assert.equal((await f.confirm(fresh.data)).status,200);
 const [item]=(await f.day(a)).commitments;
 f.onNext('SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=?',()=>{
  f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.version','revoked') WHERE key GLOB 'student-gmail:*' AND json_extract(value,'$.version')=?").run(f.av);
 });
 const late=await f.op(a,{operation:'followupSource',id:item.id,itemVersion:item.version});assert.equal(late.status,409);assert.equal(late.data.header,undefined);
});

test('simultaneous confirmations recover the exact applied receipt after a sibling source failure and bind acknowledgement itself to current access',async t=>{
 const f=await followFixture(t),draft=(await f.op(a,f.fields)).data,original=globalThis.fetch;
 const entered=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();let delay=true;
 globalThis.fetch=async(target,init)=>{
  if(delay&&String(target).includes('/gmail/v1/users/me/messages/m0?')){
   delay=false;await original(target,init);entered.resolve();await resume.promise;return new Response(null,{status:404});
  }
  return original(target,init);
 };
 const late=f.confirm(draft);await entered.promise;
 assert.equal((await f.confirm(draft)).status,200);resume.resolve();assert.equal((await late).status,200);
 assert.equal((await f.day(a)).commitments.length,1);
 f.onNext('SELECT 1 AS acknowledged FROM records',()=>{
  f.sqlite.prepare("UPDATE keys SET value=json_set(value,'$.version','revoked') WHERE key GLOB 'student-gmail:*' AND json_extract(value,'$.version')=?").run(f.av);
 });
 assert.equal((await f.confirm(draft)).status,409);assert.equal((await f.day(a)).commitments.length,1);
});

test('a freshly forgotten Gmail follow-up rejects its still-valid creation confirmation before any provider read',async t=>{
 const f=await followFixture(t),draft=(await f.op(a,f.fields)).data;await f.confirm(draft);
 const [item]=(await f.day(a)).commitments,path='/api/student-workspace/day';
 const r=await f.request(a,path,'POST',{operation:'review-commitment-change',id:item.id,version:item.version,action:'forget'});
 assert.equal(r.status,200);const preview=await r.json() as object;
 assert.equal((await f.request(a,path,'POST',{...preview,operation:'confirm-commitment-change'})).status,200);
 const reads=f.mailCalls.length;assert.equal((await f.confirm(draft)).status,409);assert.equal(f.mailCalls.length,reads);
 assert.deepEqual((await f.day(a)).commitments,[]);
});
