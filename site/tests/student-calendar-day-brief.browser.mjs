import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two signed students include Google events in one private timeline and discard a stale day response',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 await f.connect('student-a','100000000000001001');await f.connect('student-b','100000000000002002');
 for(const [actor,title] of [['student-a','pack the lab notebook'],['student-b','bring the sketchbook']]){
  const draft=await (await f.request(actor,'/api/student-workspace/day','POST',{text:'Remind me to '+title+' tomorrow at 09:00 Europe/London',timeZone:'Europe/London'})).json();
  assert.equal((await f.request(actor,'/api/student-workspace/day','POST',{text:'confirm reminder',version:draft.version,timeZone:'Europe/London'})).status,200);
 }
 let outage=true,holdB=false,heldResolve=()=>{},releaseResolve=()=>{};
 f.atEvents(async()=>{if(outage)throw new Error('synthetic provider outage');});
 const entry='/calendar-day-brief.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-calendar-brief-ui',resolveId(id){if(id===entry)return '\0student-calendar-brief-ui';},load(id){if(id==='\0student-calendar-brief-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import Day from '/app/student-day.tsx';createRoot(document.querySelector('main')).render(React.createElement(Day,{telegram:false,googleCalendar:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();
  await page.route('https://fixture.example/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async route=>{
   const request=route.request(),url=new URL(request.url()),body=request.method()==='GET'?undefined:request.postDataJSON();
   try{
    const result=await f.request(actor,url.pathname+url.search,request.method(),body);
    let responseBody=await result.text();
    if(url.pathname==='/api/student-workspace/day'&&body?.operation==='calendar-brief'&&actor==='student-b'&&result.ok){
     let value=JSON.parse(responseBody);
     value={...value,googleCalendar:body.day==='today'?{state:'checked',checkedAt:Date.now(),partial:false,events:[{title:'Old selection event',time:'08:00'}]}:{state:'checked',checkedAt:Date.now(),partial:false,events:[]}};
     responseBody=JSON.stringify(value);
     if(body.day==='today'&&holdB){holdB=false;heldResolve();await waitForRelease;}
    }
    await route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:responseBody});
   }catch(error){if(!request.isNavigationRequest())try{await route.fulfill({status:500,contentType:'text/plain',body:String(error)});}catch{}}
  });
  await page.goto('https://fixture.example/');return {context,page};
 }
 const [one,two]=await Promise.all([open('student-a'),open('student-b')]);
 await one.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 const timeline=one.page.getByRole('region',{name:'Daily timeline'});
 await one.page.getByRole('button',{name:'Include Google events'}).waitFor();
 await one.page.getByRole('button',{name:'Include Google events'}).click();
 await timeline.getByText('Google Calendar is unavailable. Your workspace items are still shown.').waitFor();
 await timeline.getByText('pack the lab notebook').waitFor();
 outage=false;f.atEvents();
 await one.page.getByRole('button',{name:'Include Google events'}).click();
 await timeline.getByText('Seminar 100000000000001001').waitFor();
 await timeline.getByText('Your workspace · Reminder').waitFor();
 await timeline.getByText(/Google has more events/).waitFor();
 assert.equal(await timeline.getByText('Seminar 100000000000001001',{exact:true}).count(),1);
 assert.equal(await two.page.getByText('pack the lab notebook').count(),0);

 const held=new Promise(resolve=>{heldResolve=resolve;}),waitForRelease=new Promise(resolve=>{releaseResolve=resolve;});holdB=true;
 await two.page.getByRole('button',{name:'Include Google events'}).click();await held;
 await two.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 await two.page.getByText(/Tomorrow ·/).waitFor();releaseResolve();
 await two.page.waitForTimeout(100);
 assert.equal(await two.page.getByText('Old selection event').count(),0,'the previous day response must not enter the new timeline');
 const secondTimeline=two.page.getByRole('region',{name:'Daily timeline'});
 await two.page.getByRole('button',{name:'Include Google events'}).click();
 await secondTimeline.getByText('No Google Calendar events returned for this day.').waitFor();
 await secondTimeline.getByText('bring the sketchbook').waitFor();
 assert.equal(await secondTimeline.getByText('pack the lab notebook').count(),0);
 assert.deepEqual(f.calls.filter(call=>call.path.endsWith('/events')).map(call=>call.token).filter(Boolean).length>0,true);
 await one.context.close();await two.context.close();
});
