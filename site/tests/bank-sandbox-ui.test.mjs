import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('real bank Settings requires separate history consent and bill-reminder review, and explains partial coverage',async t=>{
  const server=await createServer({configFile:false,root:process.cwd(),plugins:[react()],resolve:{alias:{'@':process.cwd()}},server:{host:'127.0.0.1',port:0}});
  await server.listen();t.after(()=>server.close());
  const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({timezoneId:'Europe/London'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const reads=[],reminders=[];
  const base={source:'Plaid Sandbox',checkedAt:Date.now(),start:'2026-09-01',end:'2026-11-25',total:3,pages:1,complete:true,gaps:[],freshness:{asOf:new Date().toISOString(),state:'recent'},accounts:[],transactions:[]};
  const candidate={merchant:'Test gym',accountName:'Test account',currency:'GBP',cadence:'monthly',estimatedNext:'2026-12-10',evidence:[{date:'2026-09-10',amount:12},{date:'2026-10-10',amount:12},{date:'2026-11-10',amount:12}],reviewToken:'fixture-signed-review'};
  let partial=false;
  await page.route('**/api/bank-sandbox**',async route=>{
    const req=route.request();
    if(req.url().endsWith('/api/bank-sandbox'))return route.fulfill({json:{stage:'connected',configured:true}});
    if(req.url().endsWith('/overview')){const review=req.postDataJSON().reviewRecurring;reads.push(review);return route.fulfill({json:{...base,reviewRecurring:review,candidates:review&&!partial?[candidate]:[],...(partial?{complete:false,gaps:['The provider total changed during pagination.']}:{})}});}
    assert.ok(req.url().endsWith('/review-reminder'));const body=req.postDataJSON();reminders.push(body);return route.fulfill({json:{id:'fixture',dueAt:body.dueAt}});
  });
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/tests/bank-sandbox-harness.html');
  await page.getByRole('button',{name:'Read 30 days of test accounts'}).click();
  await page.getByText(/Showing 0 of 3 transactions/).waitFor();assert.deepEqual(reads,[false]);
  await page.getByRole('button',{name:'Review 90 days for repeating charges'}).click();
  await page.getByText('2026-10-10 · 12 GBP').waitFor();assert.deepEqual(reads,[false,true]);
  const open=page.getByRole('button',{name:'Review a bill reminder for Test gym'});await open.click();
  await page.getByRole('button',{name:'Cancel review'}).click();assert.deepEqual(reminders,[]);
  await open.click();const confirm=page.getByRole('button',{name:'Confirm one-off reminder'});assert.equal(await confirm.isDisabled(),true);
  const localTime=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10)+'T12:00';
  await page.getByLabel(/Reminder time/).fill(localTime);await confirm.click();
  await page.getByText(/Reminder saved for/).waitFor();assert.equal(reminders.length,1);assert.equal(reminders[0].confirmed,true);
  assert.equal(reminders[0].reviewToken,'fixture-signed-review');assert.doesNotMatch(JSON.stringify(reminders),/Test gym|GBP|Test account/);
  partial=true;await page.getByRole('button',{name:'Review 90 days for repeating charges'}).click();
  await page.getByText(/Incomplete coverage/).waitFor();assert.equal(await open.count(),0);assert.deepEqual(errors,[]);
});
