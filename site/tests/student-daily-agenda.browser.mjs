import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {setupAgendaCalendar} from './student-agenda-calendar-fixture.ts';

import {tickHeaders} from '../../scheduler-service/index.mjs';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/daily-agenda';
const goals='/api/student-workspace/study-goals';
const day='/api/student-workspace/day';

test('two signed students review separate schedules, recover their exact approval and stop, and see a dated private count-only receipt',async t=>{
 const f=await studentTelegramFixture(),calendar=setupAgendaCalendar(f);t.after(f.close);
 const {POST}=await import('../app/api/[...path]/route.ts');
 let now=Date.parse('2027-04-12T07:00:00Z'),dropAck=null,dropActor='student-a',failRead=null;
 t.mock.method(Date,'now',()=>now);
 const secret='student-aggregate-day-brief-scheduler-fixture-'.repeat(2);
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 await f.link('student-a',101);await f.link('student-b',202);
 await calendar.connect('student-a','fixture-calendar-A');await calendar.connect('student-b','fixture-calendar-B');
 const calls=[];
 async function post(actor,body){const r=await f.request(actor,goals,'POST',body);assert.equal(r.status,200);return r.json();}
 async function save(actor,title,send){
  const proposal=await post(actor,{operation:'review',title,nextStep:'Read the first page',schedule:{type:'daily',time:'18:00'},timeZone:'Europe/London',tone:'gentle'});
  const saved=await post(actor,{operation:'confirm',token:proposal.token});
  if(send)await post(actor,{operation:'enableTelegram',id:saved.id,version:saved.version});
 }
 async function saveCommitment(actor,text){
  const startResponse=await f.request(actor,day,'POST',{text,timeZone:'Europe/London'});assert.equal(startResponse.status,200);
  const start=await startResponse.json();assert.equal(start.stage,'pending');assert.ok(start.commitmentFields);
  const reviewResponse=await f.request(actor,day,'POST',{operation:'review-commitment',version:start.version,fields:{...start.commitmentFields,followUp:undefined}});assert.equal(reviewResponse.status,200);
  const review=await reviewResponse.json();assert.equal(review.stage,'review');
  const savedResponse=await f.request(actor,day,'POST',{text:'confirm reminder',version:review.version});assert.equal(savedResponse.status,200);
  assert.equal((await savedResponse.json()).stage,'saved');
 }
 await save('student-a','Amber geology seminar',true);await save('student-a','Hidden exam accommodation',false);
 await save('student-b','Indigo philosophy notes',true);
 const state=async actor=>(await (await f.request(actor,endpoint)).json());
 async function tick(){
  const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-agenda-fixture'}),body:'{}'}));assert.equal(r.status,200);
 }
 const entry='/student-daily-agenda.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-daily-agenda',resolveId(id){if(id===entry)return '\0student-daily-agenda';},
  load(id){if(id==='\0student-daily-agenda')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await ctx.newPage();
  page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(String(e)));
  await page.route('https://student.example.test/',async r=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),res=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   const result=await res.text(),body=req.postData()?req.postDataJSON():null;
   if(new URL(req.url()).pathname===endpoint){
    calls.push({actor,body,result});
    if(actor===failRead&&!body){failRead=null;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Temporary status outage.'})});return;}
    if(actor===dropActor&&body?.operation===dropAck&&res.ok){dropAck=null;await route.abort('failed');return;}
   }
   await route.fulfill({status:res.status,contentType:'application/json',body:result}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');
  try{await page.getByRole('heading',{name:'Your student workspace'}).waitFor();}
  catch(error){throw new Error(`Student workspace did not render: ${errors.join(' | ')||String(error)}`);}
  return page;
 }

 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const card=p=>p.getByRole('region',{name:'Daily agenda',exact:true});
 const preview=p=>card(p).getByRole('region',{name:'Review daily agenda'});
 const currentButton=(p,name)=>card(p).getByRole('button',{name,exact:true});
 const getCalls=(actor,op)=>calls.filter(c=>c.actor===actor&&c.body?.operation===op);
 async function setup(p,day,time,zone,actor,suffix,calendar=false,commitments=false){
  await card(p).getByLabel('Agenda covers').selectOption(day);await card(p).getByLabel('Daily delivery time').fill(time);
  await card(p).getByLabel('Agenda time zone').fill(zone);
  const calendarChoice=card(p).getByLabel('Include a Google Calendar event count');
  if(calendar)await calendarChoice.check();
  const commitmentChoice=card(p).getByLabel('Include counts-only open commitments');
  if(commitments)await commitmentChoice.check();
  assert.equal(await commitmentChoice.getAttribute('aria-describedby'),'daily-agenda-commitment-scope');
  await currentButton(p,'Review daily agenda').press('Enter');
  await preview(p).getByRole('heading',{name:'Review daily agenda'}).waitFor();
  await p.waitForFunction(()=>document.activeElement?.tagName==='H4'&&document.activeElement?.textContent==='Review daily agenda');
  const response=JSON.parse(getCalls(actor,'review').at(-1).result);
  assert.equal(getCalls(actor,'review').at(-1).body.includeCalendar,calendar?true:undefined);
  assert.equal(getCalls(actor,'review').at(-1).body.includeCommitments,commitments?true:undefined);
  assert.equal(response.includeCommitments,commitments?true:undefined);
  assert.equal(response.time,time);assert.equal(response.timeZone,zone);assert.equal(response.chatSuffix,suffix);
  await preview(p).getByText(response.sample,{exact:true}).waitFor();assert.ok(response.sample.length>0);
  assert.doesNotMatch(response.sample,/Amber geology|accommodation|Indigo philosophy|first page|Maya Example|blue worksheet|Jamie Example|green worksheet/i);
  assert.match(await preview(p).innerText(),new RegExp('chat ending in '+suffix));
  if(commitments){
   assert.match(await preview(p).innerText(),/one open-commitment count for deadlines due by the end of the selected day, including overdue items, and follow-ups scheduled that day/i);
   assert.match(response.sample,/\b1\b.*commitment|commitment.*\b1\b/i);
   assert.doesNotMatch(await preview(p).innerText(),/Maya Example|blue worksheet|Jamie Example|green worksheet/i);
  }else assert.doesNotMatch(await preview(p).innerText(),/counts-only open commitments section|open commitment/i);
  if(calendar){
   assert.equal(response.includeCalendar,true);assert.equal(response.calendarAccount,'ndar-A');
   assert.match(await preview(p).innerText(),/Google Calendar account ending in ndar-A/);
   assert.match(await preview(p).innerText(),/checked at scheduled delivery\. The message shows the event count or tells you if Calendar is unavailable\./);
  }
  assert.equal(await preview(p).locator('time').first().getAttribute('datetime'),new Date(response.nextAt).toISOString());
  return response;
 }
 await saveCommitment('student-a','I promised Maya Example I would send the blue worksheet by today at 14:00');
 await saveCommitment('student-b','I promised Jamie Example I would send the green worksheet by tomorrow at 14:00');
 const ra=await setup(a,'today','10:00','Europe/London','student-a','101',true,true);
 const rb=await setup(b,'tomorrow','11:45','Europe/Paris','student-b','202');
 assert.equal(calendar.calls.length,0,'Calendar is not read during review.');
 assert.equal((await state('student-a')).enabled,false);assert.equal((await state('student-b')).enabled,false);assert.equal(f.sends.length,0);
 const wrong=await f.request('student-b',endpoint,'POST',{operation:'confirm',token:ra.token});assert.ok([400,404,409].includes(wrong.status));
 dropAck='confirm';await preview(a).getByRole('button',{name:'Confirm daily agenda'}).press('Enter');
 const retry=currentButton(a,'Retry same approval');await retry.waitFor();const applied=await state('student-a');
 assert.equal(applied.enabled,true);assert.equal(applied.version,ra.version);assert.equal(applied.includeCommitments,true);
 failRead='student-a';await currentButton(a,'Refresh agenda status').click();
 await card(a).getByRole('alert').filter({hasText:'Temporary status outage.'}).waitFor();
 await retry.press('Enter');
 await currentButton(a,'Stop daily agenda').waitFor();await a.waitForFunction(()=>document.activeElement?.id==='daily-agenda-heading');
 assert.match(await card(a).innerText(),/Includes counts only for unfinished commitments due by the agenda date \(including overdue\) or follow-ups scheduled that day\. Titles and people stay in Your day\./);
 assert.deepEqual(getCalls('student-a','confirm').map(c=>c.body.token),[ra.token,ra.token]);
 assert.equal((await state('student-a')).version,applied.version);
 dropActor='student-b';dropAck='confirm';await preview(b).getByRole('button',{name:'Confirm daily agenda'}).click();
 await currentButton(b,'Retry same approval').waitFor();await currentButton(b,'Refresh agenda status').click();await currentButton(b,'Stop daily agenda').waitFor();
 assert.equal(await currentButton(b,'Retry same approval').count(),0);assert.equal(getCalls('student-b','confirm').length,1);
 assert.equal((await state('student-b')).nextAt,rb.nextAt);assert.equal(f.sends.length,0);
 now=ra.nextAt;await tick();await tick();
 assert.deepEqual(f.sends.map(s=>s.chatId),['101']);
 assert.equal(f.sends[0].text,ra.sample+' · 1 Google Calendar event');assert.doesNotMatch(f.sends[0].text,/Amber geology|accommodation|Indigo philosophy|first page|Private fixture event/i);
 assert.doesNotMatch(f.sends[0].text,/Maya Example|blue worksheet|Jamie Example|green worksheet/i);
 assert.match(f.sends[0].text,/\b1\b.*commitment|commitment.*\b1\b/i);
 await currentButton(a,'Refresh agenda status').click();await card(a).getByText(/Open commitments checked · Commitments checked/).waitFor();
 const firstReceipt=(await state('student-a')).latest;assert.equal(firstReceipt.calendarStatus,'checked');assert.equal(firstReceipt.calendarCheckedAt,now);assert.equal(firstReceipt.commitmentStatus,'checked');assert.equal(firstReceipt.commitmentCheckedAt,now);assert.equal(calendar.calls.length,1);
 assert.equal((await state('student-a')).includeCommitments,true);assert.equal((await state('student-b')).includeCommitments,undefined);
 await currentButton(a,'Change daily agenda').click();await card(a).getByLabel('Include a Google Calendar event count').waitFor();
 assert.equal(await card(a).getByLabel('Include a Google Calendar event count').isChecked(),true);
 assert.equal(await card(a).getByLabel('Include counts-only open commitments').isChecked(),true);
 await card(a).getByLabel('Include counts-only open commitments').uncheck();
 await card(a).getByLabel('Include a Google Calendar event count').uncheck();await currentButton(a,'Review daily agenda').click();await preview(a).waitFor();
 const optOutReview=JSON.parse(getCalls('student-a','review').at(-1).result);
 assert.equal(getCalls('student-a','review').at(-1).body.includeCalendar,undefined);assert.equal(optOutReview.includeCalendar,undefined);
 assert.equal(getCalls('student-a','review').at(-1).body.includeCommitments,undefined);assert.equal(optOutReview.includeCommitments,undefined);
 assert.doesNotMatch(await preview(a).innerText(),/Google Calendar account|event count is sent|counts-only open commitments section/);
 await preview(a).getByRole('button',{name:'Edit agenda review'}).click();
 assert.equal((await state('student-b')).includeCalendar,undefined);
 await currentButton(a,'Refresh agenda status').click();await card(a).getByText(/Last delivery day.*Sent to your private chat/).waitFor();
 assert.equal((await state('student-a')).latest.status,'sent');assert.equal((await state('student-b')).latest,null);
 dropActor='student-a';dropAck='stop';await currentButton(a,'Stop daily agenda').press('Enter');
 const retryStop=currentButton(a,'Retry same stop request');await retryStop.waitFor();
 assert.equal((await state('student-a')).enabled,false);
 await currentButton(a,'Refresh agenda status').click();await card(a).getByText('Daily agenda is off.',{exact:true}).waitFor();
 assert.equal(await retryStop.count(),0);assert.equal(getCalls('student-a','stop').length,1);
 now=rb.nextAt;await tick();assert.deepEqual(f.sends.map(s=>s.chatId),['101','202']);assert.equal(f.sends[1].text,rb.sample);
 await a.reload();await card(a).getByText('Daily agenda is off.',{exact:true}).waitFor();assert.equal(await currentButton(a,'Stop daily agenda').count(),0);
 await currentButton(b,'Refresh agenda status').click();await card(b).getByText(/Last delivery day.*Sent to your private chat/).waitFor();
 dropActor='student-b';dropAck='stop';await currentButton(b,'Stop daily agenda').click();await currentButton(b,'Retry same stop request').press('Enter');
 await card(b).getByText('Daily agenda is off.',{exact:true}).waitFor();
 const stops=getCalls('student-b','stop');assert.equal(stops.length,2);assert.deepEqual(stops[0].body,stops[1].body);
 await setup(a,'today','10:00','Europe/London','student-a','101');
 dropActor='student-a';dropAck='confirm';await preview(a).getByRole('button',{name:'Confirm daily agenda'}).click();await retry.waitFor();
 const current=await state('student-a'),same=await (await f.request('student-a',endpoint,'POST',{operation:'review',version:current.version,day:'today',time:'10:00',timeZone:'Europe/London'})).json();
 const replacement=await f.request('student-a',endpoint,'POST',{operation:'confirm',token:same.token});assert.equal(replacement.status,200);assert.notEqual((await replacement.json()).version,current.version);
 await currentButton(a,'Refresh agenda status').click();await card(a).getByText('Showing the current saved setting.').waitFor();await retry.waitFor();
 f.allowDelivery(['student-b']);await currentButton(a,'Refresh agenda status').click();await card(a).getByRole('alert').waitFor();
 assert.equal(await retry.count(),0);assert.doesNotMatch(await card(a).innerText(),/chat ending in 101|Last delivery day/);
 assert.deepEqual(errors,[]);
});
