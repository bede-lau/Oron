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

test('signed student forecasts reviewed subscriptions separately from ledger actuals and recovers a stale stop',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});f.allowGoals([]);
 const now=Date.parse('2027-04-02T08:55:00Z');t.mock.method(Date,'now',()=>now);
 const endpoint='/api/student-workspace/spending-ledger/subscriptions',entry='subscription-ledger-fixture',scriptId='/private-subscriptions.js';
 const out=await build({root:process.cwd(),configFile:false,logLevel:'error',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:entry,resolveId(id){if(id===entry)return '\0'+entry;},load(id){if(id==='\0'+entry)return "import React from 'react';import {createRoot} from 'react-dom/client';import Ledger from '/app/oron-spending-ledger.tsx';createRoot(document.querySelector('main')).render(React.createElement(Ledger,{endpoint:'/api/student-workspace/spending-ledger'}));";}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(out)?out[0]:out).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const errors=[];let ambiguousOnce=true;const confirmBodies=[];
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();await page.clock.install({time:new Date(now)});page.on('pageerror',failure=>errors.push(failure.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+scriptId+'"></script>'});
   if(url.pathname===scriptId)return route.fulfill({contentType:'application/javascript',body:script});
   if(!url.pathname.startsWith('/api/student-workspace/spending-ledger'))throw Error('Unexpected request '+url.pathname);
   const body=request.method()==='POST'?request.postDataJSON():undefined;
   if(url.pathname===endpoint&&body?.operation==='confirm')confirmBodies.push(body);
   const response=await f.request(actor,url.pathname+url.search,request.method(),body);
   if(url.pathname===endpoint&&body?.operation==='confirm'&&ambiguousOnce){ambiguousOnce=false;return route.fulfill({status:500,contentType:'application/json',body:'{"error":"Temporary response failure"}'});}
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('https://student-subscriptions.example/');await page.getByRole('button',{name:'Open private ledger'}).click();return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await a.getByLabel('Choose any month').fill('2032-02');await a.getByRole('button',{name:'Choose month'}).click();
 const ledgerForm=a.getByRole('form',{name:'Ledger entry'});
 await ledgerForm.getByLabel('Date',{exact:true}).fill('2032-02-12');await ledgerForm.getByLabel('Amount',{exact:true}).fill('25.00');await ledgerForm.getByRole('button',{name:'Review entry'}).click();
 await a.getByRole('button',{name:'Save reviewed entry'}).click();await a.getByRole('region',{name:'Currency totals'}).getByText(/Recorded expenses 25\.00 GBP/).waitFor();
 const panel=a.getByRole('region',{name:'Student subscriptions'});
 await panel.getByLabel('Subscription name').fill('Monthly service');await panel.getByLabel('Amount per bill').fill('9.99');await panel.getByLabel('First billing date').fill('2032-01-31');
 await panel.getByRole('button',{name:'Review subscription'}).click();await panel.getByRole('region',{name:'Review subscription change'}).getByText(/Monthly service · 9\.99 GBP · monthly · billing day 2032-01-31/).waitFor();
 await panel.getByRole('button',{name:'Save reviewed subscription'}).click();await panel.getByRole('status').getByText('Subscription saved.').waitFor();
 assert.equal(confirmBodies.length,2);assert.equal(confirmBodies[0].token,confirmBodies[1].token,'ambiguous response retries the same signed review token once');
 await panel.getByRole('list',{name:'Expected subscription bills'}).getByText(/2032-02-29 · Monthly service · 9\.99 GBP/).waitFor();
 await panel.getByRole('region',{name:'Subscription forecast by currency'}).getByText('GBP · 9.99 GBP').waitFor();
 await a.getByRole('region',{name:'Currency totals'}).getByText(/Recorded expenses 25\.00 GBP/).waitFor();
 await b.getByLabel('Choose any month').fill('2032-02');await b.getByRole('button',{name:'Choose month'}).click();
 await b.getByRole('region',{name:'Student subscriptions'}).getByText('No subscriptions saved yet.').waitFor();
 const saved=await (await f.request('student-a',endpoint+'?month=2032-02')).json(),item=saved.items[0];
 await panel.getByRole('button',{name:'Edit',exact:true}).click();await panel.getByLabel('Amount per bill').fill('12.34');await panel.getByRole('button',{name:'Review subscription change'}).click();
 await panel.getByRole('region',{name:'Review subscription change'}).getByText(/12\.34 GBP/).waitFor();await panel.getByRole('button',{name:'Save reviewed subscription'}).click();
 await panel.getByRole('status').getByText('Subscription saved.').waitFor();await panel.getByRole('region',{name:'Subscription forecast by currency'}).getByText('GBP · 12.34 GBP').waitFor();
 const competing=await f.request('student-a',endpoint,'POST',{operation:'review',action:'edit',id:item.id,expectedVersion:saved.items[0].version,fields:{name:'Monthly service',amount:'15.00',currency:'GBP',billingDate:'2032-01-31',cadence:'monthly'}});
 assert.equal(competing.status,409,'the original version cannot be reused after the edit');
 const current=await (await f.request('student-a',endpoint+'?month=2032-02')).json(),version=current.items[0].version;
 await panel.getByRole('button',{name:'Stop'}).click();await panel.getByRole('button',{name:'Confirm stop'}).waitFor();
 const race=await f.request('student-a',endpoint,'POST',{operation:'review',action:'edit',id:item.id,expectedVersion:version,fields:{name:'Monthly service',amount:'15.00',currency:'GBP',billingDate:'2032-01-31',cadence:'monthly'}});
 assert.equal(race.status,200);assert.equal((await f.request('student-a',endpoint,'POST',{operation:'confirm',confirmed:true,token:(await race.json()).token})).status,200);
 await panel.getByRole('button',{name:'Confirm stop in Oron'}).click();await panel.getByRole('status').getByText('That subscription changed before it could be saved. Current details are refreshed. Review it again.').waitFor();
 await panel.getByText(/Monthly service · 15\.00 GBP · monthly · first bill 2032-01-31 · Active/).waitFor();
 await panel.getByRole('button',{name:'Stop'}).click();await panel.getByRole('button',{name:'Confirm stop in Oron'}).click();await panel.getByRole('status').getByText('Subscription stopped in Oron.').waitFor();
 await panel.getByText(/Monthly service · 15\.00 GBP · monthly · first bill 2032-01-31 · Stopped/).waitFor();
 await panel.getByText('No subscription bills are forecast for this month.').waitFor();assert.deepEqual(errors,[]);
});
