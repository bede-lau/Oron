import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/journal';
const delay=()=>({ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()});

test('two private journals keep authored next steps with the goal and link the latest dated step only inside an enabled weekly overview',async t=>{
 const f=studentFixture();t.after(f.close);
 const today='2026-11-27',yesterday='2026-11-26';
 t.mock.method(Date,'now',()=>Date.parse(today+'T12:00:00Z'));
 const entry='/next-step-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'next-step-fixture',resolveId(id){if(id===entry)return '\0next-step';},
  load(id){if(id==='\0next-step')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],creates=[];let lose=false,holdRead;
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async r=>{
   assert.equal((await f.landing(actor)).branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async r=>{
   const req=r.request(),url=new URL(req.url()),body=req.postData()?req.postDataJSON():undefined;
   const res=await f.request(actor,url.pathname,req.method(),body),payload=await res.text();
   if(url.pathname===path&&req.method()==='POST'&&actor==='student-a'){
    creates.push(body.requestId);
    if(lose&&res.ok){lose=false;await r.fulfill({status:504,json:{error:'Fixture lost the save acknowledgement.'}});return;}
   }
   const wait=actor==='student-a'&&url.pathname===path&&req.method()==='GET'&&holdRead;
   if(wait){holdRead=undefined;wait.ready.resolve();await wait.release.promise;}
   await r.fulfill({status:res.status,contentType:'application/json',body:payload}).catch(()=>{});if(wait)wait.done.resolve();
  });
  await page.goto('https://student.example.test/');
  return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const byName=(p,name)=>p.getByRole('button',{name,exact:true});
 const saved=p=>p.getByRole('region',{name:'Saved journal entries'});
 const overview=p=>p.getByRole('region',{name:'Seven-day overview'});
 const goal=p=>p.getByLabel('Growth goal (optional)');
 const step=p=>p.getByLabel('My next small step (optional)');
 const note=p=>p.getByLabel('Reflection',{exact:true});
 const entryRow=(p,label)=>saved(p).getByRole('listitem').filter({has:p.getByText(label,{exact:true})});
 const save=p=>byName(p,'Save entry').click();
 const get=async actor=>(await (await f.request(actor,path)).json()).entries;
 const idea='Keep sketching',original='Draw a leaf',revised='Draw a tree',older='Sharpen a pencil';
 await Promise.all([a,b].map(p=>byName(p,'Enable journal').click()));
 assert.equal(await step(a).count(),0);
 await goal(a).fill(idea);await step(a).fill(original);await note(a).fill('I tried a quick sketch.');
 lose=true;await save(a);await a.getByRole('alert').filter({hasText:/lost the save acknowledgement/}).waitFor();
 assert.equal((await get('student-a')).length,1);assert.equal(await step(a).inputValue(),original);
 await save(a);await saved(a).getByText(original,{exact:true}).waitFor();
 assert.equal(creates.length,2);assert.equal(creates[0],creates[1]);assert.equal((await get('student-a')).length,1);
 assert.equal(await overview(a).count(),0);
 await goal(b).fill(idea);await step(b).fill('My separate blue notebook');await note(b).fill('Different journal.');await save(b);
 await saved(b).getByText('My separate blue notebook',{exact:true}).waitFor();
 await a.getByLabel('Date',{exact:true}).fill(yesterday);await goal(a).fill(idea);await step(a).fill(older);
 await note(a).fill('An earlier idea.');await save(a);await saved(a).getByText(older,{exact:true}).waitFor();
 await byName(a,'Enable weekly overview').click();
 const detail=overview(a).getByRole('group').filter({has:a.getByText(new RegExp(idea+' · 2 entries'))});
 await detail.locator('summary').click();
 await detail.getByText(original,{exact:true}).waitFor();assert.equal(await detail.getByText(older,{exact:true}).count(),0);
 const toEntry=detail.getByRole('button',{name:'View entry for the next step in '+idea+' from '+today});
 await toEntry.click();assert.match(await a.evaluate(()=>document.activeElement.textContent),/I tried a quick sketch/);
 assert.equal(await overview(b).count(),0);assert.equal(await b.getByText(original,{exact:true}).count(),0);

 const stale=await open('student-a');
 async function edit(p){await entryRow(p,'I tried a quick sketch.').getByRole('button',{name:/Edit/}).click();}
 await edit(stale);
 // A user can move to the goal field before the browser paints the Edit action.
 const activeAfterPaint=await entryRow(a,'I tried a quick sketch.').getByRole('button',{name:/Edit/}).evaluate(button=>{
  button.click();
  document.querySelector('#oron-journal-growth').focus();
  return new Promise(resolve=>requestAnimationFrame(()=>resolve(document.activeElement.id)));
 });
 assert.equal(activeAfterPaint,'oron-journal-growth');
 assert.equal(await step(a).inputValue(),original);
 await goal(a).fill('A different goal');
 await a.waitForFunction(()=>document.querySelector('#oron-journal-next-step')?.value==='');
 await save(a);await entryRow(a,'I tried a quick sketch.').getByText(/Growth goal · A different goal/).waitFor();
 const reassigned=(await get('student-a')).find(item=>item.date===today);
 assert.equal(reassigned.growthGoal,'A different goal');assert.equal(reassigned.nextStep,undefined);assert.equal(reassigned.note,'I tried a quick sketch.');
 await edit(a);await goal(a).fill(idea);await step(a).fill(revised);await save(a);await saved(a).getByText(revised,{exact:true}).waitFor();
 await step(stale).fill('Obsolete step');await save(stale);await stale.getByRole('alert').waitFor();
 assert.equal((await get('student-a')).find(e=>e.date===today).nextStep,revised);
 const oldView=delay();holdRead=oldView;
 await byName(stale,'Refresh journal').click();await oldView.ready.promise;
 await byName(stale,'Turn off weekly overview').click();
 await byName(stale,'Enable weekly overview').waitFor();assert.equal(await overview(stale).count(),0);
 oldView.release.resolve();await oldView.done.promise;
 await stale.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await overview(stale).count(),0);

 const download=a.waitForEvent('download');await byName(a,'Export entries as JSON').click();
 const stream=await (await download).createReadStream(),chunks=[];for await(const part of stream)chunks.push(part);
 const exported=JSON.parse(Buffer.concat(chunks).toString());assert.deepEqual(exported.map(e=>e.nextStep).sort(),[revised,older].sort());
 await edit(a);await step(a).fill('');await save(a);await byName(a,'Enable weekly overview').waitFor();
 await byName(a,'Enable weekly overview').click();
 const weekly=overview(a).getByRole('group').filter({has:a.getByText(new RegExp(idea+' · 2 entries'))});
 await weekly.locator('summary').click();await weekly.getByText(older,{exact:true}).waitFor();
 assert.equal(await weekly.getByText(revised,{exact:true}).count(),0);
 await byName(a,'Pause journal').click();await byName(a,'Enable journal').waitFor();assert.equal(await overview(a).count(),0);assert.equal(await step(a).count(),0);
 await saved(a).getByText(older,{exact:true}).waitFor();assert.equal((await get('student-b'))[0].nextStep,'My separate blue notebook');
 assert.deepEqual(errors,[]);
});
