import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

import {tickHeaders} from '../../scheduler-service/index.mjs';
import {venueEvent,venueResponse} from './vortex-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const watches='/api/student-workspace/watches';
const venue='https://www.vortexjazz.co.uk/events/';
const eventUrl=id=>'https://www.vortexjazz.co.uk/event/event-'+id+'/';

test('two student workspaces review independent venue watches and only the linked student receives one matching new concert',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const {POST}=await import('../app/api/[...path]/route.ts');
 let now=Date.parse('2026-11-27T10:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const setupTime=now,concert=Date.parse('2027-07-17T19:30:00Z');
 const secret='student-concert-signed-scheduler-fixture-'.repeat(2);
 Object.assign(env,{SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true',STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 await f.link('student-a',101);
 const transport=globalThis.fetch,reads=[];
 const events=[[101,'Old Blue Quartet',setupTime-86400000]];
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url.startsWith('https://api.telegram.org/'))return transport(input,init);
  assert.equal(url,venue+'?ical=1');reads.push(url);
  return venueResponse(events.map(([id,title,created])=>venueEvent(id,title,concert,created,now)));
 };
 async function tick(){
  const response=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-venue-watches'}),body:'{}'}));
  assert.equal(response.status,200);
 }
 const entry='/student-vortex-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-vortex-watch',resolveId(id){if(id===entry)return '\0student-vortex-watch';},
  load(id){if(id==='\0student-vortex-watch')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await ctx.newPage();
  page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(String(e)));
  await page.route('https://student.example.test/',async r=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),res=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   await route.fulfill({status:res.status,contentType:'application/json',body:await res.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Your student workspace'}).waitFor();return page;
 }


 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const label=phrase=>'Vortex Jazz Club · Title contains “'+phrase+'”';
 const card=(page,phrase)=>page.getByRole('article',{name:label(phrase),exact:true});
 const review=page=>page.getByRole('region',{name:'Review concert watch'});
 const refresh=page=>page.getByRole('button',{name:'Refresh watch status'}).click();
 const watchRows=async actor=>(await (await f.request(actor,watches)).json()).watches;
 async function select(page,phrase){
  await page.getByLabel('Watch source').selectOption('vortex-concerts');
  await page.getByLabel('Artist or title words (optional)').fill(phrase);
  await page.getByLabel('Check frequency',{exact:true}).selectOption('1');
 }
 await select(b,'');
 await b.getByRole('button',{name:'Review concert watch'}).click();
 await review(b).getByText('Vortex Jazz Club · All new listings',{exact:true}).waitFor();
 await review(b).getByRole('button',{name:'Edit watch review'}).click();
 assert.equal((await watchRows('student-b')).length,0);
 await select(a,'Blue Quartet');await select(b,'Copper Trio');
 const telegram=page=>page.getByRole('checkbox',{name:/Alert my verified/});
 await telegram(a).check();assert.equal(await telegram(b).count(),0);
 // Keyboard submission follows the same explicit review and confirmation boundaries.
 await a.getByRole('button',{name:'Review concert watch'}).focus();await a.keyboard.press('Enter');
 await b.getByRole('button',{name:'Review concert watch'}).click();
 for(const [page,phrase,destination] of [[a,'Blue Quartet',/private chat ending in 101/],[b,'Copper Trio',/Workspace only/]]){
  await review(page).getByText(label(phrase),{exact:true}).waitFor();
  await review(page).getByText(venue,{exact:true}).waitFor();
  await review(page).getByText(/Every 1 hour/).filter({hasText:destination}).waitFor();
 }
 await tick();
 assert.equal((await watchRows('student-a')).length,0);assert.equal((await watchRows('student-b')).length,0);
 assert.equal(f.sends.length,0);
 await review(a).getByRole('button',{name:'Confirm watch'}).focus();await a.keyboard.press('Enter');
 await review(b).getByRole('button',{name:'Confirm watch'}).click();
 await card(a,'Blue Quartet').getByText('Awaiting first check').waitFor();
 await card(b,'Copper Trio').getByText('Awaiting first check').waitFor();
 now+=60000;await tick();await refresh(a);await refresh(b);
 for(const [page,phrase] of [[a,'Blue Quartet'],[b,'Copper Trio']]){
  await card(page,phrase).getByText('No new matching listing recorded since the baseline.').waitFor();
  assert.equal(await card(page,phrase).getByRole('link',{name:/Old Blue/}).count(),0);
 }
 assert.ok(reads.length>=2);assert.equal(f.sends.length,0);
 now+=3600000;
 events.push([102,'LATE Blúe Quartet Sessions',now-60000],[103,'The Copper Trio',now-60000],[104,'Blue Quartets and Copper Trios',now-60000]);
 await tick();await refresh(a);await refresh(b);
 for(const [page,phrase,id,title,other] of [[a,'Blue Quartet',102,'LATE Blúe Quartet Sessions','Copper Trio'],[b,'Copper Trio',103,'The Copper Trio','Blue Quartet']]){
  const list=card(page,phrase).getByRole('list',{name:'New matching Vortex listings'});
  const listing=list.getByRole('link',{name:title,exact:true});await listing.waitFor();
  assert.equal(await listing.getAttribute('href'),eventUrl(id));assert.equal(await list.getByRole('listitem').count(),1);
  assert.match(await list.innerText(),/Calendar start 2027-07-17 19:30 \(London\)/);
  assert.equal(await list.locator('time').getAttribute('datetime'),'2027-07-17T19:30');
  assert.equal(await card(page,other).count(),0);
 }
 assert.deepEqual(f.sends.map(s=>s.chatId),['101']);assert.ok(f.sends[0].text.includes(eventUrl(102)));
 assert.doesNotMatch(f.sends[0].text,/Copper Trio|event-103/);
 now+=3600000;await tick();assert.equal(f.sends.length,1);
 assert.deepEqual(errors,[]);
});
