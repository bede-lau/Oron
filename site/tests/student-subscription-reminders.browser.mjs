import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('student subscription renewal reminders use reviewed London snapshots and recover safely',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:'["student-a","student-b"]',STUDENT_STUDY_GOAL_PARTICIPANTS:'["student-a"]'});
 const now=Date.parse('2032-02-01T08:00:00Z');t.mock.method(Date,'now',()=>now);
 const endpoint='/api/student-workspace/spending-ledger/subscriptions',scriptId='/private-subscriptions.js',entry='student-subscription-reminders-fixture';
 async function add(actor,name,billingDate,cadence='monthly'){
  const id=crypto.randomUUID(),fields={name,amount:'9.99',currency:'GBP',billingDate,cadence};
  const draft=await (await f.request(actor,endpoint,'POST',{operation:'review',action:'add',id,expectedVersion:null,fields})).json();
  await f.request(actor,endpoint,'POST',{operation:'confirm',confirmed:true,token:draft.token});
  return id;
 }
 const monthlyId=await add('student-a','Monthly service','2032-01-31');
 const annualId=await add('student-a','Annual service','2032-02-15');
 await add('student-b','Other student service','2032-02-20');
 const out=await build({root:process.cwd(),configFile:false,logLevel:'error',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-subscription-reminder-fixture',resolveId(id){if(id===entry)return '\0'+entry;},
  load(id){if(id==='\0'+entry)return "import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-subscriptions.tsx';createRoot(document.querySelector('main')).render(React.createElement(Panel,{month:'2032-02'}));";},
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(out)?out[0]:out).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],confirmBodies=[],reviewBodies=[],requests=[];let firstConfirm=true,holdConfirm=false,confirmStarted,releaseConfirm;
 const confirmGate=new Promise(resolve=>{confirmStarted=resolve;});
 const confirmRelease=new Promise(resolve=>{releaseConfirm=resolve;});
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();
  await page.clock.install({time:new Date(now)});page.on('pageerror',failure=>errors.push(failure.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+scriptId+'"></script>'});
   if(url.pathname===scriptId)return route.fulfill({contentType:'application/javascript',body:script});
   if(!url.pathname.startsWith('/api/student-workspace/spending-ledger/subscriptions'))throw Error('Unexpected request '+url.pathname);
   const body=request.method()==='POST'?request.postDataJSON():undefined;
   requests.push({actor,method:request.method(),path:url.pathname,body});
   if(body?.operation==='review-reminder')reviewBodies.push(body);
   if(body?.operation==='confirm-reminder')confirmBodies.push(body);
   const response=await f.request(actor,url.pathname+url.search,request.method(),body);
   const payload=await response.text();
   if(body?.operation==='confirm-reminder'&&firstConfirm){firstConfirm=false;return route.fulfill({status:502,contentType:'application/json',body:'{"error":"Temporary response failure"}'});}
   if(body?.operation==='confirm-reminder'&&holdConfirm){holdConfirm=false;confirmStarted();await confirmRelease;}
   await route.fulfill({status:response.status,contentType:'application/json',body:payload});
  });
  await page.goto('https://student-subscriptions.example/');
  return {context,page};
 }
 const {context:aContext,page:a}=await open('student-a');t.after(()=>aContext.close());
 const panel=a.getByRole('region',{name:'Student subscriptions'});
 const bills=panel.getByRole('list',{name:'Expected subscription bills'});
 const monthly=bills.getByRole('button',{name:'Set private renewal reminder for Monthly service on 2032-02-29'});
 await monthly.waitFor();
 assert.equal(await bills.getByRole('button',{name:/Set private renewal reminder/}).count(),2);
 await monthly.click();
 const form=panel.getByRole('form',{name:'Private renewal reminder details'});
 await form.getByLabel('Reminder time (London)').fill('10:00');
 await form.getByRole('button',{name:'Review private reminder'}).click();
 const review=panel.getByRole('region',{name:'Review private renewal reminder'});
 await review.getByText(/Expected listed bill · Monthly service · 9\.99 GBP · 2032-02-29/).waitFor();
 await review.getByText(/Reminder · Subscription reminder: Monthly service · 2032-02-29 at 10:00 · Europe\/London/).waitFor();
 await review.getByText('This saves a private snapshot in your student workspace.').waitFor();
 assert.deepEqual(reviewBodies[0],{operation:'review-reminder',id:monthlyId,version:(await (await f.request('student-a',endpoint+'?month=2032-02')).json()).items.find(item=>item.id===monthlyId).version,occurrenceDate:'2032-02-29',date:'2032-02-29',time:'10:00'});
 await review.getByRole('button',{name:'Save private reminder'}).click();
 await review.getByRole('alert').getByText(/confirmation response is unclear/).waitFor();
 const retry=review.getByRole('button',{name:'Retry same confirmation'});
 holdConfirm=true;
 await retry.evaluate(button=>{button.click();button.click();});
 await Promise.race([confirmGate,new Promise((_,reject)=>setTimeout(()=>reject(new Error('confirmation did not reach backend')),5000))]);
 assert.equal(confirmBodies.length,2,'double click is coalesced to one retry request');
 assert.equal(confirmBodies[0].token,confirmBodies[1].token,'retry reuses the exact reviewed token');
 releaseConfirm();
 const saved=panel.getByRole('region',{name:'Saved private renewal reminder'});
 await saved.getByText('Subscription reminder: Monthly service').waitFor();
 await saved.getByText(/2032-02-29 at 10:00 · Europe\/London · Status: active/).waitFor();

 await monthly.click();
 const replayForm=panel.getByRole('form',{name:'Private renewal reminder details'});
 await replayForm.getByLabel('Reminder date').fill('2032-02-28');
 await replayForm.getByLabel('Reminder time (London)').fill('12:15');
 await replayForm.getByRole('button',{name:'Review private reminder'}).click();
 await panel.getByRole('region',{name:'Review private renewal reminder'}).getByText(/2032-02-28 at 12:15/).waitFor();
 await panel.getByRole('region',{name:'Review private renewal reminder'}).getByRole('button',{name:'Save private reminder'}).click();
 const replayed=panel.getByRole('region',{name:'Saved private renewal reminder'});
 await replayed.getByText(/2032-02-29 at 10:00 · Europe\/London · Status: active/).waitFor();
 assert.notEqual(reviewBodies[1].date,'2032-02-29','replay fixture proposed a changed date');
 assert.equal(confirmBodies[2].token===confirmBodies[1].token,false,'second reviewed snapshot has its own token');

 const annual=bills.getByRole('button',{name:'Set private renewal reminder for Annual service on 2032-02-15'});
 await annual.click();
 const annualForm=panel.getByRole('form',{name:'Private renewal reminder details'});
 await annualForm.getByLabel('Reminder date').fill('2032-02-14');
 await annualForm.getByLabel('Reminder time (London)').fill('11:30');
 await annualForm.getByRole('button',{name:'Review private reminder'}).click();
 const annualReview=panel.getByRole('region',{name:'Review private renewal reminder'});
 await annualReview.getByText(/Annual service · 9\.99 GBP · 2032-02-15/).waitFor();
 const current=await (await f.request('student-a',endpoint+'?month=2032-02')).json(),annualVersion=current.items.find(item=>item.id===annualId).version;
 const edit=await (await f.request('student-a',endpoint,'POST',{operation:'review',action:'edit',id:annualId,expectedVersion:annualVersion,fields:{name:'Annual service',amount:'12.50',currency:'GBP',billingDate:'2032-02-15',cadence:'monthly'}})).json();
 assert.equal((await f.request('student-a',endpoint,'POST',{operation:'confirm',confirmed:true,token:edit.token})).status,200);
 await annualReview.getByRole('button',{name:'Save private reminder'}).click();
 await panel.getByRole('status').getByText(/forecast changed before this reminder was saved/).waitFor();
 await panel.getByRole('list',{name:'Expected subscription bills'}).getByText(/Annual service · 12\.50 GBP/).waitFor();
 const studentAGoals=await (await f.request('student-a','/api/student-workspace/study-goals')).json();
 assert.equal(studentAGoals.goals.length,1,'stale confirmation did not save another reminder');

 const {context:bContext,page:b}=await open('student-b');t.after(()=>bContext.close());
 const studentBPanel=b.getByRole('region',{name:'Student subscriptions'});
 const bBills=studentBPanel.getByRole('list',{name:'Expected subscription bills'});
 await bBills.getByText(/Other student service/).waitFor();
 assert.equal(await bBills.getByRole('button',{name:/Set private renewal reminder/}).count(),0,'disabled student reminder capability exposes no reminder control');
 assert.deepEqual(errors,[]);
 assert.ok(requests.every(item=>item.path===endpoint),'reminder actions stay inside the student subscriptions endpoint');
});
