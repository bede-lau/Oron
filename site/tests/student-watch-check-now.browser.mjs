import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

import {tickHeaders} from '../../scheduler-service/index.mjs';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/watches';
const aUrl='https://www.gov.uk/student-finance',bUrl='https://www.gov.scot/publications/';

test('two signed students distinguish cached status from a manual source read, retry a lost acknowledgement and keep the agreed schedule',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const {POST}=await import('../app/api/[...path]/route.ts');
 let now=Date.parse('2026-11-27T10:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const secret='student-manual-watch-fixture-key-'.repeat(2);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b']),SCHEDULER_SECRET:secret,SERVICE_TICKS_ENABLED:'true'});
 await f.link('student-a',101);
 const transport=globalThis.fetch,reads=[],attempts=[];
 let revision='Original published guidance',down=false,dropAck=false,dropLookup=false;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url.startsWith('https://api.telegram.org/'))return transport(input,init);
  assert.equal(init.redirect,'manual');
  if(url.endsWith('/robots.txt'))return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  assert.ok([aUrl,bUrl].includes(url));reads.push(url);
  if(down&&url===bUrl)return new Response(null,{status:503});
  return new Response('<main>'+(url===aUrl?revision:'Independent Scottish guidance')+'</main>',{headers:{'content-type':'text/html'}});
 };
 const lists=async actor=>(await (await f.request(actor,endpoint)).json()).watches;
 async function save(actor,url,telegram){
  const proposal=await f.request(actor,endpoint,'POST',{operation:'review',url,hours:6,telegram});
  assert.equal(proposal.status,200);const {token}=await proposal.json();
  const saved=await f.request(actor,endpoint,'POST',{operation:'confirm',token});assert.equal(saved.status,200);
 }
 async function tick(){
  const r=await POST(new Request('http://localhost/api/scheduler/tick',{method:'POST',headers:tickHeaders(secret,now,{automationId:'student-watch-test'}),body:'{}'}));assert.equal(r.status,200);
 }
 await save('student-a',aUrl,true);await save('student-b',bUrl,false);
 await tick();const baseline=(await lists('student-a'))[0],previousB=(await lists('student-b'))[0];
 assert.ok(baseline.verifiedAt&&previousB.verifiedAt);assert.equal(f.sends.length,0);
 const entry='/student-source-check.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-source-check',resolveId(id){if(id===entry)return '\0student-source-check';},
  load(id){if(id==='\0student-source-check')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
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
   const body=await res.text(),url=new URL(req.url()).pathname,op=req.postData()?req.postDataJSON():null;
   if(url===endpoint&&actor==='student-a'){
    if(op?.operation==='checkNow'){
     attempts.push(op);
     if(dropAck&&res.ok){dropAck=false;await route.abort('failed');return;}
    }else if(dropLookup&&!op){dropLookup=false;await route.abort('failed');return;}
   }
   await route.fulfill({status:res.status,contentType:'application/json',body}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Your student workspace'}).waitFor();return page;
 }



 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const card=(page,url)=>page.getByRole('article',{name:url,exact:true});
 const first=card(a,aUrl),second=card(b,bUrl);
 const button=row=>row.getByRole('button',{name:'Check source now',exact:true});
 const refresh=p=>p.getByRole('button',{name:'Refresh watch status'}).click();
 await button(first).waitFor();await button(second).waitFor();assert.equal(await card(a,bUrl).count(),0);assert.equal(await card(b,aUrl).count(),0);
 const initial=reads.length;
 await refresh(a);await first.getByText(/Last verified read/).waitFor();assert.equal(reads.length,initial);
 now+=600000;revision='Revised published guidance';
 // Lose both the first POST response and its immediate, read-only receipt lookup.
 dropAck=true;dropLookup=true;const beforeA=reads.filter(url=>url===aUrl).length;
 await button(first).focus();await a.keyboard.press('Enter');
 const retry=first.getByRole('button',{name:'Retry same source check'});await retry.waitFor();
 const checked=(await lists('student-a'))[0];assert.equal(checked.manualCheck.state,'checked');
 assert.equal(checked.manualCheck.requestId,attempts[0].requestId);assert.equal(checked.nextAt,baseline.nextAt);
 assert.equal(reads.filter(url=>url===aUrl).length,beforeA+1);assert.equal(f.sends.length,0);
 await retry.press('Enter');await first.getByText(/Last manual request/).filter({hasText:checked.manualCheck.outcome}).waitFor();
 assert.deepEqual(attempts[1],attempts[0]);assert.equal(reads.filter(url=>url===aUrl).length,beforeA+1);
 await button(first).press('Enter');await first.getByText(/Another source check is available/).waitFor();assert.equal(reads.filter(url=>url===aUrl).length,beforeA+1);
 assert.equal(await first.getByText(/Next source check due/).locator('time').getAttribute('datetime'),new Date(baseline.nextAt).toISOString());
 assert.equal((await lists('student-b'))[0].manualCheck,undefined);assert.equal(await second.getByText(/Last manual request/).count(),0);
 const forB=await f.request('student-b',endpoint,'POST',attempts[0]);assert.ok([404,409].includes(forB.status));assert.equal(reads.filter(url=>url===aUrl).length,beforeA+1);
 down=true;await button(second).press('Enter');
 await second.getByText(/Last manual request/).waitFor();
 const unavailable=(await lists('student-b'))[0];assert.equal(unavailable.manualCheck.state,'unavailable');assert.equal(unavailable.verifiedAt,previousB.verifiedAt);
 assert.equal(unavailable.nextAt,previousB.nextAt);assert.equal(f.sends.length,0);
 await second.getByRole('button',{name:'Pause watch'}).click();await second.getByText(/paused ·/).waitFor();assert.equal(await button(second).count(),0);
 // A later signed scheduler wake owns the delivery. Repeated wakes never duplicate it.
 now+=60000;await tick();assert.deepEqual(f.sends.map(item=>item.chatId),['101']);await tick();assert.equal(f.sends.length,1);
 await a.reload();await first.getByText(/Last manual request/).filter({hasText:checked.manualCheck.outcome}).waitFor();
 now+=60000;dropAck=true;const prior=reads.filter(url=>url===aUrl).length;
 await button(first).press('Enter');await first.getByText(/Last manual request/).filter({hasText:/No change/i}).waitFor();
 const reconciled=(await lists('student-a'))[0];assert.equal(reconciled.manualCheck.requestId,attempts.at(-1).requestId);
 assert.equal(await first.getByText(/Last manual request/).locator('time').first().getAttribute('datetime'),new Date(reconciled.manualCheck.requestedAt).toISOString());
 assert.equal(await first.getByRole('button',{name:'Retry same source check'}).count(),0);assert.equal(reads.filter(url=>url===aUrl).length,prior+1);assert.equal(f.sends.length,1);assert.deepEqual(errors,[]);
});
