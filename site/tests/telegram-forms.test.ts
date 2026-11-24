import test from 'node:test';
import assert from 'node:assert/strict';
import {formBindingKey,isFormRequest,replyTelegramForm,startTelegramForm,type FormView,type TelegramFormDeps} from '../lib/oron/telegram-forms.ts';

function deps(options:{inspection?:{id:string;createdAt:number}|null;reply?:(input:{reviewId:string;conversationId:string;revision:number;text:string})=>Promise<FormView>}={}){
 const keys=new Map<string,string>(),sent:{chatId:string;text:string}[]=[],drafts:unknown[]=[],replies:unknown[]=[];let nextId=500;
 const value:TelegramFormDeps={keyGet:async key=>keys.get(key)??null,keySet:async(key,data)=>{keys.set(key,data);},send:async(chatId,text)=>{sent.push({chatId,text});return {message_id:nextId++};},
  latestInspection:async()=>options.inspection===undefined?{id:'inspection-1',createdAt:1000}:options.inspection,
  draft:async(_owner,input)=>{drafts.push(input);return {id:'review-1',revision:1,status:'awaiting_owner',text:'Form on lu.ma, draft 1'};},
  reply:async(_owner,input)=>{replies.push(input);return options.reply?options.reply(input):{id:'review-1',revision:input.revision+1,status:'awaiting_owner',text:`Form on lu.ma, draft ${input.revision+1}`,outcome:'edited'};},now:()=>2000};
 return {value,keys,sent,drafts,replies};
}

test('form requests are recognised in varied phrasing; questions and other intents are not',()=>{
 for(const text of ['/form','fill in the form','Please fill out this form for me','can you complete the registration form?','fill the luma form in my browser','register me on this page','rsvp on the open tab','sign me up using this form pls','draft the form I have open'])assert.equal(isFormRequest(text),true,text);
 for(const text of ['what is a form?','how do I fill in a tax form','fill me in on the news','book a table for two','add an event called form review','the form is broken','fill in the form and submit it without asking me'])assert.equal(isFormRequest(text),false,text);
});

test('a draft needs a recent companion inspection, and is bound to the sent message, chat, user and revision',async()=>{
 const none=deps({inspection:null});await startTelegramForm(none.value,'owner','100','200');
 assert.equal(none.drafts.length,0);assert.match(none.sent[0].text,/press Inspect in the Oron companion first/);
 const old=deps({inspection:{id:'i',createdAt:2000-10*60_000}});await startTelegramForm(old.value,'owner','100','200');assert.equal(old.drafts.length,0);
 const d=deps();await startTelegramForm(d.value,'owner','100','200');
 assert.deepEqual(d.drafts,[{inspectionId:'inspection-1',conversationId:'tg:100'}]);
 assert.deepEqual(JSON.parse(d.keys.get(formBindingKey('owner',500))!),{reviewId:'review-1',revision:1,chatId:'100',userId:'200'});
});

test('a reply uses the revision of the message it answers; each edit binds a new message',async()=>{
 const d=deps();await startTelegramForm(d.value,'owner','100','200');
 assert.equal(await replyTelegramForm(d.value,'owner','100','200',499,'yes'),false);
 assert.equal(await replyTelegramForm(d.value,'owner','100','200',500,'email is a@example.test'),true);
 assert.deepEqual(d.replies[0],{reviewId:'review-1',conversationId:'tg:100',revision:1,text:'email is a@example.test'});
 assert.equal(JSON.parse(d.keys.get(formBindingKey('owner',501))!).revision,2);
 // Replying to the first draft again still carries revision 1, which the review store refuses as stale.
 await replyTelegramForm(d.value,'owner','100','200',500,'yes');
 assert.equal((d.replies[1] as {revision:number}).revision,1);
});

test('another chat or user cannot answer a draft; other owners have no binding',async()=>{
 const d=deps();await startTelegramForm(d.value,'owner','100','200');
 assert.equal(await replyTelegramForm(d.value,'owner','999','200',500,'yes'),true);
 assert.equal(await replyTelegramForm(d.value,'owner','100','201',500,'yes'),true);
 assert.equal(await replyTelegramForm(d.value,'other','100','200',500,'yes'),false);
 assert.equal(d.replies.length,0);assert.match(d.sent.at(-1)!.text,/belongs to another chat/);
});

test('outcomes read plainly: no fabricated submission, no em dash, no trailing full stop, no internal errors leaked',async()=>{
 const run=async(view:Partial<FormView>|Error)=>{const d=deps({reply:async()=>{if(view instanceof Error)throw view;return {id:'review-1',revision:1,status:'approved',text:'You press the final button yourself',...view};}});await startTelegramForm(d.value,'owner','100','200');await replyTelegramForm(d.value,'owner','100','200',500,'yes');return {text:d.sent.at(-1)!.text,keys:d.keys.size};};
 const approved=await run({outcome:'approved'});
 assert.match(approved.text,/you check it and press the final button yourself$/);assert.equal(/submitted|booked|registered/i.test(approved.text),false);assert.equal(approved.keys,1);
 assert.match((await run({outcome:'approved',text:'fill and submit this test form'})).text,/fill and submit the test form now$/);
 assert.equal((await run({outcome:'declined',status:'declined'})).text,'Dropped, nothing was filled');
 assert.match((await run({outcome:'unclear',status:'awaiting_owner'})).text,/^Not sure what to change/);
 assert.equal((await run(Object.assign(new Error('Still missing: Email.'),{status:409}))).text,'Still missing: Email');
 assert.equal((await run(new Error('D1_ERROR: secret table detail'))).text,'I couldn’t finish that form step, nothing was filled');
 for(const view of [{outcome:'approved'},{outcome:'declined'},{outcome:'unclear'}]){const text=(await run(view)).text;assert.equal(/—|\.$/.test(text),false);}
});
