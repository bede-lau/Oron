import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two independent Chromium sessions review, correct and reopen a private named commitment',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const external=[];t.mock.method(globalThis,'fetch',async target=>{external.push(String(target));throw Error('Unexpected provider request');});
 const entry='/commitment.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'commitment-ui',resolveId(id){if(id===entry)return '\0commitment';},load(id){if(id==='\0commitment')return "import React from 'react';import {createRoot} from 'react-dom/client';import Day from '/app/student-day.tsx';createRoot(document.querySelector('main')).render(React.createElement(Day,{telegram:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'Europe/London'}),page=await ctx.newPage();
  await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async r=>{
   const req=r.request(),url=new URL(req.url()),res=await f.request(actor,url.pathname+url.search,req.method(),req.method()==='GET'?undefined:req.postDataJSON());
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto('https://fixture.example/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await a.getByLabel('One-time reminder or commitment').fill('I promised them I would bring the slides by Friday afternoon');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('group',{name:'Commitment details'}).waitFor();assert.equal(await a.getByLabel('Task',{exact:true}).inputValue(),'bring the slides');
 assert.equal(await a.getByLabel('Person',{exact:true}).inputValue(),'unresolved');
 assert.equal(await a.getByRole('button',{name:'Review commitment',exact:true}).isEnabled(),false);
 await a.getByLabel('Person',{exact:true}).selectOption('named');await a.getByLabel('Literal person name').fill('Maya Example');
 await a.getByLabel('Deadline date').fill(new Date(Date.now()+3*86400000).toISOString().slice(0,10));
 await a.getByLabel('Deadline time',{exact:true}).fill('16:00');await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('button',{name:'Save private commitment'}).waitFor();
 await a.getByLabel('Literal person name').fill('Ava Example');assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0);
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();await a.getByRole('status').filter({hasText:'Person: Ava Example'}).waitFor();
 assert.equal(await a.getByRole('region',{name:'Active reminders'}).count(),0);
 await a.getByRole('button',{name:'Save private commitment'}).click();
 const saved=a.getByRole('region',{name:'Active reminders'});await saved.getByText(/bring the slides.*Ava Example/i).waitFor();
 await a.reload();await saved.getByText(/bring the slides.*Ava Example/i).waitFor();
 await b.reload();await b.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await b.getByText(/Ava Example/).count(),0);
 await saved.getByRole('button',{name:'Edit commitment'}).press('Enter');
 const editor=saved.getByRole('group',{name:'Commitment details'});
 await editor.getByLabel('Task').and(a.locator(':focus')).waitFor();
 assert.equal(await editor.getByLabel('Literal person name').inputValue(),'Ava Example');
 const originalDate=await editor.getByLabel('Deadline date').inputValue();
 await editor.getByLabel('Literal person name').fill('Mina Example');
 await saved.getByRole('button',{name:'Review corrections'}).press('Enter');
 await saved.getByRole('heading',{name:'Save corrections'}).and(a.locator(':focus')).waitFor();
 await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await a.getByRole('status').filter({hasText:'Commitment updated.'}).waitFor();
 await saved.getByText(new RegExp('Mina Example.*'+originalDate+' at 16:00')).waitFor();
 assert.equal(await a.getByText(/Ava Example/).count(),0);
 await saved.getByRole('button',{name:'Mark completed'}).click();
 await saved.getByRole('button',{name:'Confirm mark completed'}).click();
 await a.getByText('Completed and dismissed commitments (1)').click();
 await a.getByText(/Mina Example.*Completed/).waitFor();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();await a.getByRole('button',{name:'Back',exact:true}).click();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();
 await a.getByRole('button',{name:'Confirm forget commitment'}).click();
 await a.getByRole('status').filter({hasText:'Commitment forgotten.'}).waitFor();
 assert.equal(await a.getByText(/Mina Example/).count(),0);
 await a.reload();await a.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await a.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);
 await b.reload();await b.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await b.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);
 assert.deepEqual(external,[]);
});
