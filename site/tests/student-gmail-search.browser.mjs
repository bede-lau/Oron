import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {googleFixture,mailApi,contentApi} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('signed students search Gmail Inbox headers with separate consent, pagination and stale-result protection',{timeout:60_000},async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();f.enableContent();
 async function connect(actor,api,sub){
  const started=await f.request(actor,api,'POST',{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,api)).json();assert.equal(review.phase,'review');
  assert.equal((await f.request(actor,api,'POST',{operation:'confirm',version:review.version})).status,200);
  return (await (await f.request(actor,api)).json()).version;
 }
 const metadataA=await connect('student-a',mailApi,'fixture-a-111111'),metadataB=await connect('student-b',mailApi,'fixture-b-222222');
 const entry='/gmail-search-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-gmail-search-fixture',resolveId(id){if(id===entry)return '\0student-gmail-search';},
  load(id){if(id==='\0student-gmail-search')return "import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-google-calendar.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Panel,{gmail:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let hold=false,releaseSearch;
 async function open(actor,sharedContext){
  const context=sharedContext??await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/',async route=>{assert.equal((await f.landing(actor)).branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/student-workspace/gmail*',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():undefined;
   if(actor==='student-a'&&path===contentApi&&body?.operation==='searchInbox'&&hold)await new Promise(resolve=>{releaseSearch=resolve;});
   const response=await f.request(actor,path,req.method(),body),payload=await response.text();calls.push({actor,path,method:req.method(),body,status:response.status,payload});
   await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});
  });
  await page.goto('http://localhost/');return {context,page};
 }
 const [{context:ca,page:a},{context:cb,page:b}]=await Promise.all([open('student-a'),open('student-b')]);t.after(()=>{void ca.close();void cb.close();});
 const {page:a2}=await open('student-a',ca);
 const panel=p=>p.getByRole('region',{name:'Student Gmail Inbox'}),search=p=>panel(p).getByRole('region',{name:'Search Gmail Inbox'});
 await panel(a).waitFor();await a.waitForTimeout(150);
 try{await search(a).getByRole('button',{name:'Connect Gmail search access'}).waitFor();}
 catch{throw new Error(JSON.stringify({text:await a.locator('body').innerText(),calls:calls.map(x=>({path:x.path,method:x.method,status:x.status,body:x.body})),pageErrors:errors}));}
 assert.equal(await search(a).getByRole('button',{name:'Search Inbox'}).count(),0,'search setup is reachable before any message selection or body read');
 await a.route('https://accounts.google.com/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><p>Google authorization fixture</p>'}));
 await search(a).getByRole('button',{name:'Connect Gmail search access'}).click();
 await a.getByText('Google authorization fixture',{exact:true}).waitFor();
 const startCall=calls.findLast(x=>x.actor==='student-a'&&x.path===contentApi&&x.body?.operation==='start');assert.ok(startCall);
 const auth=new URL(JSON.parse(startCall.payload).url);assert.equal(auth.searchParams.get('scope'),'openid https://www.googleapis.com/auth/gmail.readonly');
 assert.equal((await f.request('student-a',f.approvalPath(auth,'fixture-a-111111'))).status,303);
 await a.goto('http://localhost/');await search(a).getByRole('button',{name:'Confirm Gmail search access'}).waitFor();
 await search(a).getByRole('button',{name:'Confirm Gmail search access'}).click();
 await search(a).getByLabel('Gmail search query').waitFor();
 const contentA=(await (await f.request('student-a',contentApi)).json()).version;
 const contentB=await connect('student-b',contentApi,'fixture-b-222222');
 await a.reload();await b.reload();await search(a).getByLabel('Gmail search query').waitFor();await search(b).getByLabel('Gmail search query').waitFor();
 await search(a).getByLabel('Gmail search query').fill('subject:seminar');await search(a).getByRole('button',{name:'Search Inbox'}).click();
 const resultA=panel(a).getByRole('region',{name:'Gmail search results'});await resultA.getByText('Seminar 20',{exact:true}).waitFor();
 assert.equal(await resultA.locator('li').count(),1);assert.equal(await resultA.getByText('fixture-a-111111@example.test',{exact:true}).count(),1);
 assert.match(await resultA.innerText(),/source checked/);assert.equal(await resultA.getByRole('button',{name:'Select this message to read'}).count(),1);
 assert.equal(f.contentCalls.length,0,'search result checking never fetches full message bodies');
 await resultA.getByRole('button',{name:'Load more results'}).click();await resultA.getByText('Seminar 21',{exact:true}).waitFor();
 assert.equal(await resultA.locator('li').count(),2,'repeated resultKey is deduplicated across pages');
 assert.equal(await resultA.getByText('Seminar 20',{exact:true}).count(),1);
 assert.ok(f.searchCalls.some(url=>new URL(url).searchParams.get('q')==='subject:seminar'));
 assert.ok(f.searchCalls.some(url=>new URL(url).searchParams.get('pageToken')==='second-search-page'));
 assert.equal(calls.filter(x=>x.actor==='student-a'&&x.path===contentApi&&x.body?.operation==='searchInbox').length,2);

 await search(b).getByLabel('Gmail search query').fill('subject:seminar');await search(b).getByRole('button',{name:'Search Inbox'}).click();
 const resultB=panel(b).getByRole('region',{name:'Gmail search results'});await resultB.getByText('fixture-b-222222@example.test',{exact:true}).waitFor();
 assert.equal(await resultB.getByText('fixture-a-111111@example.test',{exact:true}).count(),0,'student A headers never appear in student B results');

 // Hold an authenticated provider search open, revoke that search grant, and notify the other tab.
 hold=true;await search(a).getByRole('button',{name:'Search Inbox'}).click();
 for(let i=0;i<30&&!releaseSearch;i++)await a.waitForTimeout(50);
 assert.equal(typeof releaseSearch,'function','search reached the held provider request');
 assert.equal((await f.request('student-a',contentApi,'POST',{operation:'disconnect',version:contentA})).status,200);
 await a2.evaluate(()=>new BroadcastChannel('oron-student-google-changed:/api/student-workspace/gmail-content').postMessage('changed'));
 try{await search(a).getByRole('button',{name:'Connect Gmail search access'}).waitFor();}
 catch{throw new Error(JSON.stringify({text:await a.locator('body').innerText(),calls:calls.slice(-8).map(x=>({actor:x.actor,path:x.path,method:x.method,status:x.status,body:x.body})),contentStatus:await f.request('student-a',contentApi).then(r=>r.json()),pageErrors:errors}));}
 hold=false;releaseSearch();releaseSearch=undefined;
 await a.waitForTimeout(100);
 assert.equal(await panel(a).getByRole('region',{name:'Gmail search results'}).count(),0,'late provider results are cleared after grant revocation');
 assert.equal(f.contentCalls.length,0);
 assert.notEqual(metadataA,metadataB);assert.notEqual(contentA,contentB);
 assert.deepEqual(errors,[]);
});
