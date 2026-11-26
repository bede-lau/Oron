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
test('two student browser sessions choose an attachment, review a correction and download only their own approved calendar file',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const entry='/capture-browser.js';
 const result=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'capture-browser',resolveId(id){if(id===entry)return '\0capture-browser';},load(id){if(id==='\0capture-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';
  import Capture from '/app/student-calendar-capture.tsx';createRoot(document.querySelector('main')).render(React.createElement(Capture));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(result)?result[0]:result).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://fixture.example.test/',async r=>{assert.equal((await f.landing(actor)).props.calendarCapture,true);await r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/calendar-capture',async r=>{
   const req=r.request(),headers=req.headers();
   const body=headers['content-type']?.startsWith('multipart/form-data')?await new Response(req.postDataBuffer(),{headers}).formData():req.postDataJSON();
   const res=await f.post(actor,body);await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 async function extract(page,name){
  await page.getByLabel('Event attachment').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from('Synthetic calendar notice')});
  await page.getByRole('button',{name:'Extract event for review'}).click();
  await page.getByText(new RegExp(name)).waitFor();
 }
 await extract(a,'student-a.txt');assert.equal(f.inputs.length,1);
 await a.getByRole('button',{name:'Edit event details'}).click();
 await a.getByLabel('Event title').fill('Physics revision');
 await a.getByRole('button',{name:'Review corrected event'}).click();await a.getByText('Physics revision',{exact:true}).waitFor();
 f.fields.title='French club';await extract(b,'student-b.txt');
 await b.getByText('French club',{exact:true}).waitFor();assert.equal(await b.getByText('Physics revision').count(),0);
 const download=a.waitForEvent('download');await a.getByRole('button',{name:'Approve and download .ics'}).click();const file=await download;
 assert.equal(file.suggestedFilename(),'oron-event.ics');const bytes=await readFile(await file.path(),'utf8');
 assert.equal(new ICAL.Event(new ICAL.Component(ICAL.parse(bytes)).getFirstSubcomponent('vevent')).summary,'Physics revision');
 await a.getByRole('status').getByText(/finish importing/).waitFor();
 const superseding=await f.post('student-b',f.file('A newer notice in another tab'));
 assert.equal(superseding.status,200);
 await b.getByRole('button',{name:'Discard review'}).click();await b.getByLabel('Event attachment').waitFor();
 const current=await superseding.json();
 assert.equal((await f.post('student-b',{operation:'export',approved:true,token:current.token})).status,200);
 assert.deepEqual(errors,[]);assert.equal(f.inputs.length,3);
});
