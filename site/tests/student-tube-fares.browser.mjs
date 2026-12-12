import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import {farePayload,stations} from './student-tube-fare-fixture.mjs';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/tube-fares';

test('two student browsers choose exact terminals and see fresh, source-labelled TfL fares',async t=>{
 const f=studentFixture();t.after(f.close);
 env.STUDENT_TUBE_TIMETABLE_PARTICIPANTS='["student-a","student-b"]';
 let now=Date.parse('2026-12-10T23:58:00Z');
 t.mock.method(Date,'now',()=>now);
 const reads=[],errors=[];
 let mode='normal';
 t.mock.method(globalThis,'fetch',async (target,options)=>{
  const url=new URL(String(target));
  assert.equal(url.origin,'https://api.tfl.gov.uk');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'manual');
  reads.push(url.pathname);
  if(url.pathname.includes('/Search/')){
   return Response.json({matches:url.pathname.endsWith('/Heathrow')?stations.terminals:[stations.from]});
  }
  assert.equal(url.pathname,'/StopPoint/'+stations.from.id+'/FareTo/'+stations.terminals[2].id);
  if(mode==='failure')return Response.json({error:'unavailable'},{status:503});
  return Response.json(mode==='empty'?[]:farePayload());
 });
 const entry='/student-tube-fare.js';
 const bundle=await build({
  configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{
   name:'student-fare-fixture',
   resolveId(id){if(id===entry)return '\0student-tube-fare';},
   load(id){if(id==='\0student-tube-fare')return "import React from 'react';import {createRoot} from 'react-dom/client';import Fares from '/app/student-tube-fares.tsx';createRoot(document.querySelector('main')).render(React.createElement(Fares));";}
  }],
  build:{write:false,minify:false,rollupOptions:{input:entry}},
 });
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(item=>item.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  assert.equal((await f.landing(actor)).props.tube,true);
  const ctx=await browser.newContext({timezoneId:'Asia/Tokyo'});
  const page=await ctx.newPage();
  await page.addInitScript(value=>{Date.now=()=>value;},now);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async r=>{
   const response=await f.request(actor,endpoint,'POST',r.request().postDataJSON());
   await r.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto('https://fixture.example/');
  return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const check=a.getByRole('button',{name:'Check TfL fares'});
 const result=a.getByRole('region',{name:'Tube fare result'});
 assert.deepEqual(reads,[],'opening the Tube fare panel makes no requests');
 assert.equal(await a.getByLabel('Travel date in London').inputValue(),'2026-12-10');
 await a.getByRole('group',{name:'From station'}).getByRole('textbox').fill('Walthamstow Central');
 await a.getByRole('button',{name:'Find origin'}).click();
 await a.getByRole('button',{name:stations.from.name,exact:true}).click();
 await a.getByRole('group',{name:'To station'}).getByRole('textbox').fill('Heathrow');
 await a.getByRole('button',{name:'Find destination'}).click();
 const terminals=a.getByRole('region',{name:'Destination station matches'});
 await terminals.getByRole('button',{name:stations.terminals[0].name,exact:true}).waitFor();
 assert.equal(await terminals.getByRole('button').count(),3);
 assert.equal(await check.isEnabled(),false);
 assert.equal(reads.length,2,'an ambiguous airport search cannot trigger a quote');
 await terminals.getByRole('button',{name:stations.terminals[2].name,exact:true}).click();
 await check.click();
 await result.getByText('£5.43',{exact:true}).waitFor();
 await result.getByText('£3.21',{exact:true}).waitFor();
 await result.getByText('£2.34',{exact:true}).waitFor();
 await result.getByText(/Contactless payment only/).waitFor();
 assert.match(await result.innerText(),/Powered by TfL Open Data/);
 assert.equal(await result.getByText(/£0\.99|£7\.77|£1\.11|£6\.66/).count(),0);
 assert.equal(await b.getByRole('region',{name:'Tube fare result'}).count(),0);
 assert.equal(await result.getByRole('link',{name:'TfL fare source'}).getAttribute('href'),'https://api.tfl.gov.uk'+reads[2]);

 mode='empty';
 await check.click();
 await result.getByText(/No fare routes were returned/).waitFor();
 assert.equal(await result.getByText('£5.43',{exact:true}).count(),0);
 mode='failure';
 const beforeRateLimit=reads.length;
 await check.click();
 await a.getByRole('alert').filter({hasText:/Too many TfL checks/i}).waitFor({timeout:7000});
 assert.equal(reads.length,beforeRateLimit);
 now+=61_000;
 await a.evaluate(value=>{Date.now=()=>value;},now);
 await check.click();
 await a.getByRole('alert').filter({hasText:/temporarily unavailable/i}).waitFor({timeout:7000});
 assert.equal(await result.count(),0);
 const previousReads=reads.length;
 now+=61_000;
 await a.evaluate(value=>{Date.now=()=>value;},now);
 await check.click();
 await a.getByRole('alert').filter({hasText:/date has changed in London/i}).waitFor({timeout:7000});
 assert.equal(await a.getByLabel('Travel date in London').inputValue(),'2026-12-11');
 assert.equal(reads.length,previousReads,'London midnight is handled before a provider request');
 now+=5*60_000+1;
 await a.evaluate(value=>{Date.now=()=>value;},now);
 await check.click();
 await a.getByRole('alert').filter({hasText:/selection expired|search again|no longer current/i}).waitFor({timeout:7000});
 assert.equal(reads.length,previousReads,'expired station selections do not start a fare request');
 assert.deepEqual(errors,[]);
});
