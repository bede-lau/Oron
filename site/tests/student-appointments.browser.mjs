import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentAppointmentFixture} from './student-appointment-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/appointments';
const plusDay=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);

test('student appointments require a current date lookup, exact review and one scoped booking, and reconcile a lost acknowledgement',async t=>{
 const f=await studentAppointmentFixture();t.after(f.close);
 const allowed=actors=>{env.STUDENT_APPOINTMENT_PARTICIPANTS=JSON.stringify(actors);};
 allowed(['student-a']);
 let hold,dropBrowserAck=false;const recoveryRequests=[];
 const entry='/student-appointment.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-appointment',resolveId(id){if(id===entry)return '\0student-appointment';},
  load(id){if(id==='\0student-appointment')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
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
   const req=route.request(),requestBody=req.postData()?req.postDataJSON():undefined,res=await f.request(actor,new URL(req.url()).pathname,req.method(),requestBody);
   const body=await res.text(),op=requestBody?.operation;
   if(op==='recover-confirmed')recoveryRequests.push({actor,body:requestBody});
   if(op==='slots'&&hold&&actor==='student-a'){
    const barrier=hold;hold=null;barrier.ready();await barrier.promise;
   }
   if(op==='approve'&&dropBrowserAck&&actor==='student-a'){
    dropBrowserAck=false;await route.abort('failed');return;
   }
   await route.fulfill({status:res.status,contentType:'application/json',body}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Your student workspace'}).waitFor();return page;
 }


 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=page=>page.getByRole('region',{name:'Test appointments'});
 const date=page=>panel(page).getByLabel('Appointment date (UTC)');
 const availability=page=>panel(page).getByRole('region',{name:'Appointment availability'});
 const slots=page=>panel(page).getByLabel('Available start time (UTC)');
 const lookup=page=>panel(page).getByRole('button',{name:'Check availability'}).click();
 const review=page=>panel(page).getByRole('button',{name:'Review test appointment'}).click();
 const approve=row=>row.getByRole('button',{name:'Approve and book test appointment'});
 const rows=async actor=>(await (await f.request(actor,endpoint)).json()).reviews;
 await date(a).waitFor();assert.equal(await panel(b).count(),0);assert.equal(f.reads.length,0);
 assert.equal(await date(a).getAttribute('min'),new Date().toISOString().slice(0,10));
 assert.equal((await f.request('student-b',endpoint)).status,404);
 allowed(['student-a','student-b']);await b.reload();await date(b).waitFor();
 const later=plusDay(f.day);
 // Hold the older browser response after its authenticated handler has returned.
 let signalReady,release;
 const ready=new Promise(resolve=>{signalReady=resolve;});
 hold={ready:signalReady,promise:new Promise(resolve=>{release=resolve;})};
 await date(a).fill(later);await lookup(a);await ready;
 await date(a).fill(f.day);f.available([]);await lookup(a);
 await availability(a).getByText('No available times for '+f.day+' UTC.',{exact:false}).waitFor();
 release();await a.waitForLoadState('networkidle');
 assert.equal(await slots(a).count(),0);assert.ok(!(await availability(a).innerText()).includes(later));
 f.providerDown(true);await lookup(a);
 await availability(a).getByText('The sandbox could not verify availability for '+f.day+'.',{exact:false}).waitFor();
 assert.equal(await availability(a).getByText(/No available times/).count(),0);
 f.providerDown(false);f.available(['10:00','10:15','10:30','11:00']);
 await lookup(a);await date(b).fill(f.day);await lookup(b);
 await slots(a).selectOption('10:00');await slots(b).selectOption('10:00');
 await review(a);await review(b);
 await panel(a).getByRole('article').waitFor();await panel(b).getByRole('article').waitFor();
 let [ownA]=await rows('student-a');const [ownB]=await rows('student-b');
 assert.ok(ownA&&ownB);assert.notEqual(ownA.id,ownB.id);assert.notEqual(ownA.quote.customer,ownB.quote.customer);
 for(const [page,row,other] of [[a,ownA,ownB],[b,ownB,ownA]]){
  const card=panel(page).getByRole('article');
  await card.getByText(row.quote.customer,{exact:true}).waitFor();
  for(const text of [row.quote.staff,row.quote.service,row.quote.merchant,row.quote.terms,row.quote.start+' UTC',row.quote.end+' UTC','Free'])await card.getByText(text,{exact:true}).first().waitFor();
  assert.equal(await panel(page).getByText(other.quote.customer,{exact:true}).count(),0);
 }
 assert.equal(f.posts.length,0);
 assert.notEqual((await f.request('student-b',endpoint,'POST',{operation:'approve',id:ownA.id,revision:ownA.revision})).status,200);
 const rowA=panel(a).getByRole('article'),rowB=panel(b).getByRole('article');
 const revised=await f.request('student-a',endpoint,'POST',{operation:'review',date:f.day,time:'10:00'});
 assert.equal(revised.status,200);const current=await revised.json();assert.notEqual(current.revision,ownA.revision);
 await approve(rowA).click();await panel(a).getByRole('alert').filter({hasText:/changed/i}).waitFor();
 await approve(rowA).waitFor();assert.equal(f.posts.length,0);ownA=current;
 f.dropAck(true);dropBrowserAck=true;await approve(rowA).focus();await a.keyboard.press('Enter');
 const check=rowA.getByRole('button',{name:'Check existing booking'});
 await check.waitFor();assert.equal(await approve(rowA).count(),0);assert.equal(f.posts.length,1);
 assert.equal((await rows('student-a'))[0].state,'unknown');f.dropAck(false);
 await a.reload();await rowA.getByRole('button',{name:'Check existing booking'}).waitFor();
 const priorReads=f.reads.length;await check.click();await rowA.getByRole('status').filter({hasText:'Verified sandbox booking'}).waitFor();
 assert.ok(f.reads.slice(priorReads).some(url=>url.pathname.endsWith('/appointments')&&url.searchParams.get('customerId')==='31'));
 const [receipt]=await rows('student-a');assert.ok(receipt.receipt>0);assert.equal(receipt.state,'confirmed');
 assert.match(await rowA.innerText(),new RegExp('Reference '+receipt.receipt+'\\b'));
 const replay=await f.request('student-a',endpoint,'POST',{operation:'approve',id:ownA.id,revision:ownA.revision});
 assert.equal(replay.status,200);assert.equal((await replay.json()).receipt,receipt.receipt);assert.equal(f.posts.length,1);
 await approve(rowB).click();
 await rowB.getByRole('status').filter({hasText:'Test booking refused.'}).waitFor();
 assert.equal(f.posts.length,1);assert.equal(await rowB.getByText(/Verified sandbox booking/).count(),0);
 assert.equal((await rows('student-b')).some(row=>row.receipt===receipt.receipt),false);
 await a.reload();await panel(a).getByText('Verified sandbox booking · Reference '+receipt.receipt,{exact:true}).waitFor();
 allowed(['student-b']);await date(a).fill(later);await lookup(a);
 await panel(a).getByRole('alert').filter({hasText:'unavailable'}).waitFor();assert.equal(await panel(a).getByRole('article').count(),0);
 await rowB.getByRole('status').filter({hasText:'Test booking refused.'}).waitFor();

 allowed(['student-a','student-b']);
 const accessPath='/api/student-workspace-access',accessResponse=await f.request('private-owner',accessPath),accessData=await accessResponse.json();
 const firstAccess=accessData.participants.find(item=>item.actor==='student-a');
 const revoked=await f.request('private-owner',accessPath,'POST',{actor:'student-a',active:false,generation:firstAccess.generation});
 assert.equal(revoked.status,200);const revokedData=await revoked.json(),revokedGeneration=revokedData.participants.find(item=>item.actor==='student-a').generation;
 const restored=await f.request('private-owner',accessPath,'POST',{actor:'student-a',active:true,generation:revokedGeneration});
 assert.equal(restored.status,200);const restoredGeneration=(await restored.json()).participants.find(item=>item.actor==='student-a').generation;
 const aBinding=f.settings.bindings.find(item=>item.actor==='student-a');aBinding.generation=restoredGeneration;f.configure();
 const readsBeforeRecoveryMount=f.reads.length;
 await a.reload();await panel(a).getByRole('button',{name:'Recover previous test appointment'}).waitFor();
 assert.equal(f.reads.length,readsBeforeRecoveryMount,'a recoverable receipt does not trigger provider reads on mount');
 assert.equal(await panel(a).getByRole('article').count(),0,'the older receipt remains hidden until explicitly recovered');
 const postsBeforeRecovery=f.posts.length;
 aBinding.customerId=32;f.configure();
 await panel(a).getByRole('button',{name:'Recover previous test appointment'}).click();
 await panel(a).getByRole('button',{name:'Recover previous test appointment'}).waitFor({state:'detached'});
 assert.equal(await panel(a).getByText('Verified sandbox booking · Reference '+receipt.receipt,{exact:true}).count(),0,'a stale sandbox binding must not reveal an old receipt');
 assert.equal(f.posts.length,postsBeforeRecovery);aBinding.customerId=31;f.configure();

 await a.reload();await panel(a).getByRole('button',{name:'Recover previous test appointment'}).waitFor();
 const peerReads=f.reads.length,peerAttempt=await f.request('student-b',endpoint,'POST',{operation:'recover-confirmed'}),peerText=await peerAttempt.text();
 assert.equal(await panel(b).getByRole('button',{name:'Recover previous test appointment'}).count(),0,'a peer does not see the recovery affordance');
 assert.ok(!peerText.includes(receipt.id)&&!peerText.includes(String(receipt.receipt)),'a peer recovery attempt must not disclose another account’s receipt');
 assert.equal(f.reads.length,peerReads);assert.equal(f.posts.length,postsBeforeRecovery);

 const readsBeforeExplicitRecovery=f.reads.length;
 await panel(a).getByRole('button',{name:'Recover previous test appointment'}).click();
 const recoveredCard=panel(a).getByRole('article');
 await recoveredCard.getByRole('status').filter({hasText:'Verified sandbox booking · Reference '+receipt.receipt}).waitFor();
 await recoveredCard.getByRole('button',{name:'Reschedule test appointment'}).waitFor();
 assert.deepEqual(recoveryRequests.at(-1),{actor:'student-a',body:{operation:'recover-confirmed'}});
 assert.equal(f.posts.length,postsBeforeRecovery,'recovery is read-only and does not create another provider appointment');
 assert.ok(f.reads.length>readsBeforeExplicitRecovery,'explicit receipt recovery rechecks the existing provider booking');
 assert.equal(await panel(a).getByRole('button',{name:'Recover previous test appointment'}).count(),0);
 assert.deepEqual(errors,[]);
});
