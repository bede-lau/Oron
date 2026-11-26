import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two Chromium students review independent public watches, pause, resume and stop', {timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const entry='/private-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'public-watch-fixture',resolveId(id){if(id===entry)return '\0private-watch';},
   load(id){if(id==='\0private-watch')return `import React from 'react';import {createRoot} from 'react-dom/client';
   import Watches from '/app/student-public-watches.tsx';createRoot(document.getElementById('root')).render(React.createElement(Watches,{telegram:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(c=>c.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async route=>{
   assert.equal((await f.landing(actor)).props.watches,true);
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/watches',async route=>{
   const req=route.request(),r=await f.request(actor,'/api/student-workspace/watches',req.method(),req.postData()?req.postDataJSON():undefined);
   await route.fulfill({status:r.status,contentType:'application/json',body:await r.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
 const start=Date.parse('2026-11-25T21:05:00Z');let now=start,revision='Baseline';
 t.mock.method(Date,'now',()=>now);
 await f.link('student-a',101);
 const {atomChannel,atomEntry,atomFeed,atomResponse}=await import('./youtube-atom-fixture.ts');
 let xml=atomFeed([]),tubeSeverity=10;
 const priorFetch=globalThis.fetch;
 globalThis.fetch=async(target,init)=>{
  if(String(target)==='https://www.youtube.com/feeds/videos.xml?channel_id='+atomChannel)return atomResponse(xml);
  if(String(target)==='https://api.tfl.gov.uk/Line/victoria/Status')return Response.json([{id:'victoria',name:'Victoria',modeName:'tube',lineStatuses:[{statusSeverity:tubeSeverity,statusSeverityDescription:tubeSeverity===10?'Good Service':'Minor Delays',validityPeriods:[]}]}],{headers:{date:new Date(now).toUTCString(),age:'0'}});
  if(String(target).startsWith('https://api.telegram.org/'))return priorFetch(target,init);
  if(String(target).endsWith('/robots.txt'))return new Response('User-agent: *\nAllow: /',{headers:{'Content-Type':'text/plain'}});
  return new Response(revision,{headers:{'Content-Type':'text/plain'}});
 };
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 async function watch(page,url){
  await page.getByLabel('Public page URL').fill(url);await page.getByRole('button',{name:'Review public page watch'}).click();
  const panel=page.getByRole('region',{name:'Review public page watch'});await panel.getByText(url,{exact:true}).waitFor();
  await panel.getByText(/first successful check/).waitFor();
  await panel.getByRole('button',{name:'Confirm watch'}).click();
  const saved=page.getByRole('article',{name:url});await saved.getByText('Awaiting first check').waitFor();return saved;
 }
 const url='https://www.gov.uk/student-finance',other='https://www.gov.scot/publications/';
 await a.getByRole('checkbox',{name:/Alert my verified/}).check();await a.getByLabel('Check frequency').selectOption('1');
 const saved=await watch(a,url);await watch(b,other);assert.equal(await b.getByRole('article',{name:url}).count(),0);
 await tickStudentWatches('private-owner',now);now+=3600_000;revision='Quiet change';
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await saved.getByText(/1 change waiting.*Europe\/London/).waitFor();assert.equal(f.sends.length,0);
 now+=9*3600_000;await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await saved.getByText(/Delivery attempt.*Europe\/London/).waitFor();await saved.getByText(/Sent · Telegram message/).waitFor();
 await saved.getByRole('button',{name:'Pause watch'}).click();await saved.getByText(/paused ·/).waitFor();
 await saved.getByRole('button',{name:'Resume with new baseline'}).click();await saved.getByText('Awaiting new baseline').waitFor();
 await saved.getByRole('button',{name:'Stop watch'}).click();await saved.getByText(/stopped ·/).waitFor();
 await b.reload();await b.getByRole('article',{name:other}).getByText(/active ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('slc-news');
 assert.equal(await a.getByLabel('Public page URL').count(),0);
 await a.getByRole('button',{name:'Review news watch'}).click();
 const review=a.getByRole('region',{name:'Review news watch'});await review.getByText(/three most recently/).waitFor();
 await review.getByRole('button',{name:'Edit watch review'}).click();
 assert.equal(await a.getByRole('link',{name:'Student Loans Company news'}).count(),0);
 await a.getByRole('button',{name:'Review news watch'}).click();await review.getByRole('button',{name:'Confirm watch'}).click();
 const slc=a.getByRole('article',{name:'https://www.gov.uk/government/organisations/student-loans-company'});await slc.getByRole('link',{name:'Student Loans Company news'}).waitFor();
 await b.reload();assert.equal(await b.getByRole('link',{name:'Student Loans Company news'}).count(),0);
 await slc.getByRole('button',{name:'Stop watch'}).click();await slc.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('youtube-uploads');await a.getByLabel('YouTube channel URL or ID').fill(atomChannel);
 await a.getByRole('checkbox',{name:/Alert my verified/}).uncheck();await a.getByRole('button',{name:'Review channel watch'}).click();
 const channelReview=a.getByRole('region',{name:'Review channel watch'});await channelReview.getByText(/original upload date/).waitFor();
 await channelReview.getByText('https://www.youtube.com/channel/'+atomChannel,{exact:true}).waitFor();
 await channelReview.getByRole('button',{name:'Confirm watch'}).click();
 const channel=a.getByRole('article',{name:'https://www.youtube.com/channel/'+atomChannel});await channel.getByText('Awaiting first check').waitFor();
 await tickStudentWatches('private-owner',now);
 await a.getByRole('button',{name:'Refresh watch status'}).click();await channel.getByText(/Baseline saved/).waitFor();
 now+=3600_000;const published=new Date(now-60000).toISOString();
 xml=atomFeed([atomEntry('abcdefgh012','An original upload',published)]);
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const upload=channel.getByRole('link',{name:'An original upload'});await upload.waitFor();assert.equal(await upload.getAttribute('href'),'https://www.youtube.com/watch?v=abcdefgh012');
 await channel.getByText('Uploaded '+published.slice(0,16).replace('T',' ')+' UTC',{exact:false}).waitFor();
 await b.reload();assert.equal(await b.getByRole('article',{name:'https://www.youtube.com/channel/'+atomChannel}).count(),0);
 await channel.getByRole('button',{name:'Stop watch'}).click();await channel.getByText(/stopped ·/).waitFor();
 await a.getByLabel('Watch source').selectOption('tfl-line');await a.getByLabel('Tube line',{exact:true}).selectOption('victoria');
 await a.getByLabel('Check frequency').selectOption(String(5/60));await a.getByRole('button',{name:'Review Tube watch'}).click();
 const tubeReview=a.getByRole('region',{name:'Review Tube watch'});await tubeReview.getByText('Victoria line status',{exact:true}).waitFor();
 await tubeReview.getByText(/Every 5 minutes.*Workspace only/).waitFor();await tubeReview.getByRole('button',{name:'Confirm watch'}).click();
 const tube=a.getByRole('article',{name:'https://api.tfl.gov.uk/Line/victoria/Status'});await tube.getByText('Awaiting first check').waitFor();
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const status=tube.getByRole('list',{name:'Last verified Tube line status'});await status.getByRole('link',{name:'Victoria line · Good Service'}).waitFor();
 tubeSeverity=9;now+=300_000;await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const delay=status.getByRole('link',{name:'Victoria line · Minor Delays'});await delay.waitFor();assert.equal(await delay.getAttribute('href'),'https://tfl.gov.uk/tube-dlr-overground/status/');
 await tube.getByText(/Powered by TfL Open Data/).waitFor();await b.reload();assert.equal(await b.getByRole('article',{name:'https://api.tfl.gov.uk/Line/victoria/Status'}).count(),0);
 await tube.getByRole('button',{name:'Stop watch'}).click();await tube.getByText(/stopped ·/).waitFor();
 assert.deepEqual(f.sends.map(s=>s.chatId),['101']);assert.deepEqual(errors,[]);
});
