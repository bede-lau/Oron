import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two students review private selected-month targets without mixing manual estimates, stale reviews, or peers',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const ledger='/api/student-workspace/spending-ledger',budgets=ledger+'/budgets',entry='student-monthly-budget.js';
 const add=async(actor,fields)=>{const id=crypto.randomUUID(),review=await f.request(actor,ledger+'/review','POST',{operation:'add',id,expectedVersion:null,fields});assert.equal(review.status,200);const draft=await review.json();assert.equal((await f.request(actor,ledger+'/confirm','POST',{token:draft.token,confirmed:true})).status,200);};
 await add('student-a',{date:'2027-07-12',amount:'25.00',currency:'GBP',kind:'expense',basis:'recorded',category:'Food'});
 await add('student-a',{date:'2027-07-13',amount:'10.00',currency:'GBP',kind:'expense',basis:'estimated',category:'Food'});
 await add('student-b',{date:'2027-07-12',amount:'90.00',currency:'GBP',kind:'expense',basis:'recorded',category:'Food'});
 const out=await build({root:process.cwd(),configFile:false,logLevel:'error',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:entry,resolveId(id){if(id===entry)return '\0'+entry;},load(id){if(id==='\0'+entry)return "import React from 'react';import {createRoot} from 'react-dom/client';import Ledger from '/app/oron-spending-ledger.tsx';createRoot(document.querySelector('main')).render(React.createElement(Ledger,{endpoint:'/api/student-workspace/spending-ledger'}));";}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const chunks=new Map((Array.isArray(out)?out[0]:out).output.filter(row=>row.type==='chunk').map(row=>[row.fileName,row.code]));const main=(Array.isArray(out)?out[0]:out).output.find(row=>row.isEntry);const scriptId='/'+main.fileName;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const errors=[],calls=[];let failPeerLoad=true,loseConfirm=true,failStatus=true;
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),chunk=chunks.get(url.pathname.slice(1));
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+scriptId+'"></script>'});
   if(chunk)return route.fulfill({contentType:'application/javascript',body:chunk});
   if(!url.pathname.startsWith(ledger))throw Error('Unexpected request '+url.pathname);
   const method=request.method(),body=method==='POST'?request.postDataJSON():undefined;
   calls.push({actor,path:url.pathname+url.search,method,body});
   const unavailable=()=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Temporary fixture interruption.'})});
   if(actor==='student-b'&&failPeerLoad&&url.pathname===budgets&&url.searchParams.get('month')==='2027-07'){
    failPeerLoad=false;return unavailable();
   }
   if(url.pathname===budgets&&body?.operation==='status'&&failStatus){failStatus=false;return unavailable();}
   const response=await f.request(actor,url.pathname+url.search,method,body);
   if(url.pathname===budgets&&body?.operation==='confirm'&&loseConfirm){assert.equal(response.status,200);loseConfirm=false;return unavailable();}
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('https://monthly-budget.example/');await page.getByRole('button',{name:'Open private ledger'}).click();return {context,page};
 }
 const {page:a}=await open('student-a');const {page:b}=await open('student-b');
 const choose=async(page)=>{await page.getByLabel('Choose any month').fill('2027-07');await page.getByRole('button',{name:'Choose month'}).click();};await choose(a);await choose(b);
 const panel=a.getByRole('region',{name:'Private monthly budget target'});await panel.getByText('Private monthly budget target').waitFor();
 assert.equal(calls.filter(call=>call.actor==='student-a'&&call.path==='/api/student-workspace/spending-ledger/budgets?month=2027-07'&&call.method==='GET').length,1);
 await panel.getByLabel('Expense category').selectOption('Food');await panel.getByLabel('Monthly target').fill('100');await panel.getByLabel('Set aside (optional)').fill('15');await panel.getByRole('button',{name:'Review private target'}).click();
 const review=panel.getByRole('region',{name:'Review private budget target'});await review.getByText(/Food · 100\.00 GBP target · 15\.00 GBP set aside/).waitFor();assert.equal(calls.filter(call=>call.actor==='student-a'&&call.path===budgets&&call.method==='POST'&&call.body.operation==='confirm').length,0,'review must not save a target');
 await review.getByRole('button',{name:'Save private target'}).click();
 await panel.getByRole('alert').getByText(/outcome is unclear/i).waitFor();
 assert.equal(await review.getByRole('button',{name:'Save private target'}).isDisabled(),true);
 await review.getByRole('button',{name:'Check saved target'}).click();
 await panel.getByRole('alert').getByText('Temporary fixture interruption.').waitFor();
 await review.getByRole('button',{name:'Check saved target'}).click();
 await panel.getByText('Private budget target saved.').waitFor();
 assert.equal(calls.filter(call=>call.actor==='student-a'&&call.path===budgets&&call.body?.operation==='confirm').length,1);await panel.getByRole('region',{name:'Current private budget comparison'}).getByText('Recorded expenses · 25.00 GBP.').waitFor();await panel.getByText('Including estimated manual expenses · 35.00 GBP.').waitFor();await panel.getByText('50.00 GBP remaining including estimates and set-aside.').waitFor();
 const peer=b.getByRole('region',{name:'Private monthly budget target'});
 await peer.getByRole('alert').getByText('Temporary fixture interruption.').waitFor();
 await peer.getByRole('button',{name:'Refresh private targets'}).click();
 await peer.getByRole('button',{name:'Review private target'}).waitFor();
 assert.equal(await peer.getByRole('region',{name:'Saved private budget targets'}).count(),0,'a peer cannot see another student target');
 // A later ledger change updates the local comparison after the selected-month ledger refreshes.
 const current=await (await f.request('student-a',ledger)).json(),food=current.entries.find(item=>item.category==='Food'&&item.basis==='estimated');
 const ledgerReview=await f.request('student-a',ledger+'/review','POST',{operation:'edit',id:food.id,expectedVersion:food.version,fields:{date:'2027-07-13',amount:'20.00',currency:'GBP',kind:'expense',basis:'estimated',category:'Food'}});const edit=await ledgerReview.json();await f.request('student-a',ledger+'/confirm','POST',{token:edit.token,confirmed:true});
 await a.getByRole('button',{name:'Refresh ledger'}).click();await panel.getByText('40.00 GBP remaining including estimates and set-aside.').waitFor();
 // A saved target survives a close/reopen and the exact scoped month reread.
 await a.getByRole('button',{name:'Close private ledger'}).click();await a.getByRole('button',{name:'Open private ledger'}).click();await choose(a);await panel.getByText(/Food · 100\.00 GBP · 15\.00 GBP set aside/).waitFor();
 // A second tab changes the exact target; the first tab's review is refused and refreshes instead of showing stale data.
 const {page:other}=await open('student-a');await choose(other);const otherPanel=other.getByRole('region',{name:'Private monthly budget target'});await otherPanel.getByRole('button',{name:'Edit target'}).click();await otherPanel.getByLabel('Monthly target').fill('120');await otherPanel.getByRole('button',{name:'Review private target'}).click();await otherPanel.getByRole('button',{name:'Save private target'}).click();await otherPanel.getByText('Private budget target saved.').waitFor();
 await panel.getByRole('button',{name:'Edit target'}).click();await panel.getByLabel('Monthly target').fill('110');await panel.getByRole('button',{name:'Review private target'}).click();await panel.getByRole('alert').getByText(/budget changed|Refresh this month/i).waitFor();assert.equal(await panel.getByRole('region',{name:'Review private budget target'}).count(),0,'stale target reviews must not remain confirmable');
 await panel.getByText(/Food · 120\.00 GBP/).waitFor();
 await panel.getByLabel('Expense category').selectOption('');
 assert.equal(await panel.getByLabel('Monthly target').inputValue(),'');
 await panel.getByLabel('Expense category').selectOption('Food');
 assert.equal(await panel.getByLabel('Monthly target').inputValue(),'120.00');
 await panel.getByLabel('Set aside (optional)').fill('0.00');
 await panel.getByRole('button',{name:'Review private target'}).click();
 await review.getByRole('button',{name:'Save private target'}).click();
 await panel.getByText('Private budget target saved.').waitFor();
 await panel.getByText('75.00 GBP remaining including estimates and set-aside.').waitFor();
 await panel.getByRole('button',{name:'Review removal'}).click();
 await review.getByRole('button',{name:'Remove private target'}).click();
 await panel.getByText('Private budget target removed.').waitFor();
 assert.equal(await panel.getByRole('region',{name:'Saved private budget targets'}).count(),0);
 assert.equal((await (await f.request('student-a',ledger)).json()).entries.length,2);
 assert.deepEqual(errors,[]);
});
