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

test('signed student ledger exports only fresh, scoped, minimal entries for the chosen period',async t=>{
 const f=studentFixture();t.after(f.close);
 Object.assign(env,{STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});f.allowGoals([]);
 const endpoint='/api/student-workspace/spending-ledger';
 const makeEntry=async(actor,date,amount,currency,basis,kind,category)=>{
  const id=crypto.randomUUID();
  const review=await f.request(actor,endpoint+'/review','POST',{operation:'add',id,expectedVersion:null,fields:{date,amount,currency,basis,kind,category}});
  assert.equal(review.status,200);const draft=await review.json();
  const saved=await f.request(actor,endpoint+'/confirm','POST',{token:draft.token,confirmed:true});assert.equal(saved.status,200);
  return id;
 };
 await makeEntry('student-a','2027-07-12','25.00','GBP','recorded','expense','Lunch');
 await makeEntry('student-a','2027-07-13','10.00','GBP','estimated','expense','Transport');
 await makeEntry('student-a','2027-07-14','80.00','EUR','recorded','expense','Books');
 const augustId=await makeEntry('student-a','2027-08-02','50.00','GBP','estimated','income','Grant');
 await makeEntry('student-b','2027-07-12','9.00','GBP','recorded','income','Peer private');
 const entry='student-ledger-export.js',scriptId='/student-ledger-export.js';
 const out=await build({root:process.cwd(),configFile:false,logLevel:'error',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:entry,resolveId(id){if(id===entry)return '\0'+entry;},load(id){if(id==='\0'+entry)return "import React from 'react';import {createRoot} from 'react-dom/client';import Ledger from '/app/oron-spending-ledger.tsx';createRoot(document.querySelector('main')).render(React.createElement(Ledger,{endpoint:'/api/student-workspace/spending-ledger'}));";}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(out)?out[0]:out).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];let failNextGet=false,malformedNextGet=false,holdNextGet=null;const calls=[];
 async function open(actor){
  const context=await browser.newContext();const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+scriptId+'"></script>'});
   if(url.pathname===scriptId)return route.fulfill({contentType:'application/javascript',body:script});
   if(!url.pathname.startsWith(endpoint))throw Error('Unexpected request '+url.pathname);
   calls.push({actor,path:url.pathname,method:request.method(),cache:request.headers()['cache-control']||''});
   if(url.pathname===endpoint&&request.method()==='GET'&&holdNextGet){const held=holdNextGet;holdNextGet=null;held.started();try{await held.wait;}finally{held.settled();}}
   if(url.pathname===endpoint&&request.method()==='GET'&&failNextGet){failNextGet=false;return route.fulfill({status:503,contentType:'application/json',body:'{}'});}
   if(url.pathname===endpoint&&request.method()==='GET'&&malformedNextGet){malformedNextGet=false;return route.fulfill({status:200,contentType:'application/json',body:'{"entries":"invalid"}'});}
   const response=await f.request(actor,url.pathname+url.search,request.method(),request.method()==='POST'?request.postDataJSON():undefined);
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('https://ledger-export-fixture.example/');await page.getByRole('button',{name:'Open private ledger'}).click();
  return {context,page};
 }
 async function download(page,expectedName){const event=page.waitForEvent('download');await page.getByRole('button',{name:/Export .* as JSON/}).click();const file=await event;assert.equal(file.suggestedFilename(),expectedName);return JSON.parse(await (await file.createReadStream()).toArray().then(chunks=>Buffer.concat(chunks).toString()));}
 const {page:a}=await open('student-a');const {page:b}=await open('student-b');
 const aMonth=a.getByLabel('Choose any month');
 await aMonth.fill('2027-07');await a.getByRole('button',{name:'Choose month'}).click();
 const initialGets=calls.filter(call=>call.actor==='student-a'&&call.path===endpoint&&call.method==='GET').length;
 const selected=await download(a,'oron-manual-ledger-2027-07.json');
 assert.equal(calls.filter(call=>call.actor==='student-a'&&call.path===endpoint&&call.method==='GET').length,initialGets+1,'export must perform a fresh signed read');
 assert.deepEqual(selected,{source:'manual-ledger',month:'2027-07',entries:[
  {date:'2027-07-14',amountMinor:8000,currency:'EUR',kind:'expense',basis:'recorded',category:'Books'},
  {date:'2027-07-13',amountMinor:1000,currency:'GBP',kind:'expense',basis:'estimated',category:'Transport'},
  {date:'2027-07-12',amountMinor:2500,currency:'GBP',kind:'expense',basis:'recorded',category:'Lunch'},
 ]});
 assert.doesNotMatch(JSON.stringify(selected),/Peer private|student-a|student-b|revision|version|token|totals|budget|subscription|id/);
 const peerAll=await download(b,'oron-manual-ledger.json');assert.equal(peerAll.source,'manual-ledger');assert.equal(peerAll.month,null);assert.equal(peerAll.entries.length,1);assert.equal(peerAll.entries[0].category,'Peer private');
 // A stale tab exports the current authoritative rows after a correction made elsewhere.
 const {page:stale}=await open('student-a');
 const currentResponse=await f.request('student-a',endpoint);assert.equal(currentResponse.status,200);const current=await currentResponse.json();
 const old=current.entries.find(entry=>entry.id===augustId);assert.ok(old);
 const reviewed=await f.request('student-a',endpoint+'/review','POST',{operation:'edit',id:old.id,expectedVersion:old.version,fields:{date:'2027-08-02',amount:'62.50',currency:'GBP',basis:'recorded',kind:'income',category:'Updated grant'}});
 assert.equal(reviewed.status,200);const correction=await reviewed.json();assert.equal((await f.request('student-a',endpoint+'/confirm','POST',{token:correction.token,confirmed:true})).status,200);
 const staleExport=await download(stale,'oron-manual-ledger.json');assert.deepEqual(staleExport,{source:'manual-ledger',month:null,entries:[
  {date:'2027-08-02',amountMinor:6250,currency:'GBP',kind:'income',basis:'recorded',category:'Updated grant'},
  {date:'2027-07-14',amountMinor:8000,currency:'EUR',kind:'expense',basis:'recorded',category:'Books'},
  {date:'2027-07-13',amountMinor:1000,currency:'GBP',kind:'expense',basis:'estimated',category:'Transport'},
  {date:'2027-07-12',amountMinor:2500,currency:'GBP',kind:'expense',basis:'recorded',category:'Lunch'},
 ]});
 assert.equal(JSON.stringify(staleExport).includes(augustId),false);
 // Empty months are represented as an actual empty export, not omitted or replaced by all entries.
 await aMonth.fill('2027-09');await a.getByRole('button',{name:'Choose month'}).click();
 const empty=await download(a,'oron-manual-ledger-2027-09.json');assert.deepEqual(empty,{source:'manual-ledger',month:'2027-09',entries:[]});
 // A malformed/unavailable fresh read creates no file and can be retried.
 let failedDownloads=0;a.on('download',()=>failedDownloads++);failNextGet=true;
 await a.getByRole('button',{name:'Export selected month as JSON'}).click();
 await a.getByRole('alert').getByText('I couldn’t refresh your ledger. Nothing was exported.').waitFor();
 assert.equal(failedDownloads,0);
 const retry=await download(a,'oron-manual-ledger-2027-09.json');assert.deepEqual(retry,{source:'manual-ledger',month:'2027-09',entries:[]});assert.equal(failedDownloads,1);
 malformedNextGet=true;await a.getByRole('button',{name:'Export selected month as JSON'}).click();
 await a.getByRole('alert').getByText('I couldn’t refresh your ledger. Nothing was exported.').waitFor();assert.equal(failedDownloads,1);
 // The selected period is captured at click time while a fresh request is held.
 await aMonth.fill('2027-07');await a.getByRole('button',{name:'Choose month'}).click();
 let releaseHeld,startedHeld;const started=new Promise(resolve=>{startedHeld=resolve;});
 holdNextGet={wait:new Promise(resolve=>{releaseHeld=resolve;}),started:startedHeld,settled:()=>{}};
 const beforeHeld=calls.filter(call=>call.actor==='student-a'&&call.path===endpoint&&call.method==='GET').length;
 const heldDownload=a.waitForEvent('download');const exportButton=a.getByRole('button',{name:'Export selected month as JSON'});
 await exportButton.click();await started;await exportButton.click({force:true});
 assert.equal(calls.filter(call=>call.actor==='student-a'&&call.path===endpoint&&call.method==='GET').length,beforeHeld+1,'duplicate click must not issue another fresh read');
 await aMonth.fill('2027-08');await a.getByRole('button',{name:'Choose month'}).click();releaseHeld();
 const heldFile=await heldDownload;assert.equal(heldFile.suggestedFilename(),'oron-manual-ledger-2027-07.json');const heldJson=JSON.parse(await (await heldFile.createReadStream()).toArray().then(chunks=>Buffer.concat(chunks).toString()));assert.equal(heldJson.month,'2027-07');
 // Closing the panel aborts an in-flight export; no download can arrive afterward.
 let releaseAbort,startedAbort,settleAbort;const abortStarted=new Promise(resolve=>{startedAbort=resolve;}),abortSettled=new Promise(resolve=>{settleAbort=resolve;});
 holdNextGet={wait:new Promise(resolve=>{releaseAbort=resolve;}),started:startedAbort,settled:settleAbort};
 let abortedDownloads=0;a.on('download',()=>abortedDownloads++);
 await a.getByRole('button',{name:'Export selected month as JSON'}).click();await abortStarted;
 await a.getByRole('button',{name:'Close private ledger'}).click();releaseAbort();await abortSettled;
 assert.equal(abortedDownloads,0);await a.getByRole('button',{name:'Open private ledger'}).waitFor();
 assert.deepEqual(errors,[]);
});
