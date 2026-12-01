import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const journal='/api/student-workspace/journal',reminders=journal+'/growth-reminder',goals='/api/student-workspace/study-goals';

test('two signed students turn saved next steps into isolated reviewed private reminders', {timeout:75_000}, async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 await import('../app/api/[...path]/route.ts');
 let now=Date.parse('2026-11-27T10:00:00Z');t.mock.method(Date,'now',()=>now);
 f.allow(['student-a','student-b','student-c']);f.allowGoals(['student-a','student-b']);
 f.allowDelivery(['student-a','student-b']);
 const longStep='📚'.repeat(100);
 async function seed(actor,nextStep){
  const enabled=await f.request(actor,journal+'/preferences','POST',{enabled:true,overview:false});assert.equal(enabled.status,200);
  const view=await (await f.request(actor,journal)).json();
  const saved=await f.request(actor,journal,'POST',{date:view.today,mood:4,note:'Private reflection must not be copied.',growthGoal:'Prepare for class',nextStep});
  assert.equal(saved.status,201);return await saved.json();
 }
 const entryA=await seed('student-a',longStep),entryB=await seed('student-b','Send my outline to the group'),entryC=await seed('student-c','Review the lecture notes');
 const olderAResponse=await f.request('student-a',journal,'POST',{date:'2026-11-26',mood:3,note:'Earlier private reflection.',growthGoal:'Prepare for class',nextStep:'Check one reference',requestId:crypto.randomUUID()});assert.equal(olderAResponse.status,201);
 const path='/student-growth-reminder.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-growth-reminder-fixture',resolveId(id){if(id===path)return '\0growth-reminder';},
  load(id){if(id==='\0growth-reminder')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';import WellbeingJournal from '/app/oron-wellbeing-journal.tsx';const props=JSON.parse(document.body.dataset.props);createRoot(document.querySelector('#root')).render(document.body.dataset.owner==='true'?React.createElement(WellbeingJournal):React.createElement(StudentJournal,props));";}
 }],build:{write:false,minify:false,rollupOptions:{input:path}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let failConfirmOnce=true;
 async function open(actor,owner=false){
  const context=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await context.newPage();page.setDefaultTimeout(10_000);
  page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>{window.__goalChanged=0;window.addEventListener('oron-student-goal-changed',()=>window.__goalChanged++);});
  await page.route('https://student.example.test/',async route=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,owner?'OwnerShell':'StudentShell');
   await route.fulfill({contentType:'text/html',body:`<!doctype html><body data-owner="${owner}" data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${path}"></script></body>`});
  });
  await page.route('**'+path,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),body=request.postData()?request.postDataJSON():undefined;
   if(url.pathname===reminders){
    calls.push({actor,body});
    if(actor==='student-a'&&body?.operation==='confirm'&&failConfirmOnce){failConfirmOnce=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture confirmation acknowledgement lost.'})});return;}
   }
   const response=await f.request(actor,url.pathname+url.search,request.method(),body);
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');
  return {page,context};
 }
 const [a,b,c,owner]=await Promise.all([open('student-a'),open('student-b'),open('student-c'),open('private-owner',true)]);
 t.after(()=>Promise.all([a.context.close(),b.context.close(),c.context.close(),owner.context.close()]));
 const pageOf=p=>p.page??p;
 const entries=p=>pageOf(p).getByRole('region',{name:'Saved journal entries'});
 const row=(p,date)=>entries(p).getByRole('listitem').filter({hasText:date});
 assert.equal(await calls.length,0,'loading a journal must not create a reminder review');
 assert.equal(await row(c,entryC.date).getByRole('button',{name:/Set a private reminder/}).count(),0,'study capability gates the reminder control');
 assert.equal(await (await f.request('student-c',reminders,'POST',{operation:'review',id:entryC.id,revision:entryC.revision,title:'Review the lecture notes',date:'2027-06-30',time:'18:30',timeZone:'Europe/London'})).status,404);
 assert.equal(await owner.page.getByRole('button',{name:/Set a private reminder/}).count(),0,'owner journal defaults do not expose student reminders');
 const initialTrigger=row(a,entryA.date).getByRole('button',{name:`Set a private reminder from entry dated ${entryA.date}`});
 await initialTrigger.click();const initialForm=a.page.getByRole('region',{name:'Private next-step reminder'});await initialForm.waitFor();
 const callsBeforeCancel=calls.length;await initialForm.getByRole('button',{name:'Cancel reminder'}).click();
 await initialTrigger.evaluate(button=>new Promise(resolve=>requestAnimationFrame(()=>resolve(document.activeElement===button)))).then(value=>assert.equal(value,true,'cancel must restore focus to the reminder trigger that opened this panel'));
 assert.equal(calls.length,callsBeforeCancel,'cancelling a private reminder makes no reminder request');
 const titleA=Array.from(longStep).reduce((text,char)=>text.length+char.length<=119?text+char:text,'')+'…';
 await row(a,entryA.date).getByRole('button',{name:/Set a private reminder/}).click();
 const formA=a.page.getByRole('region',{name:'Private next-step reminder'});await formA.waitFor();
 assert.equal(await formA.getByLabel('Reminder title').inputValue(),titleA);
 assert.equal(await formA.getByLabel('Reminder time zone').inputValue(),'Europe/London');
 assert.equal(await formA.getByLabel('Reminder date',{exact:true}).inputValue(),'');assert.equal(await formA.getByLabel('Reminder time',{exact:true}).inputValue(),'');
 assert.doesNotMatch(await formA.innerText(),/Private reflection must not be copied|Prepare for class|Mood 4/);
 await formA.getByLabel('Reminder date',{exact:true}).fill('2027-06-30');
 await formA.getByLabel('Reminder time',{exact:true}).fill('18:30');
 await formA.getByLabel('Reminder time zone',{exact:true}).fill('America/New_York');
 await formA.getByRole('button',{name:'Review reminder'}).click();
 const review=formA.getByRole('region',{name:'Reminder review'});await review.waitFor();
 assert.equal((await review.locator('strong').allTextContents()).join(''),titleA);
 assert.match(await review.innerText(),/2027-06-30 · 18:30 · America\/New_York/);
 assert.equal(calls.filter(call=>call.actor==='student-a'&&call.body.operation==='review').length,1);
 const reviewBody=calls.find(call=>call.actor==='student-a'&&call.body.operation==='review').body;
 assert.deepEqual(Object.keys(reviewBody).sort(),['date','id','operation','revision','time','timeZone','title'].sort());
 assert.equal(reviewBody.id,entryA.id);assert.equal(reviewBody.revision,entryA.revision);assert.equal(reviewBody.title,titleA);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0,'review must not create a reminder');
 await review.getByRole('button',{name:'Edit reminder'}).click();
 await formA.getByLabel('Reminder time',{exact:true}).fill('19:00');
 await formA.getByRole('button',{name:'Review reminder'}).click();
 const changed=formA.getByRole('region',{name:'Reminder review'});await changed.waitFor();
 await changed.getByRole('button',{name:'Confirm and save reminder'}).click();
 await formA.getByText('This confirmation was not acknowledged. Retry the same confirmation.',{exact:false}).waitFor();
 await formA.getByRole('button',{name:'Retry same confirmation'}).click();
 await a.page.getByRole('status').filter({hasText:'Private reminder saved.'}).waitFor();
 assert.equal(await a.page.getByRole('region',{name:'Reminder review'}).count(),0,'successful save closes the reviewed copy');
 const confirmCalls=calls.filter(call=>call.actor==='student-a'&&call.body.operation==='confirm');
 assert.equal(confirmCalls.length,2);assert.equal(confirmCalls[0].body.token,confirmCalls[1].body.token,'retry must reuse the exact token');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,1);
 assert.equal(await a.page.evaluate(()=>window.__goalChanged),1,'saving should refresh Your day');
 const activeA=a.page.getByRole('region',{name:'Active reminders'});await activeA.getByRole('button',{name:'Reschedule '+titleA}).waitFor();
 await activeA.getByRole('button',{name:'Reschedule '+titleA}).click();
 await a.page.getByText('This reminder stays in your workspace.',{exact:true}).waitFor();
 assert.equal(await a.page.getByLabel('Send this reminder to my linked Telegram chat').count(),0);
 assert.deepEqual((await (await f.request('student-b',goals)).json()).goals,[]);
 assert.equal(await b.page.getByText(titleA,{exact:true}).count(),0);
 await row(b,entryB.date).getByRole('button',{name:/Set a private reminder/}).click();
 const formB=b.page.getByRole('region',{name:'Private next-step reminder'});await formB.waitFor();
 assert.equal(await formB.getByLabel('Reminder title').inputValue(),'Send my outline to the group');
 assert.equal(await formB.getByText(titleA,{exact:true}).count(),0);
 await formB.getByRole('button',{name:'Cancel reminder'}).click();
 assert.equal(await formB.getByRole('region',{name:'Reminder review'}).count(),0);
 assert.deepEqual(errors,[]);
});
