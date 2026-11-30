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
const endpoint='/api/student-workspace/bus-arrivals';

test('two signed student sessions explicitly select a London bus stop and direction, see fresh arrivals, and clear stale results',{timeout:60_000},async t=>{
 const f=studentFixture(),providerCalls=[],apiCalls=[],pageErrors=[];t.after(f.close);
 Object.assign(env,{STUDENT_BUS_ARRIVALS_PARTICIPANTS:'["student-a","student-b"]'});
 let now=Date.parse('2026-11-30T12:00:00Z');t.mock.method(Date,'now',()=>now);
 let arrivalsMode='normal',holdNextA=false,heldA=null,failNextStopLookup=false;
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://api.tfl.gov.uk');assert.equal(init?.method,'GET');assert.equal(init?.credentials,'omit');providerCalls.push(url.pathname);
  if(url.pathname.startsWith('/StopPoint/Search/')){
   const query=decodeURIComponent(url.pathname.split('/').at(-1));
   return Response.json({matches:query.toLowerCase().includes('waterloo')?[
    {id:'490WATERLOO',name:'Waterloo Station',modes:['bus']},
   ]:[{id:'490KINGSX',name:"King's Cross Station",modes:['bus']},{id:'not-bus',name:'A rail-only place',modes:['rail']}]});
  }
  if(url.pathname==='/StopPoint/490WATERLOO'){
   if(failNextStopLookup){failNextStopLookup=false;return Response.json({error:'unavailable'},{status:503});}
   return Response.json({id:'490WATERLOO',children:[]});
  }
  if(url.pathname==='/StopPoint/490KINGSX')return Response.json({id:'490KINGSX',children:[
   {id:'490000254W',commonName:"King's Cross Station",stopType:'NaptanPublicBusCoachTram',modes:['bus'],stopLetter:'K',additionalProperties:[{key:'Towards',value:'Moorgate'}]},
   {id:'490000254D',commonName:"King's Cross Station",stopType:'NaptanPublicBusCoachTram',modes:['bus'],stopLetter:'D',additionalProperties:[{key:'Towards',value:'Victoria'}]},
  ]});
  if(url.pathname==='/StopPoint/490000254W'||url.pathname==='/StopPoint/490000254D')return Response.json({id:url.pathname.split('/').at(-1),commonName:"King's Cross Station",stopType:'NaptanPublicBusCoachTram',modes:['bus'],stopLetter:url.pathname.endsWith('254W')?'K':'D',additionalProperties:[{key:'Towards',value:url.pathname.endsWith('254W')?'Moorgate':'Victoria'}]});
  if(url.pathname.endsWith('/Arrivals')){
   const stopId=url.pathname.split('/')[2];
   if(arrivalsMode==='unavailable'){arrivalsMode='normal';return Response.json({error:'unavailable'},{status:503});}
   if(arrivalsMode==='empty'){arrivalsMode='normal';return Response.json([]);}
   return Response.json(Array.from({length:8},(_,index)=>({
    naptanId:stopId,modeName:'bus',lineName:String(17+index),destinationName:stopId==='490000254D'?'Victoria':'London Bridge',
    expectedArrival:new Date(now+(8+index)*60_000).toISOString(),timestamp:new Date(now).toISOString(),
   })).concat([
    {naptanId:'490000254X',modeName:'bus',lineName:'99',destinationName:'Wrong stop',expectedArrival:new Date(now+1_000).toISOString(),timestamp:new Date(now).toISOString()},
    {naptanId:stopId,modeName:'tube',lineName:'Wrong mode',destinationName:'Tube',expectedArrival:new Date(now+1_000).toISOString(),timestamp:new Date(now).toISOString()},
   ]));
  }
  throw new Error('Unexpected TfL request '+url.pathname);
 };
 t.after(()=>{globalThis.fetch=originalFetch;});

 const entry='/student-bus-arrivals-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-bus-arrivals-browser',resolveId(id){if(id===entry)return '\0student-bus-arrivals-browser';},
  load(id){if(id==='\0student-bus-arrivals-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Bus from '/app/student-bus-arrivals.tsx';createRoot(document.querySelector('main')).render(React.createElement(Bus));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const landing=await f.landing(actor);assert.equal(landing.props.busArrivals,true);
  const context=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>pageErrors.push(e.message));
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  await page.route('https://fixture.example.test/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async r=>{
   const body=r.request().postDataJSON(),response=await f.request(actor,endpoint,'POST',body),text=await response.text();
   apiCalls.push({actor,body,status:response.status});
   if(holdNextA&&actor==='student-a'&&response.ok){holdNextA=false;const held=heldA;heldA=null;held.ready();await held.release;}
   await r.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const advanceMinute=async()=>{now+=61_000;await Promise.all([a,b].map(page=>page.evaluate(value=>{Date.now=()=>value;},now)));};
 const panel=p=>p.getByRole('region',{name:'London bus departures'}),search=p=>p.getByRole('button',{name:'Find nearby bus stops'}),result=p=>p.getByRole('region',{name:'Upcoming bus arrivals'});
 assert.equal(await panel(a).count(),1);assert.equal(providerCalls.length,0);assert.equal(apiCalls.length,0,'mounting performs no API or TfL request');

 await a.getByLabel('London location or landmark').fill("King's Cross");await search(a).click();
 const locations=a.getByRole('region',{name:'London locations'});await locations.getByRole('button',{name:"King's Cross Station"}).waitFor();
 assert.equal(await locations.getByRole('button').count(),1,'non-bus search matches are excluded by the server');
 await locations.getByRole('button',{name:"King's Cross Station"}).click();
 const boarding=a.getByRole('region',{name:'Choose a boarding stop'});
 try{await boarding.getByRole('button',{name:"King's Cross Station · Stop K · towards Moorgate"}).waitFor();}
 catch{throw new Error(`No boarding stops rendered. API=${JSON.stringify(apiCalls)} TfL=${JSON.stringify(providerCalls)} HTML=${await a.locator('body').innerText()}`);}
 await boarding.getByRole('button',{name:"King's Cross Station · Stop D · towards Victoria"}).click();
 await result(a).getByText('17 to Victoria · 12:08 London time').waitFor();
 await result(a).getByRole('button',{name:'Choose another boarding stop'}).click();
 assert.equal(await result(a).count(),0,'changing boarding stop clears the old departures without another location read');
 await boarding.getByRole('button',{name:"King's Cross Station · Stop K · towards Moorgate"}).click();
 await result(a).getByText('17 to London Bridge · 12:08 London time').waitFor();
 assert.equal(await result(a).getByRole('listitem').count(),6,'at most six upcoming buses are shown');
 assert.equal(await result(a).getByRole('link',{name:'TfL arrivals data'}).getAttribute('href'),'https://api.tfl.gov.uk/StopPoint/490000254W/Arrivals');
 assert.match(await result(a).innerText(),/Powered by TfL Open Data\./);
 assert.equal(providerCalls.length,4,'one explicit search, stop lookup and two chosen boarding directions');
 assert.deepEqual(apiCalls.map(call=>call.body.operation),['search','stopOptions','arrivals','arrivals']);
 assert.equal(await result(b).count(),0,'the other signed student has no result');

 await advanceMinute();arrivalsMode='empty';await result(a).getByRole('button',{name:'Check this stop again'}).click();
 await result(a).getByText(/No upcoming bus predictions are available/).waitFor();
 assert.equal(await result(a).getByRole('listitem').count(),0);
 arrivalsMode='unavailable';await result(a).getByRole('button',{name:'Check this stop again'}).click();
 await panel(a).getByRole('alert').getByText(/TfL bus predictions are unavailable|TfL could not check/).waitFor();
 await panel(a).getByRole('alert').getByRole('button',{name:'Retry this stop'}).click();
 await result(a).getByText('17 to London Bridge · 12:09 London time').waitFor();

 // A late signed result from an old search must not survive a new query.
 await advanceMinute();
 let ready,release;const arrived=new Promise(resolve=>{ready=resolve;}),gate=new Promise(resolve=>{release=resolve;});holdNextA=true;heldA={ready,release:gate};
 await a.getByLabel('London location or landmark').fill('King');await search(a).click();await arrived;
 await a.getByLabel('London location or landmark').fill('Waterloo');release();await search(a).click();
 await a.getByRole('region',{name:'London locations'}).getByRole('button',{name:'Waterloo Station'}).waitFor();
 assert.equal(await result(a).count(),0,'a response from the previous query cannot restore old bus arrivals');
 failNextStopLookup=true;await a.getByRole('region',{name:'London locations'}).getByRole('button',{name:'Waterloo Station'}).click();
 await panel(a).getByRole('alert').waitFor();
 await a.getByRole('region',{name:'Choose a boarding stop'}).getByRole('button',{name:'Retry nearby stops'}).click();
 await a.getByText(/TfL did not list individual bus stops here/).waitFor();
 assert.deepEqual(pageErrors,[]);
 assert.deepEqual(apiCalls.map(call=>[call.actor,call.body.operation,call.status]),[
  ['student-a','search',200],['student-a','stopOptions',200],['student-a','arrivals',200],['student-a','arrivals',200],['student-a','arrivals',200],['student-a','arrivals',503],['student-a','arrivals',200],['student-a','search',200],['student-a','search',200],['student-a','stopOptions',503],['student-a','stopOptions',200],
 ]);
 assert.equal(providerCalls.length,11);
});
