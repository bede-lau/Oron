import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/merchant-requests';

test('signed students keep merchant drafts private through review and safe lost-save recovery',{timeout:60_000},async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const entry='/merchant-request-ui.js';
 const result=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'merchant-request-ui',resolveId(id){return id===entry?'\0merchant-request-ui':undefined;},
  load(id){return id==='\0merchant-request-ui'?"import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-merchant-requests.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Panel));":undefined;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(result)?result[0]:result).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const calls=[],errors=[];let dropConfirm=true;
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(8_000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{let text='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{text=value;},readText:async()=>text}});});
  await page.route('https://student.example.test/',async route=>{await f.landing(actor);await route.fulfill({contentType:'text/html',body:`<!doctype html><main id="root"></main><script type="module" src="${entry}"></script>`});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async route=>{
   const request=route.request(),path=new URL(request.url()).pathname,body=request.postData()?request.postDataJSON():undefined;
   const reply=await f.request(actor,path,request.method(),body),text=await reply.text();calls.push({actor,path,body,status:reply.status,text});
   if(actor==='student-a'&&body?.operation==='confirm'&&dropConfirm){dropConfirm=false;return route.abort('failed');}
   await route.fulfill({status:reply.status,contentType:'application/json',body:text});
  });
  await page.goto('https://student.example.test/');return {context,page};
 }
 const [{context:contextA,page:a},{context:contextB,page:b}]=await Promise.all([open('student-a'),open('student-b')]);t.after(()=>{void contextA.close();void contextB.close();});
 const panel=page=>page.getByRole('region',{name:'Merchant request drafts'});
 await panel(a).getByText('No private merchant request drafts saved yet.').waitFor();await panel(b).getByText('No private merchant request drafts saved yet.').waitFor();
 assert.equal(calls.filter(call=>call.body).length,0,'mounting does not prepare or send a request');
 await panel(a).getByRole('textbox',{name:'Merchant',exact:true}).fill('Campus Books');await panel(a).getByLabel('Recipient email (optional)',{exact:true}).fill('support@example.test');
 await panel(a).getByLabel('Subject').fill('Refund for order 42');await panel(a).getByLabel('Draft body').fill('Hello,\n\nThe book arrived damaged. Please review a refund.\n\nThank you');
 const beforeCopy=calls.length;await panel(a).getByRole('button',{name:'Copy plain draft'}).first().click();
 assert.match(await a.evaluate(()=>navigator.clipboard.readText()),/To: support@example\.test/);assert.equal(calls.length,beforeCopy,'unsaved copy is local');
 await panel(a).getByRole('button',{name:'Review private draft'}).click();const review=panel(a).getByRole('region',{name:'Review private merchant request'});await review.waitFor();
 const request=calls.findLast(call=>call.actor==='student-a'&&call.body?.operation==='review');
 assert.deepEqual(request.body,{operation:'review',kind:'refund',merchant:'Campus Books',recipient:'support@example.test',subject:'Refund for order 42',body:'Hello,\n\nThe book arrived damaged. Please review a refund.\n\nThank you'});
 assert.match(await review.innerText(),/does not send an email or make a request to the merchant/);
 await review.getByRole('button',{name:'Save private draft'}).click();await panel(a).getByRole('alert').filter({hasText:'response is unclear'}).waitFor();
 assert.equal(await review.getByRole('button',{name:'Save private draft'}).count(),0,'a dropped acknowledgement is never retried automatically');
 await review.getByRole('button',{name:'Check private draft status'}).click();await panel(a).getByText('Private draft saved. Nothing was sent to the merchant.').waitFor();
 const saved=panel(a).getByRole('listitem').filter({hasText:'Campus Books'});await saved.getByText('Refund for order 42',{exact:true}).waitFor();
 assert.equal(await panel(b).getByText('Campus Books',{exact:true}).count(),0,'another signed student has an independent empty list');
 const beforeSavedCopy=calls.length;await saved.getByRole('button',{name:'Copy plain draft'}).click();await panel(a).getByRole('status').filter({hasText:'Plain draft copied'}).waitFor();
 assert.equal(calls.length,beforeSavedCopy+1);assert.equal(calls.at(-1).body,undefined,'saved copy first performs a private freshness read');
 const current=(await (await f.request('student-a',endpoint)).json()).drafts[0];
 const externalReview=await f.request('student-a',endpoint,'POST',{operation:'review',kind:current.kind,merchant:current.merchant,recipient:current.recipient,subject:'Refund for order 42, updated',body:current.body,target:{id:current.id,version:current.version}});
 const external=await externalReview.json();assert.equal((await f.request('student-a',endpoint,'POST',{operation:'confirm',token:external.token,approved:true})).status,200);
 await a.evaluate(()=>navigator.clipboard.writeText('Unchanged clipboard'));
 await saved.getByRole('button',{name:'Copy plain draft'}).click();
 await panel(a).getByRole('alert').filter({hasText:'changed'}).waitFor();
 assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),'Unchanged clipboard');
 await saved.getByRole('button',{name:'Edit private draft'}).click();await panel(a).getByRole('button',{name:'Review private draft'}).click();
 await panel(a).getByRole('alert').filter({hasText:'changed'}).waitFor();await panel(a).getByText('Refund for order 42, updated',{exact:true}).waitFor();
 const refreshed=panel(a).getByRole('listitem').filter({hasText:'Refund for order 42, updated'});await refreshed.getByRole('button',{name:'Edit private draft'}).click();await panel(a).getByRole('button',{name:'Review private draft'}).waitFor();
 await panel(a).getByRole('button',{name:'Cancel draft'}).click();
 await refreshed.getByRole('button',{name:'Plan a follow-up'}).click();
 const followUp=refreshed.getByRole('group',{name:'Private merchant follow-up'});
 const date=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
 await followUp.getByLabel('Follow-up date',{exact:true}).fill(date);
 await followUp.getByLabel('Follow-up time',{exact:true}).fill('14:00');
 await followUp.getByLabel('Follow-up time zone',{exact:true}).fill('UTC');
 await followUp.getByRole('button',{name:'Review private follow-up'}).click();
 await followUp.getByText(date+' · 14:00 · UTC · Your day',{exact:true}).waitFor();
 await followUp.getByRole('button',{name:'Save private follow-up'}).click();
 await refreshed.getByRole('status').filter({hasText:'Follow-up saved in Your day'}).waitFor();
 const calendar=await f.request('student-a','/api/student-workspace/day?day=tomorrow&zone=UTC');
 assert.equal(calendar.status,200);assert.match(JSON.stringify((await calendar.json()).items),/Check my refund request for Campus Books/);
 assert.ok(calls.every(call=>call.actor==='student-a'||call.actor==='student-b'),'no provider route or send is present');assert.deepEqual(errors,[]);
});
