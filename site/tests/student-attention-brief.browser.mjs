import assert from 'node:assert/strict';
import test from 'node:test';
import {mountHistoricalUi,componentEntry} from './historical-ui-browser-fixture.mjs';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

test('a phone brief is temporary, expands only the selected sources and keeps an unsent draft',{timeout:45000},async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);f.enableMail();
 const actor='student-a',chat='/api/student-workspace/chat',account='mobile-student-123456';
 await f.connect(actor,'mobile-agenda');
 const start=await f.request(actor,mailApi,'POST',{operation:'start'});
 const callback=f.approvalPath(new URL((await start.json()).url),account);
 assert.equal((await f.request(actor,callback)).status,303);
 const review=await (await f.request(actor,mailApi)).json();
 assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
 const before=await (await f.request(actor,chat)).json();
 const requests=[];
 let hold;
 const {page,unexpected}=await mountHistoricalUi(t,{source:componentEntry('student-web-chat.tsx'),respond:async(req,url)=>{
  if(url.pathname!==chat)return;
  const input=req.postData()?req.postDataJSON():undefined;
  const response=await f.request(actor,chat,req.method(),input);
  requests.push([input?.operation??'load',response.status]);
  const body=await response.text();
  if(hold){hold.started.resolve();await hold.resume.promise;}
  return {status:response.status,contentType:'application/json',body};
 }});
 await page.setViewportSize({width:375,height:780});
 const composer=page.getByLabel('Message',{exact:true});
 const brief=page.getByRole('region',{name:'Your private brief'});
 const button=name=>page.getByRole('button',{name,exact:true});
 const ask=async value=>{await composer.fill(value);await button('Send message').click();};
 const clear=()=>page.evaluate(()=>window.dispatchEvent(new Event('oron-student-gmail-changed')));
 try{
  await ask('What needs my attention tomorrow?');
  await brief.getByRole('heading',{name:/Tomorrow/}).waitFor();
  assert.equal(f.mailCalls.length,0);
  assert.doesNotMatch(await brief.innerText(),/mobile-agenda|mobile-student/);
  const draft='Unsent message about my timetable';
  await composer.fill(draft);
  await button('Check Google Calendar').click();
  await brief.getByText('Seminar mobile-agenda',{exact:true}).waitFor();
  assert.equal(f.mailCalls.length,0);assert.equal(await composer.inputValue(),draft);
  await button('Refresh Calendar and check Inbox').click();
  await brief.getByText('Review <b>notes</b>',{exact:true}).waitFor();
  assert.match(await brief.innerText(),/mobile-student-123456@example.test/);
  assert.equal(await brief.locator('b').count(),0);
  assert.equal(f.contentCalls.length,0);assert.equal(await composer.inputValue(),draft);
  await clear();await brief.waitFor({state:'detached'});
  await ask('Show my brief today with Gmail');
  await brief.getByText('Review <b>notes</b>',{exact:true}).waitFor();
  assert.doesNotMatch(await brief.innerText(),/Seminar mobile-agenda/);
  await button('Close brief').click();await brief.waitFor({state:'detached'});
  assert.equal(await composer.evaluate(field=>field===document.activeElement),true);
  hold={started:Promise.withResolvers(),resume:Promise.withResolvers()};
  await ask('Show my brief today with Gmail');
  await hold.started.promise;
  await clear();hold.resume.resolve();
  await page.getByText(/brief changed while loading/).waitFor();
  assert.equal(await brief.count(),0);
  assert.deepEqual(await (await f.request(actor,chat)).json(),before);
  assert.deepEqual(unexpected,[]);assert.ok(requests.every(([,status])=>status===200));
 }finally{hold?.resume.resolve();t.diagnostic('Local signed requests '+JSON.stringify(requests));}
});
