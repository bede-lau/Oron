import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentAppointmentFixture} from './student-appointment-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/appointments';
test('verified future sandbox booking offers a reviewed reschedule and unknown outcome allows receipt check only',{timeout:60_000},async t=>{
 const f=studentAppointmentFixture();t.after(f.close);env.STUDENT_APPOINTMENT_PARTICIPANTS='["student-a"]';
 const base=globalThis.fetch,updates=[],calls=[],errors=[];let loseUpdateAck=true,dropBrowserAck=false;
 globalThis.fetch=async(input,init={})=>{
  if(init.method==='PUT'){
   const url=new URL(String(input)),id=Number(url.pathname.split('/').at(-1)),row=f.posts.find(item=>item.id===id);
   assert.ok(row,'reschedule must update the existing synthetic booking');const body=JSON.parse(String(init.body));updates.push({id,body});Object.assign(row,body);
   if(loseUpdateAck){loseUpdateAck=false;throw new Error('Synthetic update accepted but acknowledgement lost.');}
   return Response.json(row,{headers:{'x-oron-isolated-instance':f.settings.instance}});
  }
  return base(input,init);
 };
 t.after(()=>{globalThis.fetch=base;});
 const entry='/student-appointments-reschedule.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-appointments-reschedule',resolveId(id){if(id===entry)return '\0student-appointments-reschedule';},
  load(id){if(id==='\0student-appointments-reschedule')return "import React from 'react';import {createRoot} from 'react-dom/client';import Appointments from '/app/student-appointments.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Appointments));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({timezoneId:'America/Los_Angeles'});page.setDefaultTimeout(8_000);page.on('pageerror',e=>errors.push(String(e)));
 await page.route('https://student.example.test/',async route=>{
  const landing=await f.landing('student-a');assert.equal(landing.branch,'StudentShell');assert.equal(landing.props.appointments,true);
  await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
 });
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),requestBody=req.postData()?req.postDataJSON():undefined;
  calls.push({operation:requestBody?.operation,body:requestBody});
  const response=await f.request('student-a',new URL(req.url()).pathname,req.method(),requestBody);
  if(requestBody?.operation==='approve-reschedule'&&dropBrowserAck){dropBrowserAck=false;await route.abort('failed');return;}
  await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()}).catch(()=>{});
 });
 await page.goto('https://student.example.test/');
 const panel=page.getByRole('region',{name:'Test appointments'}),date=panel.getByLabel('Appointment date (UTC)');
 await date.waitFor();assert.equal(await panel.getByRole('button',{name:'Reschedule test appointment'}).count(),0);
 const day=f.day;f.available(['10:00','10:15','11:00']);
 await date.fill(day);await panel.getByRole('button',{name:'Check availability'}).click();
 await panel.getByLabel('Available start time (UTC)').selectOption('10:00');await panel.getByRole('button',{name:'Review test appointment'}).click();
 const booking=panel.getByRole('article');await booking.getByRole('button',{name:'Approve and book test appointment'}).click();
 await booking.getByRole('status').filter({hasText:'Verified sandbox booking'}).waitFor();
 const [record]=await (await f.request('student-a',endpoint)).json().then(snapshot=>snapshot.reviews);
 assert.equal(record.state,'confirmed');assert.equal(f.posts.length,1);assert.equal(updates.length,0);
 const oldStart=record.quote.start,oldEnd=record.quote.end,oldReceipt=record.receipt;
 await booking.getByRole('button',{name:'Reschedule test appointment'}).click();
 const reschedulePicker=booking.getByRole('region',{name:'Reschedule test appointment'});
 await page.waitForFunction(()=>document.activeElement?.textContent==='Reschedule test appointment');
 await reschedulePicker.getByText(oldStart+' to '+oldEnd+' UTC',{exact:false}).waitFor();
 await reschedulePicker.getByLabel('New appointment date (UTC)').fill(day);
 await reschedulePicker.getByRole('button',{name:'Check new time availability'}).click();
 await reschedulePicker.getByLabel('New start time (UTC)').selectOption('11:00');
 await reschedulePicker.getByRole('button',{name:'Review proposed reschedule'}).click();
 const move=booking.getByRole('region',{name:'Appointment reschedule'});
 await move.getByRole('region',{name:'Current appointment'}).getByText(oldStart+' UTC',{exact:true}).waitFor();
 await move.getByRole('region',{name:'Proposed appointment'}).getByText(day+' 11:00:00 UTC',{exact:true}).waitFor();
 for(const details of [record.quote.merchant,record.quote.service,record.quote.customer,record.quote.terms])await move.getByText(details,{exact:true}).first().waitFor();
 assert.match(await move.innerText(),/stay the same/);
 const reviewCall=calls.findLast(call=>call.operation==='review-reschedule');
 assert.deepEqual(reviewCall.body,{operation:'review-reschedule',id:record.id,revision:record.revision,date:day,time:'11:00'});
 assert.equal(updates.length,0,'review does not mutate the provider booking');assert.equal(await move.getByRole('button',{name:'Confirm reschedule'}).count(),1);
 dropBrowserAck=true;await move.getByRole('button',{name:'Confirm reschedule'}).evaluate(button=>{button.click();button.click();});
 await move.getByRole('status').filter({hasText:'approval response was interrupted'}).waitFor();
 assert.equal(updates.length,1);assert.equal(updates[0].id,oldReceipt);assert.equal(updates[0].body.start,day+' 11:00:00');
 assert.equal(await move.getByRole('button',{name:'Confirm reschedule'}).count(),0);assert.equal(await move.getByRole('button',{name:'Discard reschedule review'}).count(),0);
 assert.equal(await move.getByRole('button',{name:'Check reschedule receipt'}).count(),1);
 assert.equal(await booking.locator('dl').first().getByText(oldStart+' UTC',{exact:true}).count(),1,'old booking remains the displayed booking while update outcome is unknown');
 assert.equal(calls.filter(call=>call.operation==='approve-reschedule').length,1);
 await move.getByRole('button',{name:'Check reschedule receipt'}).click();
 await move.getByRole('status').filter({hasText:'provider verified the new time on the existing booking'}).waitFor();
 assert.equal(await move.getByRole('button',{name:'Check reschedule receipt'}).count(),0);
 assert.equal(await move.getByText(/approval response was interrupted/).count(),0);
 assert.equal(updates.length,1,'receipt check never sends a second update');assert.equal(calls.filter(call=>call.operation==='approve-reschedule').length,1);
 assert.equal(calls.filter(call=>call.operation==='check-reschedule').length,1);
 assert.equal(await move.getByRole('region',{name:'Previous appointment'}).getByText(oldStart+' UTC',{exact:true}).count(),1);
 assert.equal(await move.getByRole('region',{name:'Verified new appointment'}).getByText(day+' 11:00:00 UTC',{exact:true}).count(),1);
 assert.equal(await booking.locator('dl').first().getByText(day+' 11:00:00 UTC',{exact:true}).count(),1,'main booking changes only after verified readback');
 assert.equal((await (await f.request('student-a',endpoint)).json()).reviews[0].receipt,oldReceipt);
 assert.deepEqual(errors,[]);
});
