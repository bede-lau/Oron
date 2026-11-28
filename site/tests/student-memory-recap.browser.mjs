import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/memory';

test('two signed students explicitly select private notes for an editable, unsaved recap and invalidate stale or cancelled drafts',{timeout:60_000},async t=>{
 const f=studentFixture();t.after(f.close);
 const request=async(actor,method='GET',body)=>{
  const response=await f.request(actor,path,method,body);
  return {status:response.status,data:await response.json()};
 };
 async function save(actor,title,text){
  const review=await request(actor,'POST',{operation:'review',title,text});assert.equal(review.status,200);
  const saved=await request(actor,'POST',{operation:'confirm',nonce:review.data.nonce});assert.equal(saved.status,200);return saved.data.id;
 }
 async function update(actor,id,title,text){
  const current=(await request(actor)).data.memories.find(item=>item.id===id);assert.ok(current);
  const review=await request(actor,'POST',{operation:'review',id,version:current.version,title,text});assert.equal(review.status,200);
  const saved=await request(actor,'POST',{operation:'confirm',nonce:review.data.nonce});assert.equal(saved.status,200);
 }
 const a1=await save('student-a','Study preference','I learn best with short worked examples.');
 await save('student-a','Current module','I am reviewing orbital mechanics this week.');
 await save('student-b','Private notebook','My separate cobalt notebook is for botany.');
 const entry='/memory-recap-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'memory-recap-fixture',resolveId(id){if(id===entry)return '\0memory-recap';},
  load(id){if(id==='\0memory-recap')return "import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-memory.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Panel));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let holdRecap;
 async function open(actor){
  const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']}),page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async route=>{
   assert.equal((await f.landing(actor)).branch,'StudentShell');
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**'+path+'*',async route=>{
   const req=route.request(),url=new URL(req.url()),body=req.postData()?req.postDataJSON():undefined;
   const response=await f.request(actor,url.pathname,req.method(),body),payload=await response.text();
   calls.push({actor,method:req.method(),body,status:response.status});
   if(actor==='student-a'&&body?.operation==='recap'&&holdRecap){const pending=holdRecap;holdRecap=undefined;pending.ready.resolve();await pending.release.promise;}
   await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');return {context,page};
 }
 const [{page:a},{page:b}]=await Promise.all([open('student-a'),open('student-b')]);
 const section=p=>p.getByRole('region',{name:'Personal recap sources'});
 const notes=p=>section(p).getByRole('checkbox');
 const noteBox=(p,title)=>section(p).locator('li').filter({hasText:title}).getByRole('checkbox');
 const create=p=>section(p).getByRole('button',{name:'Create recap draft'});
 await section(a).getByText('Study preference',{exact:true}).waitFor();await section(b).getByText('Private notebook',{exact:true}).waitFor();
 assert.equal(await notes(a).count(),2);assert.equal(await notes(b).count(),1);
 assert.equal(await a.getByText('My separate cobalt notebook is for botany.',{exact:true}).count(),0);
 assert.equal(await b.getByText('I learn best with short worked examples.',{exact:true}).count(),0);
 assert.equal(await notes(a).nth(0).isChecked(),false);assert.equal(await notes(a).nth(1).isChecked(),false);assert.equal(await create(a).isDisabled(),true);
 const preference=noteBox(a,'Study preference');await preference.focus();await preference.press('Space');assert.equal(await preference.isChecked(),true);
 await create(a).press('Enter');
 const draft=a.getByRole('region',{name:'Personal recap draft'});await draft.waitFor();
 assert.match(await draft.getByLabel('Edit your recap draft').inputValue(),/Study preference|short worked examples/);
 assert.equal(await draft.getByText('Current module',{exact:true}).count(),0);
 assert.deepEqual(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='recap').at(-1).body.sources,[{id:a1,version:(await request('student-a')).data.memories.find(m=>m.id===a1).version}]);
 await draft.getByLabel('Edit your recap draft').fill('My edited, private recap.');
 await draft.getByRole('button',{name:'Copy recap'}).press('Enter');await draft.getByRole('status').filter({hasText:'Copied to clipboard'}).waitFor();
 assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),'My edited, private recap.');
 const before=JSON.stringify((await request('student-a')).data.memories);assert.match(before,/short worked examples/);assert.doesNotMatch(before,/edited, private recap/);
 await draft.getByRole('button',{name:'Discard draft'}).click();assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);

 // A response that arrives after explicit cancellation must never repopulate the draft.
 const delayed={ready:Promise.withResolvers(),release:Promise.withResolvers()};holdRecap=delayed;
 await create(a).click();await delayed.ready.promise;await section(a).getByRole('button',{name:'Cancel draft'}).click();delayed.release.resolve();
 await a.waitForTimeout(150);assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);

 // A source update between selection and generation is rejected by exact version, then the list refreshes.
 await update('student-a',a1,'Study preference','I now prefer diagrams with a tutor.');await create(a).click();
 await section(a).getByRole('alert').filter({hasText:/changed|current version/i}).waitFor({timeout:1500}).catch(()=>{});
 assert.equal(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='recap').at(-1)?.status,409,JSON.stringify({calls:calls.filter(x=>x.actor==='student-a').map(x=>({method:x.method,body:x.body,status:x.status})),text:await a.locator('body').innerText()}));
 await section(a).getByText('I now prefer diagrams with a tutor.',{exact:true}).waitFor();assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);
 assert.match(await section(a).getByRole('alert').innerText(),/changed|current version/i);
 assert.equal(await preference.isChecked(),false);

 // A generated recap is cleared when a later revision is observed on tab refocus.
 await preference.check();await create(a).click();await a.getByRole('region',{name:'Personal recap draft'}).waitFor();
 await update('student-a',a1,'Study preference','I now prefer one worked example followed by a diagram.');
 await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await section(a).getByText('I now prefer one worked example followed by a diagram.',{exact:true}).waitFor();
 assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);
 assert.equal(await preference.isChecked(),false);

 // Revoking the signed fixture account makes the panel forget its loaded private notes.
 f.allow([]);await a.waitForTimeout(550);await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await a.getByRole('alert').filter({hasText:/unavailable/i}).waitFor();
 assert.equal(await section(a).count(),0);assert.equal(await a.getByText('I now prefer one worked example followed by a diagram.',{exact:true}).count(),0);
 assert.ok(await b.getByText('My separate cobalt notebook is for botany.',{exact:true}).count()>=1);
 assert.deepEqual(errors,[]);
});
