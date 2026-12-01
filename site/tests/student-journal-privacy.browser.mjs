import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/journal';

test('a stale overview choice cannot re-enable a paused private journal',async t=>{
 const f=studentFixture();t.after(f.close);t.mock.method(Date,'now',()=>Date.parse('2026-12-01T12:00:00Z'));
 const entry='/journal-privacy-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'journal-privacy-fixture',resolveId(id){if(id===entry)return '\0journal-privacy';},load(id){if(id==='\0journal-privacy')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const errors=[],requests=[];let withholdOverview=false;
 async function open(actor,label){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{assert.equal((await f.landing(actor)).branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),body=request.postData()?request.postDataJSON():undefined;requests.push({label,path:url.pathname,method:request.method(),body});
   const response=await f.request(actor,url.pathname+url.search,request.method(),body);let payload=await response.text();
   if(withholdOverview&&actor==='student-a'&&url.pathname===path&&request.method()==='GET'){
    withholdOverview=false;payload=JSON.stringify({...JSON.parse(payload),overview:null});
   }
   await route.fulfill({status:response.status,contentType:'application/json',body:payload});
  });
  await page.goto('https://student.example.test/');return page;
 }
 const button=(page,name)=>page.getByRole('button',{name,exact:true});
 const report=page=>page.getByRole('region',{name:'Seven-day overview'});
 const preferences=async()=>await (await f.request('student-a',path)).json();
 const saved=page=>page.getByRole('region',{name:'Saved journal entries'});
 const current=await open('student-a','current');await button(current,'Enable journal').click();
 await current.getByLabel('Reflection',{exact:true}).fill('Retained private note.');await button(current,'Save entry').click();await saved(current).getByText('Retained private note.',{exact:true}).waitFor();
 await button(current,'Enable weekly overview').click();await report(current).waitFor();
 for(const [date,note] of [['2026-11-18','Earlier private note one.'],['2026-11-19','Earlier private note two.'],['2026-11-20','Earlier private note three.']]){
  const response=await f.request('student-a',path,'POST',{date,mood:4,note,requestId:crypto.randomUUID()});assert.equal(response.status,201);
 }
 const through=current.getByLabel('Week ending');await through.fill('2026-11-20');
 const historical=current.waitForResponse(response=>new URL(response.url()).pathname===path&&new URL(response.url()).searchParams.get('through')==='2026-11-20');
 await button(current,'Show this week').click();assert.equal((await historical).status(),200);
 await report(current).getByText('Report period 2026-11-14 to 2026-11-20.').waitFor();
 await report(current).getByText('Entry dates 2026-11-18, 2026-11-19, 2026-11-20').waitFor();
 assert.equal(await through.inputValue(),'2026-11-20','the active historical boundary remains selected');
 withholdOverview=true;
 await button(current,'Show this week').click();
 await current.getByText('The selected weekly report is unavailable. Try again or choose the latest week.').waitFor();
 assert.equal(await report(current).count(),0,'a failed selected read never reveals the previously loaded default report');
 assert.equal(await through.inputValue(),'2026-11-20','an unavailable period can be retried without re-entering the date');
 const sameDate=current.waitForResponse(response=>new URL(response.url()).pathname===path&&new URL(response.url()).searchParams.get('through')==='2026-11-20');await button(current,'Show this week').click();assert.equal((await sameDate).status(),200,'same-date Show explicitly refreshes the selected report');
 await report(current).getByText('Report period 2026-11-14 to 2026-11-20.').waitFor();
 const latest=current.waitForResponse(response=>new URL(response.url()).pathname===path&&new URL(response.url()).search==='');
 await button(current,'Latest week').click();assert.equal((await latest).status(),200,'Latest resolves the current day on the server');
 await report(current).getByText('Report period 2026-11-25 to 2026-12-01.').waitFor();
 await through.fill('2026-11-20');await button(current,'Show this week').click();
 await report(current).getByText('Report period 2026-11-14 to 2026-11-20.').waitFor();
 const other=await open('student-a','other');await button(other,'Turn off weekly overview').click();await button(other,'Enable weekly overview').waitFor();
 const closed=current.waitForResponse(response=>new URL(response.url()).pathname===path&&new URL(response.url()).searchParams.get('through')==='2026-11-20');await button(current,'Show this week').click();assert.equal((await closed).status(),200);
 await button(current,'Enable weekly overview').waitFor();assert.equal(await report(current).count(),0);assert.equal(await current.getByLabel('Week ending').count(),0,'a current signed response with overview off closes both historical and default reports');
 await button(current,'Enable weekly overview').click();await report(current).waitFor();
 const stale=await open('student-a','stale');await report(stale).waitFor();
 const peer=await open('student-b','peer');await button(peer,'Enable journal').click();await peer.getByLabel('Reflection',{exact:true}).fill('Peer private note.');await button(peer,'Save entry').click();await saved(peer).getByText('Peer private note.',{exact:true}).waitFor();
 await button(current,'Pause journal').click();await button(current,'Enable journal').waitFor();
 const before= requests.filter(row=>row.label==='stale'&&row.path===path+'/preferences'&&row.method==='POST').length;
 const rejected=stale.waitForResponse(response=>new URL(response.url()).pathname===path+'/preferences'&&response.request().method()==='POST');
 await button(stale,'Turn off weekly overview').click();assert.equal((await rejected).status(),409);
 const staleMutation=requests.at(-1);assert.equal(typeof staleMutation?.body?.preferencesRevision,'string','the stale intent is fenced by its signed preference revision');
 await stale.getByRole('alert').waitFor();
 assert.deepEqual((await preferences()).preferences,{enabled:false,overview:false},'a stale overview-only action must not revive the journal');
 assert.equal(await report(stale).count(),0,'the unconfirmed stale tab must not render a report');
 assert.equal(await button(stale,'Pause journal').count(),0);assert.equal(await button(stale,'Turn off weekly overview').count(),0);
 assert.equal(await stale.getByRole('heading',{name:'Add an entry'}).count(),0,'the stale form closes until its signed state is refreshed');
 assert.equal(requests.filter(row=>row.label==='stale'&&row.path===path+'/preferences'&&row.method==='POST').length,before+1,'there is one rejected write and no automatic retry');
 const refreshed=stale.waitForResponse(response=>new URL(response.url()).pathname===path&&response.request().method()==='GET');
 await button(stale,'Refresh journal').click();await refreshed;await button(stale,'Enable journal').waitFor();
 assert.equal(requests.filter(row=>row.label==='stale'&&row.path===path+'/preferences'&&row.method==='POST').length,before+1,'explicit refresh is read-only');
 await saved(stale).getByText('Retained private note.',{exact:true}).waitFor();
 assert.equal(await saved(peer).getByText('Peer private note.',{exact:true}).count(),1,'another signed student stays unaffected');

 // A stable opt-in may legitimately withhold its report during a consent epoch.
 await button(current,'Enable journal').click();await button(current,'Enable weekly overview').waitFor();
 withholdOverview=true;const writesBeforeRecovery=requests.filter(row=>row.label==='current'&&row.path===path+'/preferences'&&row.method==='POST').length;
 await button(current,'Enable weekly overview').click();await button(current,'Refresh weekly overview').waitFor();
 assert.equal(await report(current).count(),0,'a withheld report is not rendered as current');
	 const overviewRefreshed=current.waitForResponse(response=>new URL(response.url()).pathname===path&&response.request().method()==='GET');
	 await button(current,'Refresh weekly overview').click();await overviewRefreshed;await report(current).waitFor();
 assert.equal(requests.filter(row=>row.label==='current'&&row.path===path+'/preferences'&&row.method==='POST').length,writesBeforeRecovery+1,'overview recovery adds no preference write');
 assert.deepEqual(errors,[]);
});
