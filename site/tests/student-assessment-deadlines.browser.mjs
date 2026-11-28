import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {ZipReader,ZipWriter,Uint8ArrayReader,Uint8ArrayWriter,TextReader} from '@zip.js/zip.js/index-native.js';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/calendar-capture',mime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const original=new Uint8Array(await readFile(new URL('./fixtures/student-capture/event-rows.xlsx',import.meta.url)));
async function deadlineWorkbook(){
 const reader=new ZipReader(new Uint8ArrayReader(original),{useWebWorkers:false}),writer=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false});
 for(const entry of await reader.getEntries())if('getData'in entry){const bytes=await entry.getData(new Uint8ArrayWriter());
  if(entry.filename.startsWith('xl/worksheets/'))await writer.add(entry.filename,new TextReader(new TextDecoder().decode(bytes).replace('<t>Start</t>','<t>Deadline</t>')));
  else await writer.add(entry.filename,new Uint8ArrayReader(bytes));}
 await reader.close();return new Uint8Array(await writer.close());
}
const dueFields=(value)=>{const timed=/^(\d{4}-\d\d-\d\d)[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(value);return timed?{date:timed[1],time:timed[2]}:/^\d{4}-\d\d-\d\d$/.test(value)?{date:value,time:''}:{date:'',time:''};};

test('two signed students review and atomically save private workbook reminders, ignore a late inspection, and retry the same approval after a lost acknowledgement',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const entry='/deadline-browser.js',calls=[],errors=[];let holdNextInspection=false,heldInspection=null,dropNextAck=false;
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'deadline-browser',resolveId(id){if(id===entry)return '\0deadline-browser';},
  load(id){if(id==='\0deadline-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Capture from '/app/student-calendar-capture.tsx';createRoot(document.querySelector('main')).render(React.createElement(Capture));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://fixture.example.test/',async r=>{assert.equal((await f.landing(actor)).props.calendarCapture,true);await r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script></body>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async r=>{
   let holdsInspection=false;
   const req=r.request(),headers=req.headers(),body=headers['content-type']?.startsWith('multipart/form-data')?await new Response(req.postDataBuffer(),{headers}).formData():req.postDataJSON();
   const operation=body instanceof FormData?body.get('consent'):body.operation,res=await f.post(actor,body),response=await res.text();calls.push({actor,operation,body:body instanceof FormData?null:body,response,status:res.status});
   if(holdNextInspection&&actor==='student-a'&&operation==='inspect-deadlines'){
    holdNextInspection=false;holdsInspection=true;let release;const releasePromise=new Promise(resolve=>{release=resolve;});heldInspection={release,settled:null};
    heldInspection.settled=new Promise(resolve=>{heldInspection.finish=resolve;});await releasePromise;
   }
   if(dropNextAck&&actor==='student-a'&&operation==='confirmDeadlines'){
    dropNextAck=false;assert.equal(res.status,200);await r.abort('failed').catch(()=>{});return;
   }
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:response}).catch(()=>{});
   if(holdsInspection)heldInspection?.finish?.();
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]),bytes=await deadlineWorkbook();
 const file=p=>p.getByLabel('Event attachment'),start=p=>p.getByRole('button',{name:'Make private assessment reminders'}),panel=p=>p.getByRole('region',{name:'Assessment deadline reminders'}),rows=p=>p.getByRole('region',{name:'Assessment deadline workbook rows'});
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,0);assert.equal(calls.length,0);

 // A canceled inspection completes late after a different file has become current.
 await file(a).setInputFiles({name:'old-assessment.xlsx',mimeType:mime,buffer:Buffer.from(bytes)});await start(a).click();holdNextInspection=true;
 await panel(a).getByRole('button',{name:'Inspect workbook deadlines'}).click();
 for(let attempt=0;attempt<300&&!heldInspection;attempt++)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(heldInspection,'First inspection response should be held');
 await panel(a).getByRole('button',{name:'Cancel inspection'}).click();
 await file(a).setInputFiles({name:'current-assessment.xlsx',mimeType:mime,buffer:Buffer.from(bytes)});await start(a).click();
 await panel(a).getByRole('button',{name:'Inspect workbook deadlines'}).click();await rows(a).getByText(/Source current-assessment\.xlsx/).waitFor().catch(async error=>{throw new Error(`Fresh inspection failed. Panel: ${await panel(a).innerText()} Calls: ${JSON.stringify(calls.map(({actor,operation,status})=>({actor,operation,status})))}`,{cause:error});});
 heldInspection.release();await heldInspection.settled;
 assert.equal(await rows(a).getByText(/Source old-assessment\.xlsx/).count(),0);assert.equal(await rows(a).getByText(/Source current-assessment\.xlsx/).count(),1);

 // Nothing selects itself. The date/time fields show only literal source values; zoned values are not reinterpreted.
 const rowItems=rows(a).locator('li');const count=await rowItems.count();assert.ok(count>=2);for(let i=0;i<count;i++)assert.equal(await rowItems.nth(i).getByRole('checkbox').isChecked(),false);
 const inspected=JSON.parse(calls.filter(c=>c.actor==='student-a'&&c.operation==='inspect-deadlines').at(-1).response),selected=inspected.rows.slice(0,2);
 assert.ok(selected.length===2);
 for(let i=0;i<2;i++){
  const item=rowItems.nth(i),source=selected[i];assert.match(await item.innerText(),new RegExp(`${source.sheet} · Row ${source.row}`));
  await item.getByRole('checkbox').check();
  const suggested=dueFields(source.due);assert.equal(await item.getByLabel('Due date').inputValue(),suggested.date);assert.equal(await item.getByLabel('Reminder time').inputValue(),suggested.time);
  await item.getByLabel('Reminder task').fill(i===0?'Prepare materials seminar':'Prepare evening seminar');
  await item.getByLabel('Due date').fill(i===0?'2027-01-18':'2027-01-19');await item.getByLabel('Reminder time').fill(i===0?'12:30':'13:45');
 }
 assert.equal(await rows(a).getByLabel('Local time zone for these reminders').inputValue(),'','The student must explicitly choose a time zone.');
 await rows(a).getByLabel('Local time zone for these reminders').fill('Europe/London');
 assert.equal(await rows(a).getByRole('button',{name:'Review all selected reminders'}).isEnabled(),true);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,0,'Inspecting and reviewing do not save reminders');
 await rows(a).getByRole('button',{name:'Review all selected reminders'}).click();
 const review=a.getByRole('region',{name:'Review all deadline reminders'});await review.getByText('Review all 2 reminders').waitFor();
 assert.match(await review.innerText(),/Source current-assessment\.xlsx/);assert.match(await review.innerText(),/Materials seminar/);assert.match(await review.innerText(),/Source due:/);assert.match(await review.innerText(),/2027-01-18 at 12:30 · Europe\/London/);assert.match(await review.innerText(),/2027-01-19 at 13:45 · Europe\/London/);
 assert.match(await review.innerText(),/saved together/);assert.match(await review.innerText(),/No Telegram or calendar messages will be sent/);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,0);

 // A genuine edit path re-inspects this same selected file and requires a new whole-batch review.
 await review.getByRole('button',{name:'Edit selected reminders'}).click();await rows(a).getByText(/Source current-assessment\.xlsx/).waitFor();
 assert.equal(await rowItems.count(),count);assert.equal(await rows(a).locator('li').nth(0).getByRole('checkbox').isChecked(),true);
 await rows(a).locator('li').nth(0).getByLabel('Due date').fill('2027-01-20');
 await rows(a).getByRole('button',{name:'Review all selected reminders'}).click();const revised=a.getByRole('region',{name:'Review all deadline reminders'});await revised.getByText('Review all 2 reminders').waitFor();
 assert.match(await revised.innerText(),/2027-01-20 at 12:30 · Europe\/London/);assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,0);

 // First confirmation commits both reminders but loses its HTTP acknowledgement. Retry the exact token only.
 dropNextAck=true;await revised.getByRole('button',{name:'Save all private reminders'}).click();
 await panel(a).getByRole('alert').filter({hasText:'Save confirmation is uncertain'}).waitFor();
 const confirms=()=>calls.filter(c=>c.actor==='student-a'&&c.operation==='confirmDeadlines');assert.equal(confirms().length,1);const exactToken=confirms()[0].body.token;
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind='student-study-goal'").get()?.n,2);
 await revised.getByRole('button',{name:'Retry same approval'}).click();await a.getByText('Saved all 2 private deadline reminders to your workspace.',{exact:true}).waitFor();
 assert.equal(confirms().length,2);assert.equal(confirms()[1].body.token,exactToken);
 const goalsA=await (await f.request('student-a','/api/student-workspace/study-goals')).json();assert.equal(goalsA.goals.length,2);
 assert.deepEqual(goalsA.goals.map(g=>g.deadlineSource.row),selected.map(row=>row.row));
 const goalsB=await (await f.request('student-b','/api/student-workspace/study-goals')).json();assert.equal(goalsB.goals.length,0);
 assert.equal(await b.getByText(/current-assessment\.xlsx|Saved all 2 private deadline reminders/).count(),0);
 assert.deepEqual(errors,[]);assert.equal(f.inputs.length,0,'The workbook flow makes no OpenAI/provider request');
});
