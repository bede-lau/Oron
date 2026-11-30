import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {env} from 'cloudflare:workers';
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
     createRoot(document.getElementById('root')).render(React.createElement(view,{studyGoals:document.body.dataset.study==='true',healthImport:document.body.dataset.health==='true',spendingLedger:document.body.dataset.ledger==='true'}));`;}
  }],build:{write:false,minify:false,rollupOptions:{input:entry}}
 });
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[], healthWrites=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{
   const {branch,props}=await f.landing(actor);
   const html=branch==='main'?'<main>'+props.children+'</main>':
    '<body data-branch="'+branch+'" data-study="'+String(props.studyGoals===true)+'" data-health="'+String(props.healthImport===true)+'" data-ledger="'+String(props.spendingLedger===true)+'"><div id="root"></div><script type="module" src="'+entry+'"></script></body>';
   await route.fulfill({contentType:'text/html',body:'<!doctype html>'+html});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),res=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   if(new URL(req.url()).pathname==='/api/student-workspace/healthkit' && req.method()==='POST')healthWrites.push([actor,req.postDataJSON().operation]);
   await route.fulfill({status:res.status,contentType:'application/json',body:await res.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 Object.assign(env,{STUDENT_HEALTH_IMPORT_PARTICIPANTS:JSON.stringify(['student-a','student-b']),STUDENT_LEDGER_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const [a,b,owner]=await Promise.all([open('student-a'),open('student-b'),open('private-owner')]);
 await a.getByRole('button',{name:'Enable reviewed step imports'}).click();
 const exportsFile=fileURLToPath(new URL('./fixtures/reviewed-week.json',import.meta.url));
 await a.getByLabel('Choose your reviewed Oron Health JSON file').setInputFiles(exportsFile);
 const preview=a.getByRole('region',{name:'Review step totals'});
 await preview.getByText('Weekly step overview').waitFor();
 assert.deepEqual(healthWrites,[['student-a','enable']]);
 await preview.getByRole('button',{name:'Save these totals in Oron'}).click();
 await a.getByRole('region',{name:'Saved step totals'}).waitFor();
 await b.reload();
 await b.getByRole('button',{name:'Enable reviewed step imports'}).waitFor();
 assert.equal(await b.getByRole('region',{name:'Saved step totals'}).count(),0);
 a.once('dialog',d=>d.accept());
 await a.getByRole('button',{name:'Disconnect and delete imports'}).click();
 await a.getByRole('button',{name:'Enable reviewed step imports'}).waitFor();
 assert.deepEqual(healthWrites,[['student-a','enable'],['student-a','import'],['student-a','disconnect']]);
 const ledgerA=a.getByRole('region',{name:'Spending ledger'}),ledgerB=b.getByRole('region',{name:'Spending ledger'});
 await ledgerA.getByRole('button',{name:'Open private ledger'}).click();
 await ledgerB.getByRole('button',{name:'Open private ledger'}).click();
 await ledgerA.getByLabel('Amount').fill('12.80');
 await ledgerA.getByLabel('Category').fill('Student books');
 await ledgerA.getByRole('button',{name:'Review entry'}).click();
 await ledgerA.getByRole('region',{name:'Review ledger change'}).getByText(/12.80 GBP · recorded expense · Student books/).waitFor();
 await ledgerA.getByRole('button',{name:'Save reviewed entry'}).click();
 await ledgerA.getByRole('region',{name:'Ledger entries'}).getByText(/Student books/).waitFor();
 await ledgerB.getByRole('button',{name:'Close private ledger'}).click();
 await ledgerB.getByRole('button',{name:'Open private ledger'}).click();
 await ledgerB.getByText('No entries yet.').waitFor();
 assert.equal(await ledgerB.getByText(/Student books/).count(),0);
 async function save(page,note){
  await page.getByRole('button',{name:'Enable journal'}).click();
  await page.getByLabel('Reflection',{exact:true}).fill(note);
  const response=page.waitForResponse(res=>res.url().endsWith('/api/student-workspace/journal')&&res.request().method()==='POST');
  await page.getByRole('button',{name:'Save entry'}).click();
  const saved=await response;
  assert.equal(saved.status(),201,await saved.text());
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
 await a.getByRole('button',{name:'Set up a goal in your own words'}).click();
 const composer=a.getByRole('form',{name:'Conversational study goal setup'});
 async function say(text){await composer.getByLabel('Your reply').fill(text);await composer.getByRole('button',{name:'Continue'}).click();}
 await say('I have an unfinished commitment to draft the seminar notes by tomorrow.');
 await composer.getByText(/one small next step/).waitFor();
 await say('Outline the introduction');
 await say('daily at 6pm Europe/London');
 await say('gentle');
 const chatReview=a.getByRole('region',{name:'Review study goal'});
 await chatReview.getByText('Outline the introduction',{exact:true}).waitFor();
 await chatReview.getByText(/one-off deadline needs a separate reminder/).waitFor();
 assert.equal(await a.getByRole('article',{name:/draft the seminar notes/}).count(),0);
 await chatReview.getByRole('button',{name:'Edit draft'}).click();
 assert.equal(await a.getByLabel('First step').inputValue(),'Outline the introduction');
 await a.getByLabel('First step').fill('Write the first paragraph');
 await a.getByRole('button',{name:'Review study goal',exact:true}).click();
 await chatReview.getByRole('button',{name:'Save study goal'}).click();
 await a.getByRole('article',{name:/draft the seminar notes/}).getByText('Write the first paragraph').waitFor();
 assert.equal(await b.getByRole('article',{name:/draft the seminar notes/}).count(),0);
 await makeGoal(a,'Algebra practice','Solve an equation');await makeGoal(b,'French vocab','Review a word');
 await b.reload();await b.getByRole('article',{name:'French vocab'}).waitFor();
 assert.equal(await b.getByRole('article',{name:'Algebra practice'}).count(),0);
 const algebra=a.getByRole('article',{name:'Algebra practice'});
 await algebra.getByRole('button',{name:'Revise goal'}).click();
 assert.equal(await a.getByLabel('First step').inputValue(),'Solve an equation today');
 await a.getByLabel('First step').fill('Read the first example');
 await a.getByRole('button',{name:'Review changes',exact:true}).click();
 await chatReview.getByText('Read the first example').waitFor();
 await algebra.getByText('Solve an equation').waitFor();
 await chatReview.getByRole('button',{name:'Save reviewed changes'}).click();
 await algebra.getByText('Read the first example').waitFor();
 assert.equal(await b.getByText('Read the first example').count(),0);
 const goals=await (await f.request('student-a','/api/student-workspace/study-goals')).json();
 const original=goals.goals.find(g=>g.title==='Algebra practice');
 const clock=t.mock.method(Date,'now',()=>original.nextDueAt);
 await a.getByRole('button',{name:'Refresh study goals'}).click();
 await algebra.getByRole('button',{name:'Defer 30 minutes'}).click();await algebra.getByText(/Deferred check-in/).waitFor();
 await a.reload();await algebra.getByText(/Deferred check-in/).waitFor();assert.equal(await algebra.getByText(/Last checked in/).count(),0);
 const after=await (await f.request('student-a','/api/student-workspace/study-goals')).json();
 assert.equal(after.goals.find(g=>g.id===original.id).nextDueAt,original.nextDueAt+1800000);
 clock.mock.restore();
 // The previous reload used the later check-in date. Read the journal again at the restored time.
 await a.reload();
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
