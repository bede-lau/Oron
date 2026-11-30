import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
import {venueEvent,venueResponse} from './vortex-calendar-fixture.ts';
import {vortexFeed} from '../lib/oron/vortex-events.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/vortex-reminders';

test('signed students request, review and explicitly save isolated Vortex event reminders',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 let now=Date.parse('2026-11-27T10:00:00Z');t.mock.method(Date,'now',()=>now);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b','student-c'])});
 f.allow(['student-a','student-b','student-c']);f.allowGoals(['student-a','student-b']);
 const start=Date.parse('2027-06-30T23:30:00Z'),created=now-60_000;
 let providerReads=0;
 const transport=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  assert.equal(String(input),vortexFeed);assert.equal(init?.redirect,'manual');providerReads++;
  if(providerReads===1)return new Response('fixture unavailable',{status:503});
  return venueResponse([venueEvent(501,'Late Summer Quartet',start,created,now)]);
 };
 t.after(()=>{globalThis.fetch=transport;});
 const entry='/student-vortex-reminder.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-vortex-reminder-browser',resolveId(id){if(id===entry)return '\0student-vortex-reminder';},
  load(id){if(id==='\0student-vortex-reminder')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let failConfirmOnce=true;
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await ctx.newPage();
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(String(error)));
  await page.route('https://student.example.test/',async route=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await route.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),body=request.postData()?request.postDataJSON():undefined;
   if(url.pathname===endpoint){
    calls.push({actor,operation:body?.operation,body});
    if(actor==='student-a'&&body?.operation==='confirm'&&failConfirmOnce){failConfirmOnce=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture save acknowledgement lost.'})});return;}
   }
   const response=await f.request(actor,url.pathname,request.method(),body);
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');
  await page.getByRole('heading',{name:'Your student workspace'}).waitFor();
  return page;
 }
 const [a,b,c]=await Promise.all([open('student-a'),open('student-b'),open('student-c')]);
 assert.equal(providerReads,0,'opening signed workspaces must not check Vortex');
 assert.equal(calls.filter(call=>call.operation==='list').length,0,'listing requires an explicit request');
 assert.equal(await c.getByRole('button',{name:'Find a Vortex event reminder'}).count(),0,'watch capability alone must not show event reminders');
 assert.equal((await f.request('student-c',endpoint,'POST',{operation:'list'})).status,404);
 await a.getByRole('button',{name:'Find a Vortex event reminder'}).click();
 await a.getByText('The official event calendar is unavailable. Try again.').waitFor();
 assert.equal(providerReads,1);
 await a.getByRole('button',{name:'Reload Vortex listings'}).click();
 const eventSelect=a.getByRole('region',{name:'Vortex event reminder'}).getByRole('combobox');await eventSelect.waitFor();
 assert.equal(providerReads,2);assert.equal(await eventSelect.locator('option').count(),2);
 await eventSelect.selectOption({index:1});
 assert.equal(await a.getByRole('region',{name:'Vortex event reminder'}).getByLabel('Reminder date (London)').inputValue(),'2027-06-30');
 assert.equal(await a.getByRole('region',{name:'Vortex event reminder'}).getByLabel('Reminder time (London)').inputValue(),'23:30');
 await a.getByRole('region',{name:'Vortex event reminder'}).getByRole('button',{name:'Review reminder'}).click();
 const review=a.getByRole('region',{name:'Reminder review'});await review.waitFor();
 assert.match(await review.innerText(),/Wednesday, 30 June 2027 at 23:30 London time/);
 assert.equal(await a.getByRole('link',{name:'Check this event on Vortex'}).getAttribute('href'),'https://www.vortexjazz.co.uk/event/event-501/');
 assert.equal((await f.request('student-a','/api/student-workspace/study-goals')).status,200);
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,0,'review must not save a reminder');
 assert.equal(await a.getByRole('link',{name:'Open official TfL Journey Planner'}).getAttribute('href'),'https://tfl.gov.uk/plan-a-journey/');
 await review.getByRole('button',{name:'Change reminder time'}).click();
 await a.getByRole('region',{name:'Vortex event reminder'}).getByLabel('Reminder time (London)').fill('22:15');
 await a.getByRole('region',{name:'Vortex event reminder'}).getByRole('button',{name:'Review reminder'}).click();
 const changed=a.getByRole('region',{name:'Reminder review'});await changed.waitFor();
 assert.match(await changed.innerText(),/Wednesday, 30 June 2027 at 22:15 London time/);
 await changed.getByRole('button',{name:'Confirm and save reminder'}).click();
 await a.getByText('This confirmation was not acknowledged. Retry the same confirmation; the reviewed reminder is unchanged.').waitFor();
 const confirmCalls=calls.filter(call=>call.actor==='student-a'&&call.operation==='confirm');
 assert.equal(confirmCalls.length,1);assert.equal(typeof confirmCalls[0].body.token,'string');
 await a.getByRole('button',{name:'Retry same confirmation'}).click();
 await a.getByRole('heading',{name:'Reminder saved'}).waitFor();
 const retried=calls.filter(call=>call.actor==='student-a'&&call.operation==='confirm');
 assert.equal(retried.length,2);assert.equal(retried[1].body.token,retried[0].body.token,'retry must reuse the exact token');
 assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get()?.n,1);
 assert.deepEqual((await (await f.request('student-b','/api/student-workspace/study-goals')).json()).goals,[]);
 assert.equal(await b.getByRole('heading',{name:'Reminder saved'}).count(),0);
 await b.getByRole('button',{name:'Find a Vortex event reminder'}).click();
 await b.getByRole('region',{name:'Vortex event reminder',exact:true}).getByRole('combobox').waitFor();
 assert.equal(await b.getByRole('heading',{name:'Reminder saved'}).count(),0);
 assert.deepEqual(calls.filter(call=>call.operation==='confirm').map(call=>call.actor),['student-a','student-a']);
 assert.deepEqual(errors,[]);
});
