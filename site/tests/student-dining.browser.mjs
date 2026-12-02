import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/dining';
test('signed students explicitly search, check and review a restaurant handoff without a booking write',{timeout:60_000},async t=>{
 const f=studentFixture(),providerCalls=[],apiCalls=[],errors=[];t.after(f.close);Object.assign(env,{STUDENT_DINING_PARTICIPANTS:'["student-a","student-b"]',STUDENT_STUDY_GOAL_PARTICIPANTS:'["student-a"]'});
 const now=Date.parse('2026-12-02T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const venue={slug:'green-table',name:'Green Table',city:'London',address:'18 Example Street, London',timezone:'Europe/London',url:'https://cheekytable.com/green-table',bookingUrl:'https://cheekytable.com/green-table/book',maxPartySize:8,maxAdvanceDays:30,bookingLeadMinutes:30,bookingNotice:null};
 const originalFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=originalFetch;});
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));providerCalls.push({url,method:init.method});assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');assert.equal(init.credentials,'omit');
  if(url.href==='https://cheekytable.com/api/agents/restaurants?city=London&limit=12')return Response.json({data:{restaurants:[venue],nextCursor:null}});
  if(url.href==='https://cheekytable.com/api/agents/restaurants/green-table')return Response.json({data:venue});
  if(url.href==='https://cheekytable.com/api/agents/restaurants/green-table/availability?date=2026-12-10&partySize=2')return Response.json({data:{restaurant:'Green Table',timezone:'Europe/London',partySize:2,date:'2026-12-10',bookingUrl:venue.bookingUrl,bookingMode:'human_confirmation_required',isOpen:true,slots:[{time:'18:30',startTime:'2026-12-10T18:30:00Z',service:'Dinner'}],checkedAt:'2026-12-02T11:59:30Z',notice:'Synthetic availability'}});
  throw new Error('Unexpected provider read '+url.href);
 };
 const entry='/student-dining-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'student-dining-browser',resolveId(id){if(id===entry)return '\0student-dining-browser';},load(id){if(id==='\0student-dining-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Dining from '/app/student-dining.tsx';createRoot(document.querySelector('main')).render(React.createElement(Dining,{canFollowUp:true}));";}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();page.setDefaultTimeout(8_000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async route=>{const body=route.request().postDataJSON(),response=await f.request(actor,endpoint,'POST',body),text=await response.text();apiCalls.push({actor,body,status:response.status});await route.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});});
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);const panel=page=>page.getByRole('region',{name:'Find a restaurant'});
 assert.equal(providerCalls.length,0);assert.equal(apiCalls.length,0,'mounting does not read any public provider');
 await panel(a).getByLabel('City').fill('London');await panel(a).getByLabel('Restaurant or cuisine').fill('Green');await panel(a).getByRole('button',{name:'Search restaurants'}).click();
 const results=panel(a).getByRole('region',{name:'Restaurant search results'});await results.getByRole('button',{name:'Choose Green Table'}).waitFor();assert.equal(providerCalls.length,1);
 await results.getByRole('button',{name:'Choose Green Table'}).click();assert.equal(providerCalls.length,1,'selection does not check availability');
 const check=panel(a).getByRole('region',{name:'Check restaurant availability'});await check.getByLabel('Date').fill('2026-12-10');await check.getByLabel('Preferred time (optional)').fill('18:30');await check.getByRole('button',{name:'Check availability'}).click();
 const availability=panel(a).getByRole('region',{name:'Restaurant availability'});await availability.getByText('Observed available times are shown below.').waitFor();assert.equal(providerCalls.length,3);
 await availability.getByLabel('Observed time').selectOption('2026-12-10T18:30:00Z');await availability.getByRole('button',{name:'Review official booking handoff'}).click();
 const handoff=panel(a).getByRole('region',{name:'Restaurant booking handoff'});await handoff.getByText('Green Table',{exact:true}).waitFor();assert.match(await handoff.innerText(),/Observed before this review/);assert.equal(await handoff.getByRole('link',{name:'Open official booking page'}).getAttribute('href'),venue.bookingUrl);
 assert.equal(providerCalls.length,3,'review only seals the existing checked handoff');assert.equal(await panel(b).getByText('Green Table',{exact:true}).count(),0);
 await handoff.getByRole('button',{name:'Plan a private follow-up'}).click();const follow=handoff.getByRole('form',{name:'Private restaurant follow-up'});await follow.getByLabel('Date',{exact:true}).fill('2026-12-11');await follow.getByLabel('Time',{exact:true}).fill('12:00');await follow.getByRole('button',{name:'Review private follow-up'}).click();const followReview=handoff.getByRole('region',{name:'Review private restaurant follow-up'});await followReview.getByText('Check my booking plan for Green Table',{exact:true}).waitFor();await followReview.getByRole('button',{name:'Save private follow-up'}).click();await handoff.getByRole('status').filter({hasText:'Private follow-up saved in Your day.'}).waitFor();
 const review=apiCalls.find(call=>call.body.operation==='review');assert.deepEqual(Object.keys(review.body).sort(),['operation','slot','token']);assert.deepEqual(errors,[]);
});
