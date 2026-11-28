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
const endpoint='/api/student-workspace/tube-status';
const lines=[['bakerloo','Bakerloo'],['central','Central'],['circle','Circle'],['district','District'],['hammersmith-city','Hammersmith & City'],['jubilee','Jubilee'],['metropolitan','Metropolitan'],['northern','Northern'],['piccadilly','Piccadilly'],['victoria','Victoria'],['waterloo-city','Waterloo & City']];

test('two gated student sessions explicitly check one TfL line, suppress stale results, and show expiry and provider errors',{timeout:60_000},async t=>{
 const f=studentFixture(),providerCalls=[],calls=[],errors=[];t.after(f.close);
 Object.assign(env,{STUDENT_TUBE_STATUS_PARTICIPANTS:'["student-a","student-b"]',STUDENT_TUBE_TIMETABLE_PARTICIPANTS:'["student-a","student-b"]'});
 const originalFetch=globalThis.fetch;let failNext=false;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://api.tfl.gov.uk');assert.equal(init?.method??'GET','GET');assert.equal(init?.credentials,'omit');
  const line=url.pathname.split('/')[2];providerCalls.push(line);
  const headers={date:new Date().toUTCString(),'age':'0','content-type':'application/json'};
  if(failNext){failNext=false;return new Response('provider unavailable',{status:503,headers});}
  const severity=line==='district'?6:10,description=severity===6?'Severe Delays':'Good Service';
  return Response.json([{id:line,name:lines.find(x=>x[0]===line)?.[1],modeName:'tube',lineStatuses:[{lineId:line,statusSeverity:severity,statusSeverityDescription:description,validityPeriods:[]}]}],{headers});
 };
 t.after(()=>{globalThis.fetch=originalFetch;});
 const entry='/tube-line-status-browser.js';let holdNextA=false,heldA=null,expireNextA=false,loseNextB=false;
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'tube-line-status-browser',resolveId(id){if(id===entry)return '\0tube-line-status-browser';},
  load(id){if(id==='\0tube-line-status-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Status from '/app/student-tube-line-status.tsx';import Timetable from '/app/student-tube-timetable.tsx';createRoot(document.querySelector('main')).render(React.createElement(React.Fragment,null,React.createElement(Status),React.createElement(Timetable)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const landing=await f.landing(actor);assert.equal(landing.props.tubeStatus,true);assert.equal(landing.props.tube,true);
  const context=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://fixture.example.test/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async r=>{
   const body=r.request().postDataJSON(),identity=loseNextB&&actor==='student-b'?null:actor;if(identity===null)loseNextB=false;
   const response=await f.request(identity,endpoint,'POST',body);let text=await response.text();calls.push({actor,identity,body,status:response.status});
   if(expireNextA&&actor==='student-a'&&response.ok){expireNextA=false;const result=JSON.parse(text);result.observedAt=Date.now()-6*60_000;text=JSON.stringify(result);}
   if(holdNextA&&actor==='student-a'&&response.ok){holdNextA=false;const held=heldA;heldA=null;held.ready();await held.release;}
   await r.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=p=>p.getByRole('region',{name:'Tube line status'}),selection=p=>p.getByLabel('TfL line'),check=p=>p.getByRole('button',{name:'Check selected line status'}),result=p=>p.getByRole('region',{name:'Tube line status result'});
 assert.equal(await panel(a).count(),1);assert.equal(await a.getByRole('button',{name:'Check TfL timetable'}).count(),1);
 assert.deepEqual(await selection(a).locator('option').evaluateAll(xs=>xs.slice(1).map(x=>[x.value,x.textContent])),lines);
 assert.equal(providerCalls.length,0);assert.equal(calls.length,0,'mounting the panel does not call TfL');
 await selection(a).selectOption('victoria');await selection(b).selectOption('district');
 assert.equal(providerCalls.length,0);assert.equal(calls.length,0,'selecting a line does not call TfL');
 await check(a).click();await result(a).getByText('Victoria line · Good Service',{exact:true}).waitFor();
 assert.match(await result(a).innerText(),/Observed .* London time/);
 assert.equal(await result(a).getByRole('link',{name:'TfL service status'}).getAttribute('href'),'https://tfl.gov.uk/tube-dlr-overground/status/');
 assert.equal(await result(a).getByText('Powered by TfL Open Data.',{exact:true}).count(),1);
 await check(b).click();await result(b).getByText('District line · Severe Delays',{exact:true}).waitFor();
 assert.notEqual(await result(a).innerText(),await result(b).innerText());

 // Delay A's completed server response, then change the selected line before it reaches the browser.
 let ready,release;const arrived=new Promise(resolve=>{ready=resolve;}),gate=new Promise(resolve=>{release=resolve;});holdNextA=true;heldA={ready,release:gate};
 await selection(a).selectOption('central');assert.equal(await result(a).count(),0);await check(a).click();await arrived;
 await selection(a).selectOption('northern');release();await a.waitForLoadState('networkidle');
 assert.equal(await result(a).count(),0,'late result for the previous line stays cleared');assert.equal(await check(a).isEnabled(),true);

 // A server result delivered after its five-minute freshness window is marked expired immediately.
 expireNextA=true;await selection(a).selectOption('central');await check(a).click();
 await result(a).getByText(/Expired observation · check again for current status/).waitFor();
 assert.equal(await result(a).getByText('Central line · Good Service',{exact:true}).count(),1);
 assert.equal(await result(a).getByText(/Observed .* London time/).count(),0);

 failNext=true;await selection(b).selectOption('circle');await check(b).click();
 await panel(b).getByRole('alert').getByText(/TfL status is unavailable/).waitFor();assert.equal(await result(b).count(),0);
 loseNextB=true;await selection(b).selectOption('victoria');await check(b).click();
 await panel(b).getByRole('alert').getByText(/unavailable for this workspace/).waitFor();
 assert.equal(await selection(b).inputValue(),'');assert.equal(await result(b).count(),0,'access loss clears the selected status and result');
 assert.equal(await b.getByRole('button',{name:'Check TfL timetable'}).count(),1,'existing timetable controls remain available');
 assert.deepEqual(calls.map(c=>[c.actor,c.identity,c.body.line,c.status]),[
  ['student-a','student-a','victoria',200],['student-b','student-b','district',200],['student-a','student-a','central',200],
  ['student-a','student-a','central',200],['student-b','student-b','circle',503],['student-b',null,'victoria',401]
 ]);
 assert.deepEqual(providerCalls,['victoria','district','central','central','circle']);
 assert.deepEqual(errors,[]);
});
