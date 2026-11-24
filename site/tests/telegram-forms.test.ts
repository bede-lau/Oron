import test from 'node:test';
import assert from 'node:assert/strict';
import {formBindingKey,formRequestUrl,isFormRequest,replyTelegramForm,startTelegramForm,type FormView,type TelegramFormDeps} from '../lib/oron/telegram-forms.ts';

const URL='https://lu.ma/event-abc';
function deps(options:{draftError?:Error;reply?:(input:{reviewId:string;conversationId:string;revision:number;text:string})=>Promise<FormView>}={}){
 const keys=new Map<string,string>(),sent:{chatId:string;text:string}[]=[],drafts:unknown[]=[],replies:unknown[]=[];let nextId=500;
 const value:TelegramFormDeps={keyGet:async key=>keys.get(key)??null,keySet:async(key,data)=>{keys.set(key,data);},send:async(chatId,text)=>{sent.push({chatId,text});return {message_id:nextId++};},
  reviewLink:id=>`https://oron.example/browser?review=${id}`,
  draft:async(_owner,input)=>{drafts.push(input);if(options.draftError)throw options.draftError;return {id:'review-1',revision:1,status:'awaiting_owner',text:'Form on lu.ma, draft 1'};},
  reply:async(_owner,input)=>{replies.push(input);return options.reply?options.reply(input):{id:'review-1',revision:input.revision+1,status:'awaiting_owner',text:`Form on lu.ma, draft ${input.revision+1}`,outcome:'edited'};},now:()=>2000};
 return {value,keys,sent,drafts,replies};
}

test('form requests are recognised in varied phrasing; questions and other intents are not',()=>{
 for(const text of ['/form','/form https://lu.ma/x','fill in the form','Please fill out this form for me','can you complete the registration form?','fill the luma form in my browser','register me on this page','rsvp on the open tab','sign me up using this form pls','draft the form I have open'])assert.equal(isFormRequest(text),true,text);
 for(const text of ['what is a form?','how do I fill in a tax form','fill me in on the news','book a table for two','add an event called form review','the form is broken','fill in the form and submit it without asking me'])assert.equal(isFormRequest(text),false,text);
});

test('the exact address is taken from the request; a request without one asks for it',async()=>{
 assert.equal(formRequestUrl('fill in https://lu.ma/event-abc?x=1.'),'https://lu.ma/event-abc?x=1');
 assert.equal(formRequestUrl('/form https://lu.ma/event-abc'),'https://lu.ma/event-abc');
 assert.equal(formRequestUrl('please register me for https://lu.ma/event-abc'),'https://lu.ma/event-abc');
 for(const text of ['what is https://lu.ma/event-abc about?','summarise https://lu.ma/event-abc','fill in http://lu.ma/event-abc','fill in the form','https://lu.ma/event-abc looks fun, book dinner after'])assert.equal(formRequestUrl(text),null,text);
 assert.equal(isFormRequest('rsvp to https://lu.ma/event-abc'),true);assert.equal(isFormRequest('check https://lu.ma/event-abc'),false);
 const none=deps();await startTelegramForm(none.value,'owner','100','200',null);
 assert.equal(none.drafts.length,0);assert.match(none.sent[0].text,/full address/);
 const d=deps();await startTelegramForm(d.value,'owner','100','200',URL);
 assert.deepEqual(d.drafts,[{url:URL,conversationId:'tg:100'}]);
 assert.deepEqual(JSON.parse(d.keys.get(formBindingKey('owner',500))!),{reviewId:'review-1',revision:1,chatId:'100',userId:'200'});
});

test('pairing, inspection and mismatch fallbacks are passed on plainly and bind nothing',async()=>{
 for(const [code,message] of [['needs_pairing','No browser is paired yet. Open Oron’s Browser companion page, pair your browser, then inspect the form.'],['url_mismatch','The form your browser last inspected is a different page.']]){
  const d=deps({draftError:Object.assign(new Error(message),{status:409,code})});await startTelegramForm(d.value,'owner','100','200',URL);
  assert.equal(d.sent[0].text,message.replace(/\.$/,''));assert.equal(d.keys.size,0);
 }
});

test('a reply uses the revision of the message it answers; each edit binds a new message',async()=>{
 const d=deps();await startTelegramForm(d.value,'owner','100','200',URL);
 assert.equal(await replyTelegramForm(d.value,'owner','100','200',499,'yes'),false);
 assert.equal(await replyTelegramForm(d.value,'owner','100','200',500,'email is a@example.test'),true);
 assert.deepEqual(d.replies[0],{reviewId:'review-1',conversationId:'tg:100',revision:1,text:'email is a@example.test'});
 assert.equal(JSON.parse(d.keys.get(formBindingKey('owner',501))!).revision,2);
 // Replying to the first draft again still carries revision 1, which the review store refuses as stale.
 await replyTelegramForm(d.value,'owner','100','200',500,'yes');
 assert.equal((d.replies[1] as {revision:number}).revision,1);
});

test('another chat or user cannot answer a draft; other owners have no binding',async()=>{
 const d=deps();await startTelegramForm(d.value,'owner','100','200',URL);
 assert.equal(await replyTelegramForm(d.value,'owner','999','200',500,'yes'),true);
 assert.equal(await replyTelegramForm(d.value,'owner','100','201',500,'yes'),true);
 assert.equal(await replyTelegramForm(d.value,'other','100','200',500,'yes'),false);
 assert.equal(d.replies.length,0);assert.match(d.sent.at(-1)!.text,/belongs to another chat/);
});

test('outcomes read plainly: no fabricated submission, no em dash, no trailing full stop, no internal errors leaked',async()=>{
 const run=async(view:Partial<FormView>|Error)=>{const d=deps({reply:async()=>{if(view instanceof Error)throw view;return {id:'review-1',revision:1,status:'approved',text:'You press the final button yourself',...view};}});await startTelegramForm(d.value,'owner','100','200',URL);await replyTelegramForm(d.value,'owner','100','200',500,'yes');return {text:d.sent.at(-1)!.text,keys:d.keys.size};};
 const approved=await run({outcome:'approved'});
 assert.match(approved.text,/That tab can’t send anything, so open the form in a fresh tab and enter it yourself\. Copy-ready values are in Oron\nhttps:\/\/oron\.example\/browser\?review=review-1$/);assert.equal(/submitted|booked|registered/i.test(approved.text),false);assert.equal(approved.keys,1);
 assert.match((await run({outcome:'approved',text:'fill and submit this test form'})).text,/fill and submit the test form now$/);
 assert.equal((await run({outcome:'declined',status:'declined'})).text,'Dropped, nothing was filled');
 assert.match((await run({outcome:'unclear',status:'awaiting_owner'})).text,/^Not sure what to change/);
 assert.equal((await run(Object.assign(new Error('Still missing: Email.'),{status:409}))).text,'Still missing: Email');
 assert.equal((await run(new Error('D1_ERROR: secret table detail'))).text,'I couldn’t finish that form step, nothing was filled');
 const masked=await run(Object.assign(new Error('hidden'),{status:409,code:'needs_exact_review'}));
 assert.match(masked.text,/I can’t take a yes in chat\. Check the exact values and approve in Oron\nhttps:\/\/oron\.example\/browser\?review=review-1$/);
 for(const view of [{outcome:'approved'},{outcome:'declined'},{outcome:'unclear'}]){const text=(await run(view)).text;assert.equal(/—|\.$/.test(text),false);}
});
