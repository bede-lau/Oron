import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/journal';
test('signed goal reflection history is private, evidence-linked and read-only',async t=>{
 const f=studentFixture();t.after(f.close);t.mock.method(Date,'now',()=>Date.parse('2026-11-27T12:00:00Z'));
 const entry='/goal-history-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'goal-history-fixture',resolveId(id){if(id===entry)return '\0goal-history';},load(id){if(id==='\0goal-history')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());const requests=[],errors=[];
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async r=>{assert.equal((await f.landing(actor)).branch,'StudentShell');await r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async r=>{const req=r.request(),url=new URL(req.url()),body=req.postData()?req.postDataJSON():undefined;requests.push({actor,path:url.pathname,method:req.method()});const res=await f.request(actor,url.pathname,req.method(),body);await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});});
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const button=(p,name)=>p.getByRole('button',{name,exact:true}),history=p=>p.getByRole('region',{name:'Goal reflection history'}),saved=p=>p.getByRole('region',{name:'Saved journal entries'});
 async function add(p,date,goal,note,step){await p.getByLabel('Date',{exact:true}).fill(date);await p.getByLabel('Growth goal (optional)').fill(goal);await p.getByLabel('My next small step (optional)').fill(step);await p.getByLabel('Reflection',{exact:true}).fill(note);await button(p,'Save entry').click();await saved(p).getByText(note,{exact:true}).waitFor();}
 await Promise.all([a,b].map(p=>button(p,'Enable journal').click()));
 await add(a,'2026-11-01','Sketch','Older private reflection','Draw a leaf');await add(a,'2026-11-27','Sketch','Recent private reflection','Draw a tree');await add(a,'2026-11-26','Read','Another goal reflection','Read one page');
 await add(b,'2026-11-25','Sketch','Other student reflection','Draw a boat');
 const count=requests.length;await history(a).getByLabel('Growth goal',{exact:true}).selectOption({label:'Sketch'});
 await history(a).getByText('Older private reflection',{exact:true}).waitFor();await history(a).getByText('Recent private reflection',{exact:true}).waitFor();
 await history(a).getByText('Draw a leaf',{exact:true}).waitFor();await history(a).getByText('Draw a tree',{exact:true}).waitFor();
 const text=await history(a).innerText();assert.ok(text.indexOf('Recent private reflection')<text.indexOf('Older private reflection'));
 assert.equal(await history(a).getByText('Another goal reflection',{exact:true}).count(),0);assert.equal(await history(a).getByText('Other student reflection',{exact:true}).count(),0);
 await history(b).getByLabel('Growth goal',{exact:true}).selectOption({label:'Sketch'});await history(b).getByText('Other student reflection',{exact:true}).waitFor();assert.equal(await history(b).getByText('Older private reflection',{exact:true}).count(),0);
 await history(a).getByRole('button',{name:'Edit reflection for Sketch from 2026-11-01'}).click();assert.equal(await a.getByLabel('Reflection',{exact:true}).inputValue(),'Older private reflection');assert.equal(requests.length,count);
 await a.getByLabel('Reflection',{exact:true}).fill('Older revised reflection');await button(a,'Save entry').click();await saved(a).getByText('Older revised reflection',{exact:true}).waitFor();assert.equal(await history(a).getByText('Older private reflection',{exact:true}).count(),0);await history(a).getByText('Choose a growth goal to see its reflections.').waitFor();
 await button(a,'Pause journal').click();await button(a,'Enable journal').waitFor();assert.equal(await history(a).count(),0);assert.equal(await history(b).getByText('Other student reflection',{exact:true}).count(),1);assert.deepEqual(errors,[]);
});
