import assert from 'node:assert/strict';
import test from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';

const chat='/api/student-workspace/chat';
const day='/api/student-workspace/day';
const goals='/api/student-workspace/study-goals';
const access='/api/student-workspace-access';
const actor='student-a';

type Fields={task:string;person:string;personState:'named'|'none';date:string;time:string;timeZone:string};
type OpenCommitment={id:string;version:string;task:string;person:string;date:string;time:string;timeZone:string;overdue:boolean};
type OpenCommitments={filter:'all'|'overdue'|'today'|'tomorrow'|'person';person?:string;items:OpenCommitment[]};
type Chat={messages:{id:string;role:'user'|'assistant';text:string}[];review:null|{id:string;stage:'draft'|'ready';expiresAt:number;fields:Fields};openCommitments?:OpenCommitments};
type Goal={id:string;version:string;title:string};

async function body<T>(request:Promise<Response>,status=200){
 const response=await request;assert.equal(response.status,status,await response.clone().text());return await response.json() as T;
}

function send(text:string,timeZone='Europe/London'){
 return {operation:'send',requestId:crypto.randomUUID(),text,timeZone};
}

async function chatPost(f:ReturnType<typeof studentFixture>,who:string,text:string,timeZone='Europe/London'){
 return body<Chat>(f.request(who,chat,'POST',send(text,timeZone)));
}

async function saveCommitment(f:ReturnType<typeof studentFixture>,text:string,fields:Fields){
 const draft=await chatPost(f,actor,text,fields.timeZone);
 assert.equal(draft.review?.stage,'draft');assert.deepEqual(draft.review?.fields,fields);
 const ready=await body<Chat>(f.request(actor,chat,'POST',{operation:'review',reviewId:draft.review!.id,fields}));
 assert.equal(ready.review?.stage,'ready');
 const saved=await body<Chat>(f.request(actor,chat,'POST',{operation:'confirm',reviewId:ready.review!.id}));
 assert.equal(saved.review,null);
}

async function readOpen(f:ReturnType<typeof studentFixture>,who:string,text:string,timeZone='Europe/London'){
 const result=await chatPost(f,who,text,timeZone);
 assert.ok(result.openCommitments,'an open-commitment question returns the ordinary chat envelope plus its ephemeral result');
 return {chat:result,open:result.openCommitments};
}

test('signed web chat lists only unfinished private commitments for natural open-work questions',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 let now=Date.parse('2090-01-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const overdue:Fields={task:'send her the notes',person:'Maya Chen',personState:'named',date:'2090-01-11',time:'17:15',timeZone:'America/New_York'};
 const boundary:Fields={task:'Upload the draft',person:'',personState:'none',date:'2090-01-11',time:'19:30',timeZone:'America/New_York'};
 const tomorrow:Fields={task:'Submit lab report',person:'',personState:'none',date:'2090-01-13',time:'09:30',timeZone:'Europe/London'};
 const later:Fields={task:'call her',person:'Maya Chen',personState:'named',date:'2090-01-14',time:'10:00',timeZone:'Europe/London'};
 await saveCommitment(f,'I promised Maya Chen I would send her the notes by 2090-01-11 at 17:15 America/New_York.',overdue);
 await saveCommitment(f,'Capture a commitment: Upload the draft by 2090-01-11 at 19:30 America/New_York.',boundary);
 await saveCommitment(f,'Capture a commitment: Submit lab report by 2090-01-13 at 09:30 Europe/London.',tomorrow);
 await saveCommitment(f,'I promised Maya Chen I would call her by 2090-01-14 at 10:00 Europe/London.',later);

 const plain=await body<{stage:string;version:string}>(f.request(actor,day,'POST',{text:'Remind me to read the handbook tomorrow at 15:00',timeZone:'Europe/London'}));
 assert.equal(plain.stage,'review');assert.equal((await body<{stage:string}>(f.request(actor,day,'POST',{text:'confirm reminder',version:plain.version}))).stage,'saved');
 const goalReview=await body<{token:string}>(f.request(actor,goals,'POST',{operation:'review',title:'Practise algebra',nextStep:'Try one equation',schedule:{type:'daily',time:'18:00'},tone:'gentle',timeZone:'Europe/London'}));
 await body<Goal>(f.request(actor,goals,'POST',{operation:'confirm',token:goalReview.token}));

 now=Date.parse('2090-01-12T12:00:00Z');
 const history=await body<Chat>(f.request(actor,chat));
 const all=await readOpen(f,actor,"What haven't I finished?");
 const expected=({task,person,date,time,timeZone}:Fields,overdue:boolean)=>({task,person,date,time,timeZone,overdue});
 assert.equal(all.open.filter,'all');assert.deepEqual(all.open.items.map(({task,person,date,time,timeZone,overdue})=>({task,person,date,time,timeZone,overdue})),[
  expected(overdue,true),expected(boundary,true),expected(tomorrow,false),expected(later,false),
 ]);
 assert.deepEqual(all.chat.messages,history.messages);assert.equal(all.chat.review,null,'a read does not create a draft or a chat turn');
 assert.deepEqual((await readOpen(f,actor,'Show my unfinished commitments')).open.items,all.open.items);
 assert.deepEqual((await readOpen(f,actor,'What’s overdue?')).open,{filter:'overdue',items:[all.open.items[0],all.open.items[1]]});
 assert.deepEqual((await readOpen(f,actor,'What do I owe Maya Chen?')).open,{filter:'person',person:'Maya Chen',items:[all.open.items[0],all.open.items[3]]});
 assert.deepEqual((await readOpen(f,actor,"What's due tomorrow?")).open,{filter:'tomorrow',items:[all.open.items[2]]});
 assert.deepEqual((await readOpen(f,actor,"What's due today?")).open,{filter:'today',items:[all.open.items[1]]},'the request zone converts a New York date across its local-day boundary');
 assert.deepEqual((await readOpen(f,'student-b','What haven’t I finished?')).open,{filter:'all',items:[]},'another student cannot read this scope');
 assert.deepEqual(await body<Chat>(f.request(actor,chat)),history,'questions are not persisted in the chat transcript');

 const review=await body<{id:string;version:string;review:string;token:string}>(f.request(actor,day,'POST',{operation:'review-commitment-change',id:all.open.items[3]!.id,version:all.open.items[3]!.version,action:'complete'}));
 assert.deepEqual(await body<{saved:true}>(f.request(actor,day,'POST',{operation:'confirm-commitment-change',...review})),{saved:true});
 assert.deepEqual((await readOpen(f,actor,'What do I owe Maya Chen?')).open.items,[all.open.items[0]],'completed commitments disappear from unfinished reads');
});

test('an open-commitment read preserves the active draft and is refused after signed access revocation',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals([actor]);
 let now=Date.parse('2090-01-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const fields:Fields={task:'send the slides',person:'Maya',personState:'named',date:'2090-01-12',time:'16:00',timeZone:'Europe/London'};
 await saveCommitment(f,'I promised Maya I would send the slides by 2090-01-12 at 16:00 Europe/London.',fields);
 const draft=await chatPost(f,actor,'Capture a commitment: Draft an essay by 2090-01-13 at 16:00 Europe/London.');
 assert.equal(draft.review?.stage,'draft');
 now=Date.parse('2090-01-11T12:00:00Z');
 const read=await readOpen(f,actor,'Show my unfinished commitments');
 assert.deepEqual(read.chat.review,draft.review,'the lookup is read-only while a separate review is open');
 assert.deepEqual(read.chat.messages,draft.messages);
 const revoked=await f.request('private-owner',access,'POST',{actor,active:false,generation:null});assert.equal(revoked.status,200);
 const denied=await f.request(actor,chat,'POST',send("What haven't I finished?"));assert.equal(denied.status,404,await denied.text());
});
