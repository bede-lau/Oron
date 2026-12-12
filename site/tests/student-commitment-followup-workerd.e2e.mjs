import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

// Run from site/ after build. Fixture students and their commitments are synthetic.
const origin='https://commitment-followup-fixture.chatgpt.site';
const path='/api/student-workspace/day',goalsPath='/api/student-workspace/study-goals';
const a='student-a',b='student-b',roster=JSON.stringify([a,b]);
const dateIn=days=>new Date(Date.now()+days*86_400_000).toISOString().slice(0,10);
const timestamp=(date,time)=>Date.parse(date+'T'+time+':00Z');
const deadline={date:dateIn(6),time:'16:00',timeZone:'UTC'};
const followUp={date:dateIn(2),time:'15:00',timeZone:'Asia/Kolkata'};
const deadlinePage='https://discoveruni.gov.uk/how-apply/';

async function setup(t,{groupPilot=false,deadlineHtml,liveDeadline=false}={}){
 const compiled=join(process.cwd(),'dist','server');
 const config=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[config.main,...(await readdir(compiled,{recursive:true})).filter(n=>n!==config.main&&/\.m?js$/.test(n))]
  .map(n=>({type:'ESModule',path:join(compiled,n)}));
 const outbound=[];
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:config.compatibility_flags,compatibilityDate:config.compatibility_date,
  d1Databases:['DB'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,57).toString('base64'),
   STUDENT_JOURNAL_PARTICIPANTS:roster,STUDENT_STUDY_GOAL_PARTICIPANTS:roster,STUDENT_LEDGER_PARTICIPANTS:roster,
   ...(groupPilot?{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:roster}:{})},
  async outboundService(request){
   const address=new URL(request.url);
   if((deadlineHtml||liveDeadline)&&address.origin===new URL(deadlinePage).origin){
    const robots=address.pathname==='/robots.txt';
    assert.equal(address.href,robots?address.origin+'/robots.txt':deadlinePage);
    assert.equal(request.method,'GET');
    for(const field of ['authorization','cookie','referer'])assert.equal(request.headers.has(field),false);
    outbound.push(address.href);
    if(liveDeadline){
     const response=await fetch(address.href,{redirect:'manual',signal:AbortSignal.timeout(12_000),headers:{'User-Agent':'OronWatch'}});
     return new Response(response.body,{status:response.status,headers:{'content-type':response.headers.get('content-type')??''}});
    }
    return new Response(robots?'User-agent: *\nAllow: /':deadlineHtml,{headers:{'content-type':robots?'text/plain':'text/html'}});
   }
   outbound.push(address.host);throw new Error('Unexpected external request');
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner','fixture-owner',Date.now()).run();
 async function api(actor,url,body,expected=200){
  const response=await worker.dispatchFetch(origin+url,{method:body?'POST':'GET',
   headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.invalid'},
   ...(body?{body:JSON.stringify(body)}:{})});
  assert.match(response.headers.get('cache-control')||'',/no-store/);
  const data=await response.json();
  assert.equal(response.status,expected,JSON.stringify({status:response.status,error:data.error}));
  return data;
 }
 function day(actor){return api(actor,path+'?day=tomorrow&zone=UTC');}
 function action(actor,input,expected){return api(actor,path,input,expected);}
 function review(actor,version,fields){return action(actor,{operation:'review-commitment',version,fields});}
 function confirm(actor,version,expected){return action(actor,{text:'confirm reminder',version},expected);}
 async function capture(actor,text){
  const result=await action(actor,{text,timeZone:'UTC'});
  assert.equal(result.stage,'pending',result.message);
  return result;
 }
 function change(actor,item,actionName,fields,expected){
  return action(actor,{operation:'review-commitment-change',id:item.id,version:item.version,action:actionName,...(fields?{fields}:{})},expected);
 }
 function apply(actor,preview,expected){
  const {id,version,review,token}=preview;
  return action(actor,{operation:'confirm-commitment-change',id,version,review,token},expected);
 }
 return {api,day,action,review,confirm,capture,change,apply,outbound,db};
}

test('compiled invited students must opt in to read a public deadline and review their own selection',{timeout:30_000},async t=>{
 const date=dateIn(52),when=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));
 const f=await setup(t,{deadlineHtml:'<main><p>The application deadline is 16:00 GMT on '+when+'.</p></main>'});
 const student='invited-deadline',peer='other-deadline',read={operation:'read-public-deadlines',url:deadlinePage,consent:true};
 await f.action(student,read,404);
 for(const actor of [student,peer]){
  const invitation=await f.api('fixture-owner','/api/student-invitations',{operation:'create',email:actor+'@example.invalid'});
  await f.api(actor,'/api/student-workspace/invitation',{operation:'accept',code:invitation.code,consentVersion:'student-workspace-consent-v1'});
 }
 await f.action(student,{...read,consent:false},400);
 assert.deepEqual(f.outbound,[]);
 const source=await f.action(student,read);
 const fields={task:'File my application',person:'',personState:'none',date,time:'16:00',timeZone:'UTC',followUp:null};
 const review={operation:'review-public-deadline',token:source.token,selection:0,fields};
 await f.action(peer,review,409);
 const approval=await f.action(student,review);
 const confirm={operation:'confirm-public-deadline',token:approval.token,approved:true};
 await f.action(peer,confirm,409);
 assert.deepEqual((await f.day(student)).commitments,[]);
 await f.action(student,confirm);await f.action(student,confirm);
 const saved=(await f.day(student)).commitments;
 assert.equal(saved.length,1);
 assert.equal(saved[0].source.quote,source.candidates[0].quote);
 assert.deepEqual((await f.day(peer)).commitments,[]);
 assert.deepEqual(f.outbound,['https://discoveruni.gov.uk/robots.txt',deadlinePage]);
});

test('compiled public deadline uses selected evidence for one private commitment with a separately approved follow-up',{timeout:30_000},async t=>{
 const date=dateIn(52),when=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));
 const quote='The application deadline is 16:00 GMT on '+when+'.';
 const f=await setup(t,{deadlineHtml:'<main><p>'+quote+'</p><p>unrelated private fixture text</p></main>'});
 const read={operation:'read-public-deadlines',url:deadlinePage,consent:true};
 await f.action('outside-student',read,404);
 await f.action(a,{...read,consent:false},400);
 await f.action(a,{...read,url:deadlinePage+'?session=private'},400);
 assert.deepEqual(f.outbound,[]);
 const input=await f.action(a,read);
 assert.equal(input.url,deadlinePage);assert.ok(Number.isFinite(input.checkedAt));
 const {candidates}=input;
 assert.equal(candidates.length,1);
 assert.equal(candidates[0].date,date);assert.equal(candidates[0].time,'16:00');
 assert.match(candidates[0].quote,/application deadline/);assert.ok(!candidates[0].quote.includes('unrelated'));
 assert.deepEqual((await f.day(a)).commitments,[]);
 const fixed={task:'Submit my course application',person:'',personState:'none',date,time:'16:00',timeZone:'UTC',followUp};
 const review={operation:'review-public-deadline',token:input.token,selection:0,fields:fixed};
 await f.action(b,review,409);
 await f.action(a,{...review,selection:1},400);
 const original=await f.action(a,review);
 const corrected=await f.action(a,{...review,fields:{...fixed,time:'15:30'}});
 assert.equal(corrected.source.quote,candidates[0].quote);
 assert.deepEqual((await f.day(a)).commitments,[]);
 const save={operation:'confirm-public-deadline',token:corrected.token,approved:true};
 await f.action(a,{...save,token:original.token},409);
 await f.action(b,save,409);
 await f.action(a,{...save,approved:false},400);
 assert.deepEqual(await f.action(a,save),{saved:true});
 assert.deepEqual(await f.action(a,save),{saved:true});
 const view=await f.day(a);
 assert.equal(view.commitments.length,1);
 const [saved]=view.commitments;
 assert.equal(saved.fields.time,'15:30');
 assert.deepEqual(saved.fields.followUp,followUp);
 assert.deepEqual(saved.source,{url:deadlinePage,quote:candidates[0].quote,checkedAt:input.checkedAt});
 assert.deepEqual((await f.day(b)).commitments,[]);
 const edit=await f.change(a,saved,'edit',{...saved.fields,task:'File my corrected application'});
 await f.apply(a,edit);
 assert.deepEqual((await f.day(a)).commitments[0].source,saved.source);
 const newRead=await f.action(a,read);
 const unused=await f.action(a,{...review,token:newRead.token,fields:{...fixed,followUp:null}});
 assert.deepEqual(await f.action(a,{operation:'discard-public-deadline',token:unused.token}),{discarded:true});
 await f.action(a,{...save,token:unused.token},409);
 assert.equal((await f.day(a)).commitments.length,1);
 assert.deepEqual(f.outbound,['https://discoveruni.gov.uk/robots.txt',deadlinePage,'https://discoveruni.gov.uk/robots.txt',deadlinePage]);
});

test('compiled student reads real Discover Uni deadline evidence without saving a commitment',{
 timeout:30_000,skip:process.env.ORON_VERIFY_PUBLIC_DEADLINE_LIVE!=='1',
},async t=>{
 const f=await setup(t,{liveDeadline:true});
 const read=await f.action(a,{operation:'read-public-deadlines',url:deadlinePage,consent:true});
 const pgce=read.candidates.find(candidate=>candidate.date==='2026-12-15');
 assert.ok(pgce,'the page needs a usable PGCE deadline');
 assert.equal(pgce.time,'18:00');assert.equal(pgce.timeZone,'Europe/London');
 assert.match(pgce.quote,/PGCE/);
 const undergraduate=read.candidates.find(candidate=>candidate.date==='2027-01-13');
 assert.ok(undergraduate,'the page needs a separate undergraduate deadline');
 assert.equal(undergraduate.time,'18:00');assert.equal(undergraduate.timeZone,'Europe/London');
 assert.match(undergraduate.quote,/most undergraduate courses/i);
 assert.doesNotMatch(undergraduate.quote,/PGCE/);
 assert.deepEqual((await f.day(a)).commitments,[]);
 assert.deepEqual(f.outbound,['https://discoveruni.gov.uk/robots.txt',deadlinePage]);
});

test('compiled shared task completion shows a joined peer the note and removes it when its author leaves',{timeout:30_000},async t=>{
 const f=await setup(t,{groupPilot:true}),groups='/api/group-coordination';
 const created=await f.api(a,groups,{title:'Fixture study group'},201),board=groups+'/'+created.id;
 const read=actor=>f.api(actor,board);
 async function action(actor,input,expected=200){return f.api(actor,board,{...input,revision:(await read(actor)).revision},expected);}
 await action(a,{operation:'invite',participant:b});
 assert.equal((await read(b)).tasks,undefined);
 await action(b,{operation:'join'});
 const offered=await action(a,{operation:'add-task',title:'Share reviewed pages',participant:b});
 const taskId=offered.tasks[0].id;
 await action(b,{operation:'accept-task',taskId});
 const note='We finished pages 4–6.';
 await action(a,{operation:'complete-task',taskId,completionNote:note},404);
 const completed=await action(b,{operation:'complete-task',taskId,completionNote:note});
 assert.equal(completed.tasks[0].status,'done');
 assert.deepEqual(completed.tasks[0].completion,{by:b,note});
 assert.deepEqual((await read(a)).tasks[0],completed.tasks[0]);
 const outsider=await f.api('outside-student',board,undefined,404);
 assert.doesNotMatch(JSON.stringify(outsider),/finished pages/);
 await action(a,{operation:'withdraw-task-completion-note',taskId},404);
 await action(b,{operation:'leave'});
 const remaining=await read(a);
 assert.equal(remaining.tasks[0].status,'done');assert.equal(remaining.tasks[0].completion,undefined);
 await f.api(b,board,undefined,404);
 assert.deepEqual(f.outbound,[]);
});

test('compiled student journal shows one selected week and its exact private evidence',{timeout:30_000},async t=>{
 const f=await setup(t),journal='/api/student-workspace/journal';
 const {today}=await f.api(a,journal);
 const offset=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86_400_000).toISOString().slice(0,10);
 const through=offset(today,-16),asOf=journal+'?through='+through;
 const preferences=(actor,overview,preferencesRevision=null)=>f.api(actor,journal+'/preferences',{enabled:true,overview,preferencesRevision});
 const write=(actor,date,mood,note)=>f.api(actor,journal,{date,mood,note,requestId:crypto.randomUUID()},201);
 await preferences(a,true);await preferences(b,true);
 await write(a,today,5,'Current fixture reflection');
 const sameDayLow=await write(a,through,3,'Earlier note on the same day'),sameDayHigh=await write(a,through,5,'Later note on the same day');
 await write(a,offset(through,-2),4,'Selected week middle');
 await write(a,offset(through,-6),1,'Selected week opening');
 await write(a,offset(through,-7),3,'Previous week closing');
 await write(a,offset(through,-9),2,'Previous week middle');
 await write(a,offset(through,-13),1,'Previous week opening');
 await write(b,through,1,'Other student reflection stays private');
 const latest=await f.api(a,journal);
 assert.equal(latest.overview.entryCount,1);
 const viewed=await f.api(a,asOf);
 assert.equal(viewed.today,today);
 assert.equal(viewed.overview.entryCount,4);
 assert.deepEqual(viewed.overview.period,{start:offset(through,-6),end:through});
 assert.deepEqual(viewed.overview.comparison?.map(({start,end,median})=>[start,end,median]),
  [[offset(through,-6),through,4],[offset(through,-13),offset(through,-7),2]]);
 assert.deepEqual(new Set(viewed.overview.evidence.find(day=>day.date===through)?.entryIds),new Set([sameDayLow.id,sameDayHigh.id]));
 assert.doesNotMatch(JSON.stringify(viewed),/Other student reflection/);
 const peer=await f.api(b,asOf);
 assert.equal(peer.overview.entryCount,1);
 assert.equal(peer.overview.comparison,null);
 assert.doesNotMatch(JSON.stringify(peer),/Selected week middle|Current fixture reflection/);
 await f.api('outside-student',asOf,undefined,404);
 await f.api(a,journal+'?through=2026-02-30',undefined,400);
 await f.api(a,journal+'?through='+offset(today,1),undefined,400);
 await f.api(a,asOf+'&through='+today,undefined,400);
 await preferences(a,false,viewed.preferencesRevision);
 const paused=await f.api(a,asOf);
 assert.equal(paused.overview,null);
 assert.equal(paused.entries.length,8);
 assert.equal((await f.api(b,asOf)).overview.entryCount,1);
 assert.deepEqual(f.outbound,[]);
});

test('compiled student CSV expense imports one approved row and fences exact repeats per workspace',{timeout:30_000},async t=>{
 const f=await setup(t),ledger='/api/student-workspace/spending-ledger';
 const record={digest:'27'.repeat(32),row:2,fields:{date:'2026-11-25',amount:'12.80',currency:'GBP',category:'Books'}};
 const importReview=(actor,data=record,status=200)=>f.api(actor,ledger+'/import-review',data,status);
 const confirm=(actor,{token},status=200)=>f.api(actor,ledger+'/confirm',{token,confirmed:true},status);
 const read=actor=>f.api(actor,ledger);
 await importReview('outside-student',record,404);
 await importReview(a,{...record,filename:'never-upload-this.csv'},400);
 await importReview(a,{...record,fields:{...record.fields,description:'Private source description'}},400);
 const pending=await importReview(a);
 assert.deepEqual(pending.source,{kind:'csv',row:2});
 assert.deepEqual(pending.fields,{date:'2026-11-25',amountMinor:1280,currency:'GBP',kind:'expense',basis:'recorded',category:'Books'});
 assert.deepEqual((await read(a)).entries,[]);
 await confirm(b,pending,409);
 const saved=await confirm(a,pending);
 assert.equal(saved.entries.length,1);
 assert.deepEqual((await confirm(a,pending)).entries,saved.entries);
 await importReview(a,record,409);
 const matchingValues=await importReview(a,{...record,row:3});
 assert.notEqual(matchingValues.id,pending.id);
 const peer=await importReview(b);
 assert.notEqual(peer.id,pending.id);
 await confirm(a,matchingValues);
 await confirm(b,peer);
 const own=await read(a),other=await read(b);
 assert.deepEqual(own.entries.map(item=>item.source.row).sort((left,right)=>left-right),[2,3]);
 assert.equal(own.totals[0].recordedExpense,2560);
 assert.deepEqual(other.entries.map(item=>item.source),[{kind:'csv',row:2}]);
 assert.equal(other.totals[0].recordedExpense,1280);
 const original=own.entries.find(item=>item.id===pending.id);
 const edit=await f.api(a,ledger+'/review',{operation:'edit',id:original.id,expectedVersion:original.version,
  fields:{...record.fields,category:'Course materials',basis:'recorded',kind:'expense'}});
 const updated=await confirm(a,edit);
 assert.deepEqual(updated.entries.find(item=>item.id===original.id).source,{kind:'csv',row:2});
 const raw=await f.db.prepare("SELECT value FROM keys WHERE key LIKE 'private-manual-ledger:%'").all();
 assert.equal(raw.results.length,2);
 assert.ok(raw.results.every(item=>!item.value.includes(record.digest)&&!item.value.includes('Course materials')));
 assert.deepEqual(f.outbound,[]);
});

test('compiled private memory recap rechecks all exact sources through a content-free read',{timeout:30_000},async t=>{
 const f=await setup(t),memory='/api/student-workspace/memory';
 const read=actor=>f.api(actor,memory);
 const act=(actor,input,status=200)=>f.api(actor,memory,input,status);
 async function save(actor,title,text,existing){
  const review=await act(actor,{operation:'review',title,text,...(existing?pin(existing):{})});
  const saved=await act(actor,{operation:'confirm',nonce:review.nonce});
  const note=(await read(actor)).memories.find(item=>item.id===saved.id);
  assert.ok(note);
  return note;
 }
 const pin=({id,version})=>({id,version});
 const first=await save(a,'Seminar notes','First verified seminar wording.');
 const second=await save(a,'Studio notes','A separate private source.');
 const other=await save(b,'Peer notes','Different fixture student.');
 const sources=[pin(first),pin(second)],check={operation:'checkRecap',sources};
 const preview=await act(a,{operation:'recap',sources});
 assert.match(preview.draft,/First verified seminar wording/);
 const before=await f.db.prepare('SELECT COUNT(*) AS count FROM records').first('count');
 assert.deepEqual(await act(a,check),{current:true});
 assert.deepEqual(await act(b,{operation:'checkRecap',sources:[pin(other)]}),{current:true});
 await act(b,check,409);
 await act(a,{...check,sources:[pin(first),pin(other)]},409);
 await act(a,{...check,copyText:'Private output stays in the browser.'},400);
 await act('outside-student',check,404);
 assert.equal(await f.db.prepare('SELECT COUNT(*) AS count FROM records').first('count'),before);
 const revised=await save(a,first.title,'Revised seminar wording.',first);
 await act(a,check,409);
 const current={...check,sources:[pin(revised),pin(second)]};
 assert.deepEqual(await act(a,current),{current:true});
 const forget=await act(a,{operation:'reviewForget',...pin(second)});
 await act(a,{operation:'confirm',nonce:forget.nonce});
 await act(a,current,409);
 await act(a,{operation:'recap',sources:current.sources},409);
 assert.deepEqual((await read(a)).memories.map(item=>item.text),['Revised seminar wording.']);
 assert.deepEqual((await read(b)).memories.map(item=>item.text),['Different fixture student.']);
 assert.deepEqual(f.outbound,[]);
});

test('compiled private pasted note needs an explicit review and saves one exact commitment',{timeout:30_000},async t=>{
 const f=await setup(t);
 const note='Maya asked me to share the seminar slides.\n  Only the seminar packet goes to the group by tomorrow after seminar Europe/London.';
 const request={operation:'review-pasted-commitment',text:note,timeZone:'UTC',version:null};
 const ordinary=await f.action(a,{text:note,timeZone:'UTC'});
 assert.equal(ordinary.stage,undefined);
 assert.deepEqual((await f.day(a)).commitments,[]);
 const pasted=await f.action(a,request);
 assert.equal(pasted.stage,'pending',pasted.message);
 assert.equal(pasted.captureText,note);
 assert.deepEqual([pasted.commitmentFields.person,pasted.commitmentFields.personState],['Maya','named']);
 assert.equal(pasted.commitmentFields.time,'');
 assert.equal(pasted.commitmentFields.timeZone,'Europe/London');
 const retry=await f.action(a,request);
 assert.equal(retry.version,pasted.version);
 assert.deepEqual(retry.commitmentFields,pasted.commitmentFields);
 assert.equal(retry.captureText,note);
 assert.equal((await f.confirm(a,pasted.version)).stage,'pending');
 await f.action(a,{...request,text:'A second unsaved note'},409);
 assert.deepEqual((await f.day(a)).commitments,[]);
 assert.doesNotMatch(JSON.stringify(await f.day(b)),/Only the seminar packet/);
 const fields={...pasted.commitmentFields,task:'Share seminar slides',person:'Maya',personState:'named',
  date:deadline.date,time:'16:00',timeZone:'UTC',followUp:null};
 const reviewed=await f.review(a,pasted.version,fields);
 assert.equal(reviewed.stage,'review',reviewed.message);
 assert.equal(reviewed.captureText,note);
 assert.deepEqual((await f.day(a)).commitments,[]);
 await f.confirm(b,reviewed.version,409);
 assert.equal((await f.confirm(a,reviewed.version)).stage,'saved');
 assert.equal((await f.confirm(a,reviewed.version)).stage,'saved');
 const own=await f.day(a);
 assert.deepEqual(own.commitments.map(item=>item.fields),[fields]);
 assert.deepEqual(own.reminders,[]);
 const literalCommand='what is on my calendar tomorrow';
 const peer=await f.action(b,{...request,text:literalCommand});
 assert.equal(peer.stage,'pending');
 assert.equal(peer.captureText,literalCommand);
 assert.deepEqual((await f.day(b)).commitments,[]);
 const keys=await f.db.prepare('SELECT value FROM keys').all();
 const records=await f.db.prepare('SELECT data FROM records').all();
 assert.doesNotMatch(JSON.stringify([...keys.results,...records.results]),/Only the seminar packet|Share seminar slides/);
 assert.deepEqual(f.outbound,[]);
});

test('compiled commitments keep the due date distinct from the scheduled private follow-up',{timeout:30_000},async t=>{
 const f=await setup(t);
 const typed='Capture a commitment: Return the lab notebook by '+deadline.date+' at 16:00 UTC, remind me on '+followUp.date+' at 15:00 Asia/Kolkata';
 const original=await f.capture(a,typed);
 assert.equal(original.commitmentFields.task,'Return the lab notebook');
 assert.equal(original.commitmentFields.date,deadline.date);
 assert.deepEqual(original.commitmentFields.followUp,followUp);
 const reviewed=await f.review(a,original.version,original.commitmentFields);
 assert.equal(reviewed.stage,'review',reviewed.message);
 assert.match(reviewed.message,new RegExp(deadline.date+'[\\s\\S]*16:00'));
 assert.match(reviewed.message,new RegExp(followUp.date+'[\\s\\S]*15:00'));
 assert.equal((await f.day(a)).commitments.length,0);
 await f.confirm(b,reviewed.version,409);
 assert.equal((await f.confirm(a,reviewed.version)).stage,'saved');
 assert.equal((await f.confirm(a,reviewed.version)).stage,'saved');
 let brief=await f.day(a),item=brief.commitments[0];
 assert.equal(brief.commitments.length,1);
 assert.equal(brief.reminders.length,1);
 assert.equal(brief.reminders[0].at,timestamp(followUp.date,'09:30'));
 assert.equal(brief.reminders[0].telegram,false);
 assert.equal(item.fields.date,deadline.date);
 assert.deepEqual(item.fields.followUp,followUp);
 assert.deepEqual((await f.day(b)).commitments,[]);

 const revisedDeadline={...item.fields,date:dateIn(8),time:'17:45'};
 const edit=await f.change(a,item,'edit',revisedDeadline);
 await f.apply(b,edit,409);
 assert.equal((await f.apply(a,edit)).saved,true);
 brief=await f.day(a);item=brief.commitments[0];
 assert.equal(item.fields.date,revisedDeadline.date);
 assert.equal(item.fields.time,revisedDeadline.time);
 assert.equal(brief.reminders[0].at,timestamp(followUp.date,'09:30'));

 const moved={date:dateIn(3),time:'11:00',timeZone:'UTC'};
 const move=await f.action(a,{text:'Move reminder “Return the lab notebook” to '+moved.date+' at 11:00 UTC',
  target:{id:item.id,version:item.version},timeZone:'UTC'});
 assert.equal(move.stage,'review',move.message);
 const movedReceipt=await f.confirm(a,move.version);
 assert.equal(movedReceipt.stage,'saved');
 assert.match(movedReceipt.message,new RegExp(revisedDeadline.date+'[\\s\\S]*17:45'));
 assert.match(movedReceipt.message,/follow-up/i);
 brief=await f.day(a);item=brief.commitments[0];
 assert.equal(item.fields.date,revisedDeadline.date);
 assert.equal(item.fields.time,revisedDeadline.time);
 assert.deepEqual(item.fields.followUp,moved);
 assert.equal(brief.reminders[0].at,timestamp(moved.date,moved.time));

 const completed=await f.change(a,item,'complete');
 assert.equal((await f.apply(a,completed)).saved,true);
 const done=await f.day(a);
 assert.equal(done.commitments[0].status,'Completed');
 assert.equal(done.commitments[0].fields.date,revisedDeadline.date);
 assert.deepEqual(done.commitments[0].fields.followUp,moved);
 assert.deepEqual(done.reminders,[]);
 assert.deepEqual(f.outbound,[]);
});

test('compiled deadline-only commitments queue nothing and legacy review fields keep their combined schedule',{timeout:30_000},async t=>{
 const f=await setup(t);
 const captured=await f.capture(a,'Capture a commitment: Write the seminar notes by '+deadline.date+' at 16:00 UTC');
 const latest=await f.review(a,captured.version,{...captured.commitmentFields,followUp:null});
 assert.equal(latest.stage,'review');
 assert.equal((await f.confirm(a,latest.version)).stage,'saved');
 const own=await f.day(a);
 assert.equal(own.commitments[0].status,'Unfinished');
 assert.equal(own.commitments[0].fields.followUp,null);
 assert.equal(own.commitments[0].fields.date,deadline.date);
 assert.deepEqual(own.reminders,[]);
 assert.equal((await f.api(a,goalsPath)).goals[0].nextDueAt,null);

 const old=await f.capture(b,'Capture a commitment: Pack the checklist by '+deadline.date+' at 16:00 UTC');
 const {task,person,personState,date,time,timeZone}=old.commitmentFields;
 const legacy=await f.review(b,old.version,{task,person,personState,date,time,timeZone});
 assert.equal(legacy.stage,'review');
 await f.confirm(b,legacy.version);
 const peer=await f.day(b);
 assert.equal(peer.commitments[0].fields.task,'Pack the checklist');
 assert.equal(peer.reminders[0].at,timestamp(deadline.date,'16:00'));
 assert.deepEqual((await f.day(a)).reminders,[]);
 assert.deepEqual(f.outbound,[]);
 assert.doesNotMatch(JSON.stringify((await f.db.prepare('SELECT data FROM records').all()).results),/seminar notes|checklist/);
});

test('compiled student workout routine uses exact weekly sessions and stays private',{timeout:30_000},async t=>{
 const f=await setup(t);
 const first=dateIn(1),second=dateIn(4);
 const weekly=[
  {weekday:new Date(first+'T12:00:00Z').getUTCDay(),time:'17:15',label:'Campus walk'},
  {weekday:new Date(second+'T12:00:00Z').getUTCDay(),time:'09:00',label:'Gym session'},
 ];
 const fields={title:'Campus workouts',nextStep:'Pack my gym bag',timeZone:'UTC',tone:'gentle',
  schedule:{type:'routine',slots:weekly}};
 assert.deepEqual((await f.api(a,goalsPath)).goals,[]);
 const review=await f.api(a,goalsPath,{operation:'review',...fields});
 assert.deepEqual(review.fields.schedule,fields.schedule);
 assert.equal(review.nextDueAt,timestamp(first,weekly[0].time));
 assert.deepEqual((await f.api(a,goalsPath)).goals,[],'a review alone never activates a workout');
 await f.api(b,goalsPath,{operation:'confirm',token:review.token},409);
 const saved=await f.api(a,goalsPath,{operation:'confirm',token:review.token});
 assert.equal(saved.status,'active');
 assert.equal(saved.nextDueAt,review.nextDueAt);
 assert.deepEqual(saved.schedule,fields.schedule);
 assert.equal((await f.api(a,goalsPath,{operation:'confirm',token:review.token})).id,saved.id);
 assert.deepEqual((await f.api(b,goalsPath)).goals,[]);
 await f.api(b,goalsPath,{operation:'stop',id:saved.id,version:saved.version},409);
 const {items}=await f.day(a);
 assert.equal(items.filter(item=>item.id===saved.id).length,1);
 assert.ok(items.some(item=>item.id===saved.id&&item.kind==='Workout routine'&&item.at===review.nextDueAt));
 const stopped=await f.api(a,goalsPath,{operation:'stop',id:saved.id,version:saved.version});
 assert.equal(stopped.nextDueAt,null);
 assert.equal((await f.day(a)).items.some(item=>item.id===saved.id),false);
 assert.equal(f.outbound.length,0);
});

test('compiled student merchant request saves a review and one private follow-up without contacting the merchant',{timeout:30_000},async t=>{
 const f=await setup(t),merchantPath='/api/student-workspace/merchant-requests';
 const input={kind:'refund',merchant:'Student Outfitters',recipient:'receipts@example.invalid',
  subject:'Request a refund for the hiking boots',body:'The size was different from my order. Please confirm how to return the boots.'};
 const post=(who,data,status)=>f.api(who,merchantPath,data,status);
 const list=async who=>(await f.api(who,merchantPath)).drafts;
 assert.deepEqual(await list(a),[]);
 const reviewed=await post(a,{operation:'review',...input});
 assert.equal(reviewed.phase,'review');assert.deepEqual(reviewed.fields,input);
 assert.deepEqual(await list(a),[],'review does not save a draft');
 await post(b,{operation:'confirm',token:reviewed.token,approved:true},409);
 await post(a,{operation:'confirm',token:reviewed.token,approved:false},400);
 const first=await post(a,{operation:'confirm',token:reviewed.token,approved:true});
 assert.equal(first.phase,'saved');assert.deepEqual(await list(a),[first.draft]);
 assert.deepEqual(await post(a,{operation:'status',token:reviewed.token}),first);
 assert.deepEqual(await list(b),[]);
 const when={date:dateIn(1),time:'14:00',timeZone:'UTC'};
 const setupFollowUp=(draft,slot=when)=>post(a,{operation:'reviewFollowUp',id:draft.id,version:draft.version,...slot});
 await post(a,{operation:'reviewFollowUp',id:first.draft.id,version:first.draft.version,...when,timeZone:'Unknown/Merchant'},400);
 await post(a,{operation:'reviewFollowUp',id:first.draft.id,version:first.draft.version,...when,date:'2027-02-30'},400);
 await post(b,{operation:'reviewFollowUp',id:first.draft.id,version:first.draft.version,...when},409);
 const beforeEdit=await setupFollowUp(first.draft);
 assert.equal(beforeEdit.phase,'review');assert.equal(beforeEdit.task.nextDueAt,timestamp(when.date,when.time));
 const revision=await post(a,{operation:'review',...input,body:'Please confirm the revised return instructions.',target:{id:first.draft.id,version:first.draft.version}});
 const revised=await post(a,{operation:'confirm',token:revision.token,approved:true});
 assert.equal(revised.draft.id,first.draft.id);assert.notEqual(revised.draft.version,first.draft.version);
 assert.match(revised.draft.body,/revised return/);
 assert.equal((await post(a,{operation:'followUpStatus',token:beforeEdit.token})).phase,'changed');
 assert.equal((await post(a,{operation:'confirmFollowUp',token:beforeEdit.token,approved:true})).phase,'changed');
 assert.deepEqual((await f.api(a,goalsPath)).goals,[]);
 const follow=await setupFollowUp(revised.draft),competing=await setupFollowUp(revised.draft,{...when,time:'16:00'});
 await post(b,{operation:'confirmFollowUp',token:follow.token,approved:true},409);
 await post(a,{operation:'confirmFollowUp',token:follow.token,approved:false},400);
 const kept=await post(a,{operation:'confirmFollowUp',token:follow.token,approved:true});
 assert.equal(kept.phase,'saved');assert.equal(kept.reminder.nextDueAt,timestamp(when.date,when.time));
 assert.deepEqual(await post(a,{operation:'followUpStatus',token:follow.token}),kept);
 assert.deepEqual(await post(a,{operation:'confirmFollowUp',token:competing.token,approved:true}),kept);
 const [task]= (await f.api(a,goalsPath)).goals;
 assert.equal(task.id,kept.reminder.id);assert.equal(task.workspaceOnly,true);assert.equal(task.telegram,undefined);
 const agenda=await f.day(a);
 assert.ok(agenda.items.some(item=>item.id===task.id && item.at===kept.reminder.nextDueAt));
 assert.doesNotMatch(JSON.stringify(agenda),/receipts@example|revised return/);
 assert.deepEqual((await f.api(b,goalsPath)).goals,[]);
 const stored=await f.db.prepare("SELECT data FROM records WHERE id=? AND kind='student-merchant-draft'").bind(first.draft.id).first();
 assert.ok(stored);assert.doesNotMatch(stored.data,/Student Outfitters|receipts@example|return instructions/);
 const access=(await f.api('fixture-owner','/api/student-workspace-access')).participants.find(item=>item.actor===a);
 await f.api('fixture-owner','/api/student-workspace-access',{actor:a,active:false,generation:access.generation});
 await f.api(a,merchantPath,undefined,404);
 await post(a,{operation:'status',token:revision.token},404);
 assert.deepEqual(await list(b),[]);
 assert.equal(f.outbound.length,0);
});
