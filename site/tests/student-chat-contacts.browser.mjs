import assert from 'node:assert/strict';
import test from 'node:test';
import {mountHistoricalUi,componentEntry} from './historical-ui-browser-fixture.mjs';
import {googleFixture,contactsApi} from './student-google-calendar-fixture.ts';

test('private contact card preserves a task, clears on account changes and rejects delayed replies',{timeout:50000},async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a']);f.enableContacts();
 const actor='student-a',chat='/api/student-workspace/chat';
 const call=async(operation,fields={})=>f.request(actor,contactsApi,'POST',{operation,...fields});
 const start=await call('start');
 const callback=f.approvalPath(new URL((await start.json()).url),'contact-mobile-123456');
 assert.equal((await f.request(actor,callback)).status,303);
 const review=await (await f.request(actor,contactsApi)).json();
 assert.equal((await call('confirm',{version:review.version})).status,200);
 const saved={resourceName:'people/only',names:[{displayName:'Maya Chen',metadata:{source:{type:'CONTACT'}}}],
  emailAddresses:[{value:'maya@example.test',metadata:{source:{type:'CONTACT'}}}]};
 f.peopleResponse(url=>Response.json(url.searchParams.get('query')?{results:[{person:saved}]}:{}));
 f.peopleGetResponse(()=>Response.json({...saved,metadata:{sources:[{type:'CONTACT',id:'only'}]}}));
 const task={operation:'send',requestId:crypto.randomUUID(),text:'Remind me to finish my physics report',timeZone:'Europe/London'};
 const before=await (await f.request(actor,chat,'POST',task)).json();
 assert.equal(before.review.stage,'draft');
 let hold;
 const {page,unexpected}=await mountHistoricalUi(t,{source:componentEntry('student-web-chat.tsx'),respond:async(req,url)=>{
  if(url.pathname!==chat)return;
  const response=await f.request(actor,chat,req.method(),req.postData()?req.postDataJSON():undefined);
  const body=await response.text();
  if(hold){hold.started.resolve();await hold.resume.promise;}
  return {status:response.status,contentType:'application/json',body};
 }});
 await page.setViewportSize({width:375,height:780});
 const composer=page.getByLabel('Message',{exact:true});
 const card=page.getByRole('region',{name:'Private contact result'});
 const ask=async value=>{await composer.fill(value);await page.getByRole('button',{name:'Send message',exact:true}).click();};
 try{
  const field=page.getByRole('textbox',{name:'Task',exact:true});
  await field.fill('My unsaved edit');
  await ask('Find Maya Chen in my contacts');
  await card.getByText('Maya Chen',{exact:true}).waitFor();
  assert.doesNotMatch(await card.innerText(),/maya@|people\/only/);
  await card.getByRole('button',{name:'Close result'}).click();
  assert.ok(await composer.evaluate(el=>document.activeElement===el));
  await ask('What’s Maya Chen’s email?');
  await card.getByText('maya@example.test',{exact:true}).waitFor();
  assert.equal(await field.inputValue(),'My unsaved edit');
  await page.evaluate(()=>window.dispatchEvent(new Event('oron-student-contacts-changed')));
  await card.waitFor({state:'detached'});
  await ask('What needs my attention tomorrow?');
  const brief=page.getByRole('region',{name:'Your private brief'});
  await brief.waitFor();
  await page.evaluate(()=>{const channel=new BroadcastChannel('oron-student-workspace-changed');channel.postMessage('changed');channel.close();});
  await brief.waitFor({state:'detached'});
  hold={started:Promise.withResolvers(),resume:Promise.withResolvers()};
  await ask('What’s Maya Chen’s email?');
  await hold.started.promise;
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  hold.resume.resolve();
  await page.getByText(/contact lookup changed while loading/).waitFor();
  assert.equal(await card.count(),0);
  assert.equal(await field.inputValue(),'My unsaved edit');
  assert.deepEqual(await (await f.request(actor,chat)).json(),before);
  assert.deepEqual(unexpected,[]);
 }finally{hold?.resume.resolve();}
});
