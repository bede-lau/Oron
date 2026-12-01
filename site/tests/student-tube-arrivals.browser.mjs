import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/tube-arrivals';

test('two signed students explicitly select a Tube station, see only fresh arrivals, and clear stale results',{timeout:60_000},async t=>{
 const f=studentFixture(),providerCalls=[],apiCalls=[],pageErrors=[];t.after(f.close);
 Object.assign(env,{STUDENT_TUBE_STATUS_PARTICIPANTS:'["student-a","student-b"]'});
 let now=Date.parse('2026-12-01T12:00:00Z');t.mock.method(Date,'now',()=>now);
 let arrivalsMode='normal',holdNextA=false,heldA=null;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://api.tfl.gov.uk');assert.equal(init?.method,'GET');assert.equal(init?.credentials,'omit');providerCalls.push(url.pathname+url.search);
  if(url.pathname.startsWith('/StopPoint/Search/')){
   const query=decodeURIComponent(url.pathname.split('/').at(-1));
   return Response.json({matches:query.toLowerCase().includes('westminster')?[
    {id:'940GZZLUWSM',name:'Westminster Underground Station',modes:['tube']},
   ]:[
    {id:'HUBBAN',name:'Bank',modes:['tube','bus']},
    {id:'940GZZLUBNK',name:'Bank Underground Station',modes:['tube']},
    {id:'940GZZDLBNK',name:'Bank DLR Station',modes:['dlr']},
   ]});
  }
  if(url.pathname.endsWith('/Arrivals')){
   const id=url.pathname.split('/')[2];
   if(arrivalsMode==='unavailable'){arrivalsMode='normal';return Response.json({error:'unavailable'},{status:503});}
   const fresh=Array.from({length:8},(_,index)=>({id:`fresh-${index}`,modeName:'tube',naptanId:id,lineId:index%2?'jubilee':'central',lineName:index%2?'Jubilee':'Central',destinationName:index%2?'Stratford':'Epping',platformName:index%2?'Southbound - Platform 2':'Eastbound - Platform 5',timestamp:new Date(now-60_000).toISOString(),expectedArrival:new Date(now+(4+index)*60_000).toISOString(),timeToLive:new Date(now+(4+index)*60_000).toISOString()}));
   const expired={...fresh[0],id:'expired',timeToLive:new Date(now-1_000).toISOString(),expectedArrival:new Date(now-60_000).toISOString()};
   return Response.json(arrivalsMode==='stale'?[expired]:[...fresh,{...fresh[0],id:'wrong-stop',naptanId:'940GZZLUEMB'},expired]);
  }
  throw new Error('Unexpected TfL request '+url.pathname);
 };
 t.after(()=>{globalThis.fetch=originalFetch;});

 const entry='/student-tube-arrivals-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-tube-arrivals-browser',resolveId(id){if(id===entry)return '\0student-tube-arrivals-browser';},
  load(id){if(id==='\0student-tube-arrivals-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Tube from '/app/student-tube-arrivals.tsx';createRoot(document.querySelector('main')).render(React.createElement(Tube));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const landing=await f.landing(actor);assert.equal(landing.props.tubeStatus,true);
  const context=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>pageErrors.push(error.message));
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  await page.route('https://fixture.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async route=>{
   const body=route.request().postDataJSON(),response=await f.request(actor,endpoint,'POST',body),text=await response.text();apiCalls.push({actor,body,status:response.status});
   if(holdNextA&&actor==='student-a'&&response.ok){holdNextA=false;const held=heldA;heldA=null;held.ready();await held.release;}
   await route.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=page=>page.getByRole('region',{name:'London Tube arrivals'}),search=page=>page.getByRole('button',{name:'Find Tube stations'}),result=page=>page.getByRole('region',{name:'Upcoming Tube arrivals'});
 const clock=value=>new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'}).format(new Date(value));
 const central=()=>`Central to Epping · Eastbound - Platform 5 · ${clock(now+4*60_000)} London time (reported ${clock(now-60_000)} London time)`;
 const advanceMinute=async()=>{now+=61_000;await Promise.all([a,b].map(page=>page.evaluate(value=>{Date.now=()=>value;},now)));};
 assert.equal(await panel(a).count(),1);assert.deepEqual(providerCalls,[]);assert.deepEqual(apiCalls,[],'mounting does not fetch TfL data');

 await a.getByLabel('London Underground station').fill('Bank');await search(a).click();
 const stations=a.getByRole('region',{name:'London Underground stations'});await stations.getByRole('button',{name:'Bank Underground Station'}).waitFor();
 assert.equal(await stations.getByRole('button').count(),1,'hub and non-Tube matches stay out of the trusted selection');
 await stations.getByRole('button',{name:'Bank Underground Station'}).click();
 try{await result(a).getByText(central()).waitFor();}
 catch{throw new Error(`No Tube arrivals rendered. API=${JSON.stringify(apiCalls)} TfL=${JSON.stringify(providerCalls)} HTML=${await a.locator('body').innerText()}`);}
 assert.equal(await result(a).getByRole('listitem').count(),6,'only six sorted predictions are exposed');
 assert.equal(await result(a).getByRole('link',{name:'TfL arrivals data'}).getAttribute('href'),'https://api.tfl.gov.uk/StopPoint/940GZZLUBNK/Arrivals');
 assert.match(await result(a).innerText(),/Checked .* London time.*Powered by TfL Open Data\./s);
 assert.equal(await result(b).count(),0,'a second student has no arrivals result');
 assert.deepEqual(apiCalls.map(call=>call.body.operation),['search','arrivals']);

 await advanceMinute();arrivalsMode='stale';await result(a).getByRole('button',{name:'Check this station again'}).click();await result(a).getByText(/No upcoming Tube predictions are available/).waitFor();assert.equal(await result(a).getByRole('listitem').count(),0,'expired predictions are an honest empty result');
 await advanceMinute();arrivalsMode='unavailable';await result(a).getByRole('button',{name:'Check this station again'}).click();await panel(a).getByRole('alert').waitFor();await panel(a).getByRole('alert').getByRole('button',{name:'Retry this station'}).click();await result(a).getByText(central()).waitFor();

 let ready,release;const arrived=new Promise(resolve=>{ready=resolve;}),gate=new Promise(resolve=>{release=resolve;});holdNextA=true;heldA={ready,release:gate};
 await a.getByLabel('London Underground station').fill('Bank');await search(a).click();await arrived;
 await a.getByLabel('London Underground station').fill('Westminster');release();await search(a).click();
 await a.getByRole('region',{name:'London Underground stations'}).getByRole('button',{name:'Westminster Underground Station'}).waitFor();
 assert.equal(await result(a).count(),0,'typing a new search clears an old or delayed station result');
 await advanceMinute();
 const ownedSearch=await f.request('student-a',endpoint,'POST',{operation:'search',query:'Bank'}),ownedStations=await ownedSearch.json();
 const direct=await f.request('student-b',endpoint,'POST',{operation:'arrivals',token:ownedStations.stations[0].token});assert.equal(direct.status,409,'a station ticket is scoped to its student');
 assert.deepEqual(pageErrors,[]);
});
