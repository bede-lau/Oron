import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/study-goals';

test('signed workspace support is optional, scoped and does not change the goal before reviewed confirmation',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 let now=Date.parse('2026-11-25T17:55:00Z');t.mock.method(Date,'now',()=>now);
 const entry='/goal-support.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'goal-support-fixture',resolveId(id){if(id===entry)return '\0goal-support';},
  load(id){if(id==='\0goal-support')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const writes=[],errors=[];let loseNextOutcomeAck=false;
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async r=>{const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');await r.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async r=>{const req=r.request(),path=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():undefined;
   if(req.method()!=='GET')writes.push({actor,path,body});
   const res=await f.request(actor,path,req.method(),body);
   if(loseNextOutcomeAck&&body?.operation==='deferStep'){loseNextOutcomeAck=false;await r.fulfill({status:503,contentType:'application/json',body:'temporarily unavailable'});return;}
   await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Study goals',exact:true}).waitFor();return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const button=(p,name)=>p.getByRole('button',{name,exact:true}),card=(p,name)=>p.getByRole('article',{name,exact:true});
 const goals=async actor=>(await (await f.request(actor,endpoint)).json()).goals;
 async function create(p,name,tone){
  await p.getByLabel('Study goal',{exact:true}).fill(name);await p.getByLabel('First step').fill('Read one chapter');
  await p.getByLabel('Check-in days').selectOption('3');await p.getByLabel('Check-in time').fill('18:30');
  await p.getByLabel('Check-in tone').selectOption(tone);await button(p,'Review study goal').click();await button(p,'Save study goal').click();await card(p,name).waitFor();
 }
 await create(a,'Study chemistry','gentle');await create(a,'Study history','direct');await create(b,'Study chemistry','direct');
 const before=await goals('student-a');let peer=await goals('student-b');const count=writes.length;
 await button(card(a,'Study chemistry'),'I missed this step').click();
 const support=card(a,'Study chemistry').getByRole('region',{name:'Check-in support'});
 await support.getByText(/A missed step happens/).waitFor();await support.getByText(/two.minute/i).waitFor();await support.getByText(/Read one chapter/).waitFor();
 assert.equal(writes.length,count);assert.deepEqual(await goals('student-a'),before);assert.deepEqual(await goals('student-b'),peer);
 assert.equal(await card(a,'Study history').getByRole('region',{name:'Check-in support'}).count(),0);assert.equal(await card(b,'Study chemistry').getByRole('region',{name:'Check-in support'}).count(),0);

 now=Date.parse('2026-11-26T18:31:00Z');
 await button(a,'Refresh study goals').click();
 peer=await goals('student-b');
 const staleTab=await open('student-a');
 await button(card(a,'Study chemistry'),'Mark step done').click();
 const completion=card(a,'Study chemistry').getByText(/Last study step update: Completed/);
 await completion.waitFor();
 assert.equal(await completion.locator('time').getAttribute('datetime'),new Date(now).toISOString());
 await a.waitForFunction(id=>document.activeElement?.id===id,await completion.getAttribute('id'));
 const completed=(await goals('student-a')).find(goal=>goal.title==='Study chemistry');
 assert.equal(completed.lastStepOutcome.status,'completed');assert.equal(completed.lastStepOutcome.scheduledFor,Date.parse('2026-11-25T18:30:00Z'));
 const historyId=(await goals('student-a')).find(goal=>goal.title==='Study history').id;
 await button(card(staleTab,'Study chemistry'),'Defer this study step').click();
 await staleTab.getByRole('alert').waitFor();
 assert.equal((await goals('student-a')).find(goal=>goal.title==='Study chemistry').lastStepOutcome.status,'completed');
 assert.equal((await goals('student-b'))[0].lastStepOutcome,undefined);
 loseNextOutcomeAck=true;
 await button(card(a,'Study history'),'Defer this study step').click();
 await card(a,'Study history').getByText(/Last study step update: Deferred/).waitFor();
 await a.getByRole('status').filter({hasText:'Your study step is deferred until the next regular check-in.'}).waitFor({state:'attached'});
 assert.equal((await goals('student-a')).find(goal=>goal.title==='Study history').lastStepOutcome.status,'deferred');
 const deferredRequests=writes.filter(item=>item.body?.operation==='deferStep'&&item.body?.id===historyId);
 assert.equal(deferredRequests.length,1);assert.deepEqual(Object.keys(deferredRequests[0].body).sort(),['id','occurrence','operation','version']);
 assert.ok(writes.some(item=>item.actor==='student-a'&&item.body?.operation==='completeStep'&&item.body?.occurrence===Date.parse('2026-11-25T18:30:00Z')));
 assert.ok(writes.some(item=>item.actor==='student-a'&&item.body?.operation==='deferStep'&&item.body?.occurrence===Date.parse('2026-11-25T18:30:00Z')));
 const reloaded=await open('student-a');
 await card(reloaded,'Study chemistry').getByText(/Last study step update: Completed/).waitFor();
 await card(reloaded,'Study history').getByText(/Last study step update: Deferred/).waitFor();
 assert.deepEqual(await goals('student-b'),peer);

 await button(card(a,'Study chemistry'),'I missed this step').click();
 const refreshedSupport=card(a,'Study chemistry').getByRole('region',{name:'Check-in support'});
 await refreshedSupport.getByText(/A missed step happens/).waitFor();
 const beforeRevision=await goals('student-a');
 await button(card(a,'Study chemistry'),'Edit my next step').click();
 assert.equal(await a.getByLabel('First step').inputValue(),'Read one chapter');assert.equal(await a.getByLabel('Check-in days').inputValue(),'3');
 assert.equal(await a.getByLabel('Check-in time').inputValue(),'18:30');assert.equal(await a.getByLabel('Time zone',{exact:true}).inputValue(),'Europe/London');assert.equal(await a.getByLabel('Check-in tone').inputValue(),'gentle');
 await a.getByLabel('First step').fill('Read one page');await button(a,'Review changes').click();
 assert.deepEqual(await goals('student-a'),beforeRevision);await button(a,'Save reviewed changes').click();
 await card(a,'Study chemistry').getByText('Read one page',{exact:true}).waitFor();
 assert.equal(await card(a,'Study chemistry').getByRole('region',{name:'Check-in support'}).count(),0);
 await button(card(a,'Study history'),'Help me make this smaller').click();
 const direct=card(a,'Study history').getByRole('region',{name:'Check-in support'});await direct.getByText(/Choose one small part/).waitFor();await direct.getByText(/two.minute/i).waitFor();
 const otherTab=await open('student-a');await button(card(otherTab,'Study history'),'Revise goal').click();await otherTab.getByLabel('First step').fill('Read one paragraph');await button(otherTab,'Review changes').click();await button(otherTab,'Save reviewed changes').click();
 await button(a,'Refresh study goals').click();await card(a,'Study history').getByText('Read one paragraph',{exact:true}).waitFor();assert.equal(await direct.count(),0);
 await button(card(a,'Study history'),'Help me make this smaller').click();await direct.waitFor();await button(card(a,'Study history'),'Stop goal').click();
 await card(a,'Study history').getByText('Stopped',{exact:true}).waitFor();assert.equal(await button(card(a,'Study history'),'Help me make this smaller').count(),0);
 await card(a,'Study history').getByText(/Last study step update: Deferred/).waitFor();
 assert.deepEqual(await goals('student-b'),peer);assert.deepEqual(errors,[]);
});
