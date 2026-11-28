import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import ICAL from 'ical.js';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
test('two students explicitly inspect workbook rows, retry the selected event, correct its details and export independent calendar files',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const entry='/workbook-browser.js';
 const result=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'workbook-browser',resolveId(id){if(id===entry)return '\0workbook-browser';},load(id){if(id==='\0workbook-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';
  import Capture from '/app/student-calendar-capture.tsx';createRoot(document.querySelector('main')).render(React.createElement(Capture));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(result)?result[0]:result).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let hold,dropSelection=false;
 async function open(actor){
  const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://fixture.example.test/',async r=>{assert.equal((await f.landing(actor)).props.calendarCapture,true);await r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/calendar-capture',async r=>{
   const req=r.request(),headers=req.headers();
   const body=headers['content-type']?.startsWith('multipart/form-data')?await new Response(req.postDataBuffer(),{headers}).formData():req.postDataJSON();
   const operation=body instanceof FormData?body.get('consent'):body.operation;
   const res=await f.post(actor,body),response=await res.text();
   calls.push({actor,operation,token:body instanceof FormData?null:body.token,response,res});
   if(hold&&actor==='student-a'&&operation==='inspect-workbook'){
    const oldResponse=hold;hold=null;oldResponse.ready();await oldResponse.release;
   }
   if(dropSelection&&actor==='student-a'&&operation==='selectRow'&&res.ok){dropSelection=false;await r.abort('failed');return;}
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:response});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const bytes=await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url));
 const type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const attachment=p=>p.getByLabel('Event attachment');
 const inspect=p=>p.getByRole('button',{name:'Inspect workbook'});
 const chooser=p=>p.getByLabel('Worksheet and row');
 const choose=p=>p.getByRole('button',{name:'Review selected row'});
 const panel=p=>p.getByRole('region',{name:'Review event file'});
 const last=(a,op)=>calls.filter(c=>c.actor===a&&c.operation===op).at(-1);
 async function pickFile(p,name){await attachment(p).setInputFiles({name,mimeType:type,buffer:bytes});}
 async function pick(p,label){
  const opt=chooser(p).getByRole('option',{name:label});
  await chooser(p).selectOption(await opt.getAttribute('value'));
 }
 async function download(p){
  const file=p.waitForEvent('download');await p.getByRole('button',{name:'Approve and download .ics'}).press('Enter');
  const saved=await file,ics=await readFile(await saved.path(),'utf8');
  assert.equal(saved.suggestedFilename(),'oron-event.ics');
  assert.doesNotMatch(ics,/private-neighbor-canary|Private hidden canary|Hidden rehearsal|ATTENDEE|VALARM/i);
  const events=new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent');assert.equal(events.length,1);
  return new ICAL.Event(events[0]);
 }
 await pickFile(a,'previous.xlsx');await a.getByText(/sends this workbook and its filename to Oron/).waitFor();
 await a.getByText(/format Start and End as Text before entering ISO values/).waitFor();
 assert.equal(calls.length,0);
 let ready,release;
 const entered=new Promise(resolve=>{ready=resolve;});hold={ready,release:new Promise(resolve=>{release=resolve;})};
 await inspect(a).press('Enter');await entered;
 // The older response arrives only after a newer workbook inspection has rendered.
 await pickFile(a,'seminar-list.xlsx');await inspect(a).press('Enter');
 await a.getByText(/seminar-list.xlsx · fingerprint/).waitFor();release();await a.waitForLoadState('networkidle');
 assert.equal(await a.getByText(/previous.xlsx/).count(),0);assert.equal(await chooser(a).inputValue(),'');
 assert.equal(await choose(a).isEnabled(),false);assert.equal(await a.getByRole('button',{name:/Approve and download/}).count(),0);
 await a.waitForFunction(()=>document.activeElement?.tagName==='SELECT');
 const preview=last('student-a','inspect-workbook').response;
 assert.doesNotMatch(preview,/private-neighbor-canary|Private hidden canary|Hidden rehearsal|Quiet Hall|South Hall|North Hall/i);
 const options=await chooser(a).locator('option').allInnerTexts();
 assert.equal(options.filter(x=>x.includes('Materials seminar')).length,2);
 await pickFile(b,'other-student.xlsx');await inspect(b).press('Enter');await chooser(b).waitFor();
 const source=JSON.parse(preview),row=source.rows.find(r=>r.sheet==='London'&&r.row===3);
 assert.equal((await f.post('student-b',{operation:'selectRow',token:row.token})).status,409);
 await pick(a,/London · Row 3 · Materials seminar/);dropSelection=true;await choose(a).press('Enter');
 await a.getByRole('alert').filter({hasText:'Selection could not be confirmed'}).waitFor();assert.equal(await chooser(a).inputValue(),String(source.rows.indexOf(row)));
 await choose(a).press('Enter');await panel(a).getByText(/seminar-list.xlsx.*London · Row 3/).waitFor();
 await a.waitForFunction(()=>document.activeElement?.textContent==='Review the event');
 const selections=calls.filter(c=>c.actor==='student-a'&&c.operation==='selectRow');assert.equal(selections.length,2);assert.equal(selections[0].token,selections[1].token);
 await panel(a).getByText('South Hall',{exact:true}).waitFor();assert.equal(await panel(a).getByText('North Hall',{exact:true}).count(),0);
 await pick(b,/London · Row 4 · Open day/);await choose(b).press('Enter');await panel(b).getByText('Open day',{exact:true}).waitFor();
 const oldSelected=JSON.parse(last('student-a','selectRow').response);
 assert.equal((await f.post('student-b',{operation:'export',approved:true,token:oldSelected.token})).status,409);
 await panel(a).getByRole('button',{name:'Edit event details'}).press('Enter');
 await a.getByLabel('Event title').fill('Confirmed materials seminar');await a.getByLabel('Location').fill('South Hall B');
 await a.getByRole('button',{name:'Review corrected event'}).press('Enter');await panel(a).getByText('Confirmed materials seminar',{exact:true}).waitFor();
 await panel(a).getByText(/seminar-list.xlsx.*London · Row 3/).waitFor();
 const aEvent=await download(a),bEvent=await download(b);
 assert.equal(aEvent.summary,'Confirmed materials seminar');assert.equal(aEvent.location,'South Hall B');assert.equal(aEvent.startDate.toJSDate().toISOString(),'2027-06-18T13:00:00.000Z');
 assert.equal(aEvent.endDate.toJSDate().toISOString(),'2027-06-18T14:00:00.000Z');
 assert.equal(bEvent.summary,'Open day');assert.equal(bEvent.startDate.isDate,true);assert.equal(bEvent.startDate.toString(),'2027-06-19');assert.equal(bEvent.endDate.toString(),'2027-06-20');
 // A missing zone opens correction with the selected literal title and location retained.
 await panel(b).getByRole('button',{name:'Discard review'}).click();await pickFile(b,'clarify.xlsx');await inspect(b).click();
 await pick(b,/Timetable · Row 3 · Evening seminar/);await choose(b).press('Enter');
 await panel(b).getByLabel('Event title').waitFor();assert.equal(await panel(b).getByLabel('Event title').inputValue(),'Evening seminar');
 assert.equal(await panel(b).getByLabel('Location').inputValue(),'Quiet Hall');assert.equal(await panel(b).getByRole('button',{name:/Approve and download/}).count(),0);
 assert.equal(f.inputs.length,0);assert.deepEqual(errors,[]);
});
