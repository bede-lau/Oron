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

test('two Chromium students open their private ledgers, review a bill independently of entry date, and see its due state on reopen',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});f.allowGoals([]);
 let now=Date.parse('2027-04-02T08:55:00Z');t.mock.method(Date,'now',()=>now);
 const entry='bill-ledger-fixture',scriptId='/private-ledger.js';
 const out=await build({root:process.cwd(),configFile:false,logLevel:'error',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:entry,resolveId(id){if(id===entry)return '\0'+entry;},load(id){if(id==='\0'+entry)return "import React from 'react';import {createRoot} from 'react-dom/client';import Ledger from '/app/oron-spending-ledger.tsx';createRoot(document.querySelector('main')).render(React.createElement(Ledger,{endpoint:'/api/student-workspace/spending-ledger'}));";}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(out)?out[0]:out).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const errors=[];
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'Europe/London'});const page=await ctx.newPage();await page.clock.install({time:new Date(now)});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async r=>{
   const q=r.request(),url=new URL(q.url());
   if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+scriptId+'"></script>'});
   if(url.pathname===scriptId)return r.fulfill({contentType:'application/javascript',body:script});
   if(!url.pathname.startsWith('/api/student-workspace/spending-ledger'))throw Error('Unexpected request '+url.pathname);
   const response=await f.request(actor,url.pathname+url.search,q.method(),q.method()==='POST'?q.postDataJSON():undefined);
   await r.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('https://ledger-fixture.example/');await page.getByRole('button',{name:'Open private ledger'}).click();return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 // The month is a user choice even before that month has any entries.
 const month=a.getByLabel('Choose any month');await month.fill('2027-07',{timeout:3000});await a.getByRole('button',{name:'Choose month'}).click();
 const limit=a.getByRole('region',{name:'Monthly expense limit'});await limit.getByLabel('Monthly expense limit').fill('200');
 await limit.getByText('There are no recorded expenses in this currency for this month.').waitFor();
 await limit.getByLabel('Set aside for other costs').fill('30');await limit.getByText(/Including the amount set aside.*170.00 GBP below your limit/).waitFor();
 // Emulate a browser that falls back to text for type=month; this is not a Safari or Firefox run.
 await month.evaluate(element=>{element.type='text';});await month.fill('2027-');await a.getByRole('button',{name:'Choose month'}).click();
 await a.getByRole('alert').getByText('Enter a month as YYYY-MM').waitFor();assert.equal(await a.getByLabel('Ledger period').inputValue(),'2027-07');
 assert.equal(await limit.getByLabel('Monthly expense limit').inputValue(),'200');
 await month.fill('2027-07');await a.getByRole('button',{name:'Choose month'}).click();
 await b.getByLabel('Choose any month').fill('2027-07');await b.getByRole('button',{name:'Choose month'}).click();
 assert.equal(await b.getByText(/170.00 GBP|200.00 GBP/).count(),0);
 assert.equal(await b.getByRole('region',{name:'Monthly expense limit'}).getByLabel('Monthly expense limit').inputValue(),'');
 const add=a.getByRole('form',{name:'Ledger entry'});
 await add.getByLabel('Date',{exact:true}).fill('2027-07-12');await add.getByLabel('Amount',{exact:true}).fill('25');
 await add.getByLabel('Category (optional)').fill('Lunch');await add.getByRole('button',{name:'Review entry'}).click();
 await a.getByRole('region',{name:'Review ledger change'}).getByText('2027-07-12 · 25.00 GBP · recorded expense · Lunch').waitFor();
 await a.getByRole('button',{name:'Save reviewed entry'}).click();await limit.getByText(/Recorded expenses.*175.00 GBP below your limit/).waitFor();
 await limit.getByText(/Including the amount set aside.*145.00 GBP below your limit/).waitFor();
 await add.getByLabel('Date',{exact:true}).fill('2027-07-13');await add.getByLabel('Amount',{exact:true}).fill('10');
 await add.getByLabel('Basis').selectOption('estimated');await add.getByRole('button',{name:'Review entry'}).click();await a.getByRole('button',{name:'Save reviewed entry'}).click();
 await limit.getByText(/Including estimated expenses.*165.00 GBP below your limit/).waitFor();await limit.getByText(/Including the amount set aside.*135.00 GBP below your limit/).waitFor();
 await add.getByLabel('Date',{exact:true}).fill('2027-07-14');await add.getByLabel('Amount',{exact:true}).fill('80');
 await add.getByLabel('Currency').selectOption('EUR');await add.getByLabel('Category (optional)').fill('Books');
 await add.getByRole('button',{name:'Review entry'}).click();await a.getByRole('region',{name:'Review ledger change'}).getByText('2027-07-14 · 80.00 EUR · recorded expense · Books').waitFor();
 await a.getByRole('button',{name:'Save reviewed entry'}).click();await a.getByRole('region',{name:'Ledger entries'}).getByText(/80.00 EUR.*Books/).waitFor();
 await limit.getByText(/Including the amount set aside.*135.00 GBP below your limit/).waitFor();
 // Re-read B's signed ledger after A's writes, not just B's original empty snapshot.
 await Promise.all([b.waitForResponse(response=>response.url().endsWith('/api/student-workspace/spending-ledger')&&response.request().method()==='GET'&&response.status()===200),b.getByRole('button',{name:'Refresh ledger'}).click()]);
 await b.getByRole('region',{name:'Ledger entries'}).getByText('No entries for this month.').waitFor();
 assert.equal(await b.getByText(/Lunch|Books|25.00 GBP|10.00 GBP|80.00 EUR|135.00 GBP/).count(),0);
 assert.equal(await b.getByRole('region',{name:'Monthly expense limit'}).getByLabel('Monthly expense limit').inputValue(),'');
 await month.fill('2027-08');await a.getByRole('button',{name:'Choose month'}).click();assert.equal(await limit.getByLabel('Monthly expense limit').inputValue(),'');
 await limit.getByLabel('Monthly expense limit').fill('100');await a.getByRole('button',{name:'Close private ledger'}).click();await a.getByRole('button',{name:'Open private ledger'}).click();
 await a.getByLabel('Choose any month').fill('2027-08');await a.getByRole('button',{name:'Choose month'}).click();assert.equal(await a.getByRole('region',{name:'Monthly expense limit'}).getByLabel('Monthly expense limit').inputValue(),'');
 const edit=a.getByRole('form',{name:'Ledger entry'});await edit.getByLabel('Date',{exact:true}).fill('2027-03-02');await edit.getByLabel('Amount',{exact:true}).fill('34.50');
 await edit.getByLabel('Basis').selectOption('estimated');await edit.getByLabel('Category (optional)').fill('Utilities');
 await edit.getByRole('button',{name:'Review entry'}).click();await a.getByRole('button',{name:'Save reviewed entry'}).click();
 const panel=a.getByRole('region',{name:'Bill reminders',exact:true});
 await panel.getByLabel('Expense for this reminder').selectOption({label:'2027-03-02 · 34.50 GBP · estimated expense · Utilities'});
 await panel.getByLabel('Bill due',{exact:true}).fill('2027-04-03T12:00');await panel.getByLabel('Remind me at').fill('2027-04-02T10:00');await panel.getByLabel('Bill time zone').fill('Europe/London');
 await panel.getByRole('button',{name:'Review bill reminder'}).focus();await a.keyboard.press('Enter');
 const review=panel.getByRole('region',{name:'Review bill reminder'});await review.getByText(/Your manual entry.*34.50 GBP.*estimated expense/).waitFor();
 await a.waitForFunction(()=>document.activeElement?.tagName==='H5');await review.getByText(/Bill due 2027-04-03 at 12:00.*Reminder 2027-04-02 at 10:00/).waitFor();
 await review.getByText('Workspace only').waitFor();await review.getByRole('button',{name:'Confirm bill reminder'}).click();
 const saved=panel.getByRole('list',{name:'Saved bill reminders'});await saved.getByText('Upcoming',{exact:true}).waitFor();
 await a.waitForFunction(()=>document.activeElement?.tagName==='SELECT'&&document.activeElement.closest('label')?.textContent.includes('Expense for this reminder'));
 now=Date.parse('2027-04-02T09:00:00Z');await a.clock.fastForward(300100);await saved.getByText('Reminder due',{exact:true}).waitFor();
 now=Date.parse('2027-04-03T11:00:00Z');await a.reload();await a.getByRole('button',{name:'Open private ledger'}).click();await saved.getByText('Bill due time reached',{exact:true}).waitFor();
 await b.reload();await b.getByRole('button',{name:'Open private ledger'}).click();await b.getByLabel('Expense for this reminder').waitFor();assert.equal(await b.getByText(/Utilities|34.50 GBP/).count(),0);
 assert.equal(await panel.getByRole('checkbox').count(),0);assert.deepEqual(errors,[]);
});
