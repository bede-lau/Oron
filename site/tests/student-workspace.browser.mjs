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

test('two independent students use private journals and an owner withdraws and restores one through Settings', {timeout:75_000},async t=>{
 const f=studentFixture();t.after(f.close);
 const entry='/student-test.js';
 const bundle=await build({
  root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'real-student-panels',resolveId(id){if(id===entry)return '\0student-test';},
   load(id){if(id==='\0student-test')return `import React from 'react';import {createRoot} from 'react-dom/client';
     import StudentJournal from '/app/student-journal.tsx';import StudentAccess from '/app/oron-student-access.tsx';
     const view=document.body.dataset.branch==='StudentShell'?StudentJournal:StudentAccess;
     createRoot(document.getElementById('root')).render(React.createElement(view,{studyGoals:document.body.dataset.study==='true'}));`;}
  }],build:{write:false,minify:false,rollupOptions:{input:entry}}
 });
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{
   const {branch,props}=await f.landing(actor);
   const html=branch==='main'?'<main>'+props.children+'</main>':
    '<body data-branch="'+branch+'" data-study="'+String(props.studyGoals===true)+'"><div id="root"></div><script type="module" src="'+entry+'"></script></body>';
   await route.fulfill({contentType:'text/html',body:'<!doctype html>'+html});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),res=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   await route.fulfill({status:res.status,contentType:'application/json',body:await res.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b,owner]=await Promise.all([open('student-a'),open('student-b'),open('private-owner')]);
 async function save(page,note){
  await page.getByRole('button',{name:'Enable journal'}).click();
  await page.getByLabel('Reflection',{exact:true}).fill(note);
  await page.getByRole('button',{name:'Save entry'}).click();
  await page.getByRole('region',{name:'Saved journal entries'}).getByText(note,{exact:true}).waitFor();
 }
 assert.equal(await a.getByRole('heading',{name:'Study goals',exact:true}).count(),0);
 f.allowGoals(['student-a','student-b']);await a.reload();await b.reload();await owner.reload();
 await owner.getByText(/student-a · Journal and in-app study goals/).waitFor();
 async function makeGoal(page,title,step){
  await page.getByLabel('Study goal',{exact:true}).fill(title);
  await page.getByLabel('First step').fill(step);
  await page.getByRole('button',{name:'Review study goal',exact:true}).click();
  const review=page.getByRole('region',{name:'Review study goal'});
  await review.getByText(title,{exact:true}).waitFor();
  await review.getByText(/in this workspace/).waitFor();
  await review.getByRole('button',{name:'Edit draft'}).click();
  await page.getByLabel('First step').fill(step+' today');
  await page.getByRole('button',{name:'Review study goal',exact:true}).click();
  await review.getByText(step+' today',{exact:true}).waitFor();
  await review.getByRole('button',{name:'Save study goal'}).click();
  await page.getByRole('article',{name:title}).waitFor();
 }
 await makeGoal(a,'Algebra practice','Solve an equation');await makeGoal(b,'French vocab','Review a word');
 await b.reload();await b.getByRole('article',{name:'French vocab'}).waitFor();
 assert.equal(await b.getByRole('article',{name:'Algebra practice'}).count(),0);
 await a.getByRole('article',{name:'Algebra practice'}).getByRole('button',{name:'Stop goal'}).click();
 await a.getByRole('article',{name:'Algebra practice'}).getByText('Stopped',{exact:true}).waitFor();
 await save(a,'A quiet afternoon');await save(b,'B study group');
 await b.reload();await b.getByText('B study group',{exact:true}).waitFor();assert.equal(await b.getByText('A quiet afternoon').count(),0);
 await owner.getByRole('button',{name:'Revoke student-a'}).click();await owner.getByRole('button',{name:'Restore student-a'}).waitFor();
 await a.reload();await a.getByText(/Your student workspace is unavailable/).waitFor();assert.equal(await a.getByText('A quiet afternoon').count(),0);
 await b.reload();await b.getByText('B study group',{exact:true}).waitFor();
 await owner.getByRole('button',{name:'Restore student-a'}).click();await owner.getByRole('button',{name:'Revoke student-a'}).waitFor();
 await a.reload();await a.getByText('A quiet afternoon',{exact:true}).waitFor();
 await a.getByRole('article',{name:'Algebra practice'}).getByText('Stopped',{exact:true}).waitFor();
 assert.equal(await a.getByText('B study group').count(),0);assert.deepEqual(errors,[]);
});
