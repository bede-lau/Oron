import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import ICAL from 'ical.js';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two signed students paste notices, review only current literal sources, and make no calendar writes before approval',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const entry='/pasted-calendar-browser.js',calls=[],errors=[];let holdNextA=false,heldA=null,expireNextB=false;
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'pasted-calendar-browser',resolveId(id){if(id===entry)return '\0pasted-calendar-browser';},
  load(id){if(id==='\0pasted-calendar-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Capture from '/app/student-calendar-capture.tsx';createRoot(document.querySelector('main')).render(React.createElement(Capture));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.__pastedNoticeInjected=false;});
  await page.route('https://fixture.example.test/',async r=>{assert.equal((await f.landing(actor)).props.calendarCapture,true);await r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/calendar-capture',async r=>{
   const req=r.request(),headers=req.headers(),form=headers['content-type']?.startsWith('multipart/form-data'),body=form?await new Response(req.postDataBuffer(),{headers}).formData():req.postDataJSON(),operation=form?body.get('consent'):body.operation;
   const identity=expireNextB&&actor==='student-b'?null:actor;if(identity===null)expireNextB=false;
   const response=await f.post(identity,body),text=await response.text();calls.push({actor,identity,operation,status:response.status,text});
   if(holdNextA&&actor==='student-a'&&operation==='extract'){
    holdNextA=false;const held=heldA;heldA=null;held.ready();await held.release;
   }
   await r.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:text});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const paste=p=>p.getByLabel('Class notice or chat excerpt'),extract=p=>p.getByRole('button',{name:'Extract event for review'}),review=p=>p.getByRole('region',{name:'Review event file'});
 const old='A old notice: Seminar, 18 January 2027, 13:00–14:00 London, Science Hall.';
 const current='A current notice: Algebra seminar, 18 January 2027, 14:00–15:00 London, Science Hall. <img src=x onerror="window.__pastedNoticeInjected=true">';
 const noticeB='B private notice: French club, 19 January 2027, 14:00–15:00 London, Science Hall.';
 await a.getByRole('radio',{name:'Paste notice'}).check();await b.getByRole('radio',{name:'Paste notice'}).check();
 assert.equal(await extract(a).isDisabled(),true);assert.equal(await extract(b).isDisabled(),true);assert.equal(calls.length,0);

 // Hold A's completed server result, change the source while it is in flight, then prove the stale response cannot render.
 holdNextA=true;let ready,release;const arrived=new Promise(resolve=>{ready=resolve;}),gate=new Promise(resolve=>{release=resolve;});heldA={ready,release:gate};
 await paste(a).fill(old);assert.equal(calls.length,0,'typing alone does not submit a notice');await extract(a).click();await arrived;
 assert.equal(await extract(a).isDisabled(),true);assert.equal(await paste(a).isDisabled(),false);
 await paste(a).fill(current);assert.equal(await review(a).count(),0);release();
 await a.waitForLoadState('networkidle');assert.equal(await review(a).count(),0,'late result from the old source stays cleared');
 assert.equal(await paste(a).inputValue(),current);assert.equal(await extract(a).isEnabled(),true);
 await extract(a).click();await review(a).getByText('Algebra seminar',{exact:true}).waitFor();
 const pastedA=review(a).getByRole('region',{name:'Pasted notice'});await pastedA.getByText(current,{exact:true}).waitFor();
 assert.equal(await pastedA.locator('img,script').count(),0,'hostile source is shown as literal text');
 assert.equal(await a.evaluate(()=>window.__pastedNoticeInjected),false);
 assert.match(await review(a).innerText(),/Source pasted-notice\.txt/);
 assert.equal(await review(a).getByRole('button',{name:'Approve and download .ics'}).count(),1);
 assert.equal(await a.locator('a[download="oron-event.ics"]').count(),0);

 Object.assign(f.fields,{title:'French club',start:'2027-01-19T14:00:00+00:00',end:'2027-01-19T15:00:00+00:00'});
 await paste(b).fill(noticeB);assert.equal(calls.filter(c=>c.actor==='student-b').length,0);await extract(b).click();
 await review(b).getByText('French club',{exact:true}).waitFor();const pastedB=review(b).getByRole('region',{name:'Pasted notice'});await pastedB.getByText(noticeB,{exact:true}).waitFor();
 assert.equal(await b.getByText(current,{exact:true}).count(),0);assert.equal(await a.getByText(noticeB,{exact:true}).count(),0);
 const currentA=calls.findLast(c=>c.actor==='student-a'&&c.operation==='extract');
 assert.ok(currentA);const token=JSON.parse(currentA.text).token;
 assert.equal((await f.post('student-b',{operation:'export',approved:true,token})).status,409,'student B cannot approve student A\'s current review');
 assert.deepEqual(calls.map(c=>[c.actor,c.operation]),[['student-a','extract'],['student-a','extract'],['student-b','extract']]);
 assert.equal(f.inputs.length,3,'all extraction is served by the synthetic provider fixture');
 assert.equal(await a.getByRole('button',{name:'Approve and download .ics'}).count(),1);
 assert.equal(await b.getByRole('button',{name:'Approve and download .ics'}).count(),1);
 await pastedA.getByRole('button',{name:'Edit pasted notice'}).click();await paste(a).waitFor();
 assert.equal(await paste(a).inputValue(),current,'the visible edit escape returns to the current source');
 assert.equal(await extract(a).isEnabled(),true);
 assert.equal((await f.post('student-a',{operation:'export',approved:true,token})).status,409,'editing retires the original review on the server');
 const downloading=b.waitForEvent('download');
 await review(b).getByRole('button',{name:'Approve and download .ics'}).click();
 const download=await downloading;
 assert.equal(download.suggestedFilename(),'oron-event.ics');
 const calendar=new ICAL.Component(ICAL.parse(await readFile(await download.path(),'utf8')));
 const events=calendar.getAllSubcomponents('vevent');assert.equal(events.length,1);
 const event=new ICAL.Event(events[0]);
 assert.equal(event.summary,'French club');
 assert.equal(event.startDate.toJSDate().toISOString(),'2027-01-19T14:00:00.000Z');
 // Model an expired B session on the next operation. B's old source and textarea draft must clear; A remains independent.
 expireNextB=true;await review(b).getByRole('button',{name:'Discard review'}).click();
 await paste(b).waitFor();assert.equal(await review(b).count(),0);assert.equal(await paste(b).inputValue(),'');
 assert.equal(await b.getByText(noticeB,{exact:true}).count(),0);assert.equal(await paste(a).inputValue(),current);
 assert.deepEqual(calls.map(c=>[c.actor,c.identity,c.operation,c.status]),[
  ['student-a','student-a','extract',200],['student-a','student-a','extract',200],['student-b','student-b','extract',200],
  ['student-a','student-a','discard',200],['student-b','student-b','export',200],['student-b',null,'discard',401]
 ]);
 assert.deepEqual(calls.map(c=>[c.actor,c.operation]),[['student-a','extract'],['student-a','extract'],['student-b','extract'],['student-a','discard'],['student-b','export'],['student-b','discard']]);
 assert.deepEqual(errors,[]);
});
