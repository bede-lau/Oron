import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {tubeFixture,from,to,tubePath,ordinaryCalendar,providerTimetable} from './student-tube-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two student browsers explicitly check London services, revise the time, ignore outdated replies and use the planner during outages',async t=>{
  const f=tubeFixture();t.after(f.close);f.enroll('student-a','student-b');
  const now=Date.parse('2026-11-26T12:00:00Z');t.mock.method(Date,'now',()=>now);
  const entry='/tube.js';
  const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
    name:'tube-fixture',resolveId(id){if(id===entry)return '\0tube';},load(id){if(id==='\0tube')return "import React from 'react';import {createRoot} from 'react-dom/client';import Tube from '/app/student-tube-timetable.tsx';createRoot(document.querySelector('main')).render(React.createElement(Tube));";}
  }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
  const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
  const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
  async function open(actor){
    const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'});
    await ctx.addInitScript(value=>{Date.now=()=>value;},now);
    const page=await ctx.newPage();page.setDefaultTimeout(6000);
    await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
    await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
    await page.route('**'+tubePath,async r=>{
      const res=await f.post(actor,r.request().postDataJSON());
      await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()}).catch(()=>{});
    });
    await page.goto('https://fixture.example/');return page;
  }
  const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
  const submit=p=>p.getByRole('button',{name:'Check TfL timetable'});
  async function select(p,start,end,line){
    await p.getByLabel('From station').selectOption(start);await p.getByLabel('To station').selectOption(end);
    await p.getByLabel('Tube line').selectOption(line);await p.getByLabel('Travel date in London').fill('2026-11-27');await p.getByLabel('London time (05:00 to 23:00)').fill('09:00');
  }
  await select(a,from,to,'bakerloo');assert.equal(f.calls.length,0);await submit(a).click();
  const result=a.getByRole('region',{name:'Tube timetable result'});
  await result.getByText('Depart 09:02 · Arrive 09:12').waitFor();
  assert.match(await result.innerText(),/Monday - Friday/);assert.match(await result.innerText(),/Powered by TfL Open Data/);assert.equal(await result.getByRole('link',{name:'TfL timetable data'}).getAttribute('href'),f.calls[1]);
  assert.equal(await b.getByRole('region',{name:'Tube timetable result'}).count(),0);
  await select(b,to,from,'jubilee');await b.getByLabel('Time constraint').selectOption('arrive');await submit(b).click();await b.getByText('Depart 08:51 · Arrive 09:00').waitFor();
  let started,finish;
  const atSource=new Promise(r=>{started=r;}),release=new Promise(r=>{finish=r;});
  f.provider(async url=>{if(url.hostname==='www.gov.uk')return Response.json(ordinaryCalendar);started();await release;return Response.json(providerTimetable());});
  await a.getByLabel('Time constraint').selectOption('arrive');assert.equal(await result.count(),0);await submit(a).click();await atSource;
  await a.getByLabel('To station').selectOption('940GZZLUGPK');finish();
  assert.equal(await result.count(),0);assert.equal(await submit(a).isEnabled(),false);
  await a.getByLabel('Tube line').selectOption('jubilee');f.provider(()=>new Response(null,{status:503}));
  await submit(a).click();await result.getByText(/holiday calendar is unavailable/).waitFor();
  assert.equal(await a.getByRole('link',{name:/Journey Planner/}).getAttribute('href'),'https://tfl.gov.uk/plan-a-journey/');
  assert.equal(await result.getByText('Depart 09:02 · Arrive 09:12').count(),0);
});
