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
const endpoint='/api/student-workspace/cycle-hire';

test('two signed students explicitly search Cycle Hire docks and review current availability without stale or duplicate results',{timeout:60_000},async t=>{
 const f=studentFixture(),providerCalls=[],apiCalls=[],pageErrors=[];t.after(f.close);
 Object.assign(env,{STUDENT_BUS_ARRIVALS_PARTICIPANTS:'["student-a","student-b"]'});
 let now=Date.parse('2026-11-30T12:00:00Z'),detailMode='reported',failNextDetail=false,holdWaterloo=false,heldWaterloo=null;
 const originalFetch=globalThis.fetch;
 const point=(id,name,{installed='true',locked='false',bikes='0',free='0',docks='20'}={})=>{
  const modified=new Date(now-90_000).toISOString();
  return {id,commonName:name,additionalProperties:[['Installed',installed],['Locked',locked],['NbBikes',bikes],['NbEmptyDocks',free],['NbDocks',docks]].map(([key,value])=>({key,value,modified}))};
 };
 t.mock.method(Date,'now',()=>now);
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://api.tfl.gov.uk');assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
  const headers=new Headers(init?.headers);assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);providerCalls.push(url.pathname+url.search);
  if(url.pathname==='/BikePoint/Search'){
   const query=url.searchParams.get('query');
   if(query==='Waterloo')return Response.json([{id:'BikePoints_154',commonName:'Waterloo Station'},{id:'BikePoints_155',commonName:'Waterloo East'}]);
   if(query==="King's Cross")return Response.json([{id:'BikePoints_200',commonName:"King's Cross Station"}]);
   return Response.json([]);
  }
  const id=url.pathname.split('/').at(-1);
  if(id==='BikePoints_154'&&failNextDetail){failNextDetail=false;return Response.json({error:'unavailable'},{status:503});}
  if(id==='BikePoints_154')return Response.json(point(id,'Waterloo Station',detailMode==='closed'?{locked:'true',bikes:'7',free:'4'}:{}));
  if(id==='BikePoints_155')return Response.json(point(id,'Waterloo East',detailMode==='closed'?{installed:'false',bikes:'3',free:'5'}:{}));
  if(id==='BikePoints_200')return Response.json(point(id,"King's Cross Station",{bikes:'4',free:'8'}));
  throw new Error('Unexpected TfL request '+url.pathname);
 };
 t.after(()=>{globalThis.fetch=originalFetch;});

 const entry='/student-cycle-hire-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-cycle-hire-browser',resolveId(id){if(id===entry)return '\0student-cycle-hire-browser';},
  load(id){if(id==='\0student-cycle-hire-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Hire from '/app/student-cycle-hire.tsx';createRoot(document.querySelector('main')).render(React.createElement(Hire));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const landing=await f.landing(actor);assert.equal(landing.props.busArrivals,true);
  const context=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>pageErrors.push(error.message));
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  await page.route('https://fixture.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async route=>{
   const body=route.request().postDataJSON(),response=await f.request(actor,endpoint,'POST',body),text=await response.text();
   apiCalls.push({actor,body,status:response.status,response:response.ok?JSON.parse(text):null});
   if(holdWaterloo&&actor==='student-a'&&body.operation==='search'&&body.query==='Waterloo'){holdWaterloo=false;const held=heldWaterloo;heldWaterloo=null;held.ready();await held.release;}
   await route.fulfill({status:response.status,contentType:'application/json',body:text}).catch(()=>{});
  });
  await page.goto('https://fixture.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=page=>page.getByRole('region',{name:'London cycle hire'}),search=page=>panel(page).getByRole('button',{name:'Find cycle hire docks'}),docks=page=>page.getByRole('region',{name:'Cycle hire docks'}),availability=page=>page.getByRole('region',{name:'Cycle dock availability'});
 assert.equal(await panel(a).count(),1);assert.equal(providerCalls.length,0);assert.equal(apiCalls.length,0,'mounting performs no API or TfL request');

 await a.getByLabel('London location or landmark').fill('Waterloo');
 await search(a).evaluate(button=>{button.click();button.click();});
 await docks(a).getByRole('button',{name:'Waterloo Station'}).waitFor();
 assert.equal(apiCalls.filter(call=>call.actor==='student-a'&&call.body.operation==='search').length,1,'rapid duplicate clicks start only one search');
 assert.equal(providerCalls.filter(path=>path.startsWith('/BikePoint/Search')).length,1);
 const selectedToken=apiCalls.find(call=>call.actor==='student-a'&&call.body.operation==='search').response.docks[0].token;
 const beforePeerAttempt=providerCalls.length;
 const peerAttempt=await f.request('student-b',endpoint,'POST',{operation:'availability',token:selectedToken});assert.equal(peerAttempt.status,409);
 assert.equal(providerCalls.length,beforePeerAttempt,'another student token is denied before reading TfL');

 await docks(a).getByRole('button',{name:'Waterloo Station'}).click();
 await availability(a).getByText('Bikes available',{exact:true}).waitFor();
 assert.equal(await availability(a).getByText('0',{exact:true}).count(),2,'a reported zero is a real reported count');
 const sourceTime=await availability(a).locator('time').first().getAttribute('dateTime'),requestTime=await availability(a).locator('time').nth(1).getAttribute('dateTime');
 assert.equal(Date.parse(requestTime)-Date.parse(sourceTime),90_000,'source update and request time stay distinct');
 assert.equal(await availability(a).getByRole('link',{name:'TfL BikePoint data'}).getAttribute('href'),'https://api.tfl.gov.uk/BikePoint/BikePoints_154');
 assert.equal(apiCalls.filter(call=>call.actor==='student-a'&&call.body.operation==='search').length,1,'choosing a dock does not repeat the search');
 assert.equal(await availability(b).count(),0,'the peer view stays private');

 detailMode='closed';
 await availability(a).getByRole('button',{name:'Choose another dock'}).click();
 await docks(a).getByRole('button',{name:'Waterloo East'}).click();
 await availability(a).getByText('This dock is closed.',{exact:false}).waitFor();
 assert.equal(await availability(a).getByText('7',{exact:true}).count(),0);assert.equal(await availability(a).getByText('4',{exact:true}).count(),0,'closed dock counts are never presented');

 detailMode='reported';failNextDetail=true;
 await availability(a).getByRole('button',{name:'Choose another dock'}).click();
 await docks(a).getByRole('button',{name:'Waterloo Station'}).click();
 await panel(a).getByRole('alert').getByText(/TfL cycle hire is unavailable/).waitFor();
 now+=61_000;
 await panel(a).getByRole('alert').getByRole('button',{name:'Retry this dock'}).click();
 await availability(a).getByText('Bikes available',{exact:true}).waitFor();

 // Hold an older signed search response; editing the query must invalidate it.
 let ready,release;const heldSignal=new Promise(resolve=>{ready=resolve;}),gate=new Promise(resolve=>{release=resolve;});holdWaterloo=true;heldWaterloo={ready,release:gate};
 await a.getByLabel('London location or landmark').fill('Waterloo');await search(a).click();await heldSignal;
 await a.getByLabel('London location or landmark').fill("King's Cross");await search(a).click();
 await docks(a).getByRole('button',{name:"King's Cross Station"}).waitFor();release();
 await a.waitForTimeout(50);
 assert.equal(await docks(a).getByRole('button',{name:'Waterloo Station'}).count(),0,'a late old search cannot replace the new location');
 await docks(a).getByRole('button',{name:"King's Cross Station"}).click();
 await availability(a).getByText('Bikes available',{exact:true}).waitFor();
 assert.equal(await availability(a).getByText('4',{exact:true}).count(),1);
 assert.equal(await panel(b).getByText("King's Cross Station",{exact:true}).count(),0);
 assert.deepEqual(pageErrors,[]);
 assert.deepEqual(apiCalls.map(call=>[call.actor,call.body.operation,call.status]),[
  ['student-a','search',200],['student-a','availability',200],['student-a','availability',200],['student-a','availability',503],['student-a','availability',200],['student-a','search',200],['student-a','search',200],['student-a','availability',200],
 ]);
 assert.equal(providerCalls.filter(path=>path.startsWith('/BikePoint/Search')).length,3);
 await Promise.all([a.close(),b.close()]);
});
