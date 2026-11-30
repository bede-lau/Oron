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

test('appointment cancellation requires a separate review, handles refusal and lost acknowledgement, and never repeats DELETE',async t=>{
 const f=studentAppointmentFixture();t.after(f.close);f.enableCancellation();
 env.STUDENT_APPOINTMENT_PARTICIPANTS='["student-a","student-b"]';
 async function post(actor,body){const response=await f.request(actor,endpoint,'POST',body);assert.equal(response.status,200,await response.clone().text());return response.json();}
 async function book(actor,time){
  const availability=await post(actor,{operation:'slots',date:f.day});assert.equal(availability.kind,'available');assert.ok(availability.slots.includes(time));
  const draft=await post(actor,{operation:'review',date:f.day,time});
  assert.equal((await post(actor,{operation:'approve',id:draft.id,revision:draft.revision})).state,'confirmed');
  return (await post(actor,{operation:'check',id:draft.id,revision:draft.revision}));
 }
 const own=await book('student-a','10:00'),peer=await book('student-b','11:00');
 assert.equal(own.receipt,101);assert.equal(peer.receipt,102);assert.equal(f.posts.length,2);assert.equal(f.cancellations.length,0);

 const entry='/student-appointments-cancel.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-appointments-cancel',resolveId(id){if(id===entry)return '\0student-appointments-cancel';},
  load(id){if(id==='\0student-appointments-cancel')return "import React from 'react';import {createRoot} from 'react-dom/client';import Appointments from '/app/student-appointments.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Appointments));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let dropBrowserAck=false;
 const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(String(error)));
 await page.route('https://student.example.test/',async route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body><main id="root"></main><script type="module" src="${entry}"></script></body>`}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():null;
  calls.push({path,body});
  const response=await f.request('student-a',path,req.method(),body),text=await response.text();
  if(body?.operation==='approve-cancellation'&&dropBrowserAck){dropBrowserAck=false;await route.abort('failed');return;}
  await route.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});
 });
 await page.goto('https://student.example.test/');
 const panel=page.getByRole('region',{name:'Test appointments'}),row=panel.getByRole('article').filter({hasText:'Student A'}),review=()=>row.getByRole('region',{name:'Appointment cancellation'});
 await row.getByText('Verified sandbox booking · Reference 101',{exact:true}).waitFor();
 assert.equal(await panel.getByText('Student B',{exact:true}).count(),0);assert.equal(await row.getByRole('button',{name:'Cancel test appointment'}).count(),1);
 await row.getByRole('button',{name:'Cancel test appointment'}).click();
 await review().waitFor();
 const reviewCall=calls.findLast(call=>call.body?.operation==='review-cancellation');
 assert.deepEqual(reviewCall.body,{operation:'review-cancellation',id:own.id,revision:own.revision});
 for(const text of ['Campus test appointments','Fixture Tutor','Study skills session',own.quote.customer,own.quote.start+' UTC',own.quote.end+' UTC','Free','Free test appointment. No payment or cancellation fee.'])await review().getByText(text,{exact:true}).first().waitFor();
 assert.match(await review().innerText(),/removes the existing appointment from the private test sandbox\. The cancellation fee is £0\./);
 assert.equal(f.cancellations.length,0,'review makes no provider DELETE');
 await review().getByRole('button',{name:'Discard cancellation review'}).click();
 await review().waitFor({state:'detached'});assert.equal(f.cancellations.length,0);
 assert.equal((await post('student-a',{operation:'check',id:own.id,revision:own.revision})).state,'confirmed');

 await row.getByRole('button',{name:'Cancel test appointment'}).click();await review().waitFor();
 f.refuseCancellation(true);await review().getByRole('button',{name:'Confirm appointment cancellation'}).click();
 await review().getByRole('status').filter({hasText:'booking is still confirmed'}).waitFor();
 const refused=(await post('student-a',{operation:'check',id:own.id,revision:own.revision}));
 assert.equal(refused.state,'confirmed');assert.equal(refused.cancellation.state,'failed');assert.equal(f.cancellations.length,1);assert.equal(f.cancelledAppointments.size,0);
 await row.getByRole('button',{name:'Review cancellation again'}).click();await review().waitFor();
 assert.equal(f.cancellations.length,1,'fresh review after definitive refusal does not repeat DELETE');
 const reviewCalls=calls.filter(call=>call.body?.operation==='review-cancellation');assert.equal(reviewCalls.length,3);
 f.refuseCancellation(false);f.dropCancellationAck(true);dropBrowserAck=true;
 await review().getByRole('button',{name:'Confirm appointment cancellation'}).click();
 await review().getByRole('status').filter({hasText:'response was interrupted'}).waitFor();
 assert.equal(await review().getByRole('button',{name:'Confirm appointment cancellation'}).count(),0);
 assert.equal(await review().getByRole('button',{name:'Discard cancellation review'}).count(),0);
 assert.equal(await review().getByRole('button',{name:'Check cancellation receipt'}).count(),1);
 assert.deepEqual(f.cancellations,[101,101]);assert.equal(f.cancelledAppointments.has(101),true);assert.equal(f.posts.length,2,'the fixture retains the booking row and simulates provider absence');
 assert.equal(calls.filter(call=>call.body?.operation==='approve-cancellation').length,2);
 await review().getByRole('button',{name:'Check cancellation receipt'}).click();
 await row.getByRole('status').filter({hasText:'Cancellation verified · The booking was removed from the sandbox'}).waitFor();
 assert.equal(await row.getByRole('button',{name:'Check cancellation receipt'}).count(),0);
 assert.equal(await row.getByRole('button',{name:'Confirm appointment cancellation'}).count(),0);
 const settled=(await post('student-a',{operation:'check',id:own.id,revision:own.revision}));
 assert.equal(settled.state,'cancelled');assert.equal(settled.cancellation.state,'verified');assert.equal(settled.receipt,101);assert.equal(typeof settled.cancellation.checkedAt,'number');
 assert.equal(calls.filter(call=>call.body?.operation==='check-cancellation').length,1);
 assert.equal(f.cancellations.length,2,'receipt check never repeats the provider DELETE');
 const peerRows=await (await f.request('student-b',endpoint)).json();assert.equal(peerRows.reviews[0].state,'confirmed');assert.equal(peerRows.reviews[0].receipt,102);assert.equal(f.cancelledAppointments.has(102),false);
 assert.deepEqual(errors,[]);
});
