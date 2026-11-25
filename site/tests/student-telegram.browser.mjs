import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two Chromium sessions independently review their private Telegram account, link or cancel, and unlink', {timeout:60_000},async t=>{
 const fixture=await studentTelegramFixture();t.after(fixture.close);
 const current=Date.now;let now=Date.parse('2026-11-25T17:45:00Z');Date.now=()=>now;t.after(()=>{Date.now=current;});
 const entry='/telegram-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'student-channel-browser',resolveId(id){if(id===entry)return '\0student-channel';},
   load(id){if(id==='\0student-channel')return `import React from 'react';import {createRoot} from 'react-dom/client';
    import StudentJournal from '/app/student-journal.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentJournal,{studyGoals:true,telegram:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async route=>{
   const pageState=await fixture.landing(actor);
   assert.equal(pageState.props.telegram,true);
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/student-workspace/**',async r=>{
   const req=r.request(),res=await fixture.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 async function offer(page,chatId){
  await page.getByRole('button',{name:'Connect my private Telegram'}).click();
  const link=await page.getByRole('link',{name:'Open @StudentFixtureBot in Telegram'}).getAttribute('href');
  const code=new URL(link).searchParams.get('start');
  await fixture.hook(fixture.update(chatId,'/start '+code));
  await page.getByRole('button',{name:'Check Telegram connection'}).click();
  await page.getByText(new RegExp('Telegram returned @fixture'+chatId)).waitFor();
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await offer(a,101);await offer(b,202);
 await a.getByRole('button',{name:'Confirm my Telegram account'}).click();
 await a.getByText(/Linked to @fixture101/).waitFor();
 await b.getByRole('button',{name:'Cancel connection'}).click();
 await b.getByRole('button',{name:'Connect my private Telegram'}).waitFor();
 await offer(b,202);await b.getByRole('button',{name:'Confirm my Telegram account'}).click();
 await b.getByText(/Linked to @fixture202/).waitFor();
 await a.getByLabel('Study goal',{exact:true}).fill('Chemistry notes');
 await a.getByLabel('First step').fill('Review the first page');
 await a.getByRole('button',{name:'Review study goal',exact:true}).click();
 await a.getByRole('button',{name:'Save study goal'}).click();
 const goal=a.getByRole('article',{name:'Chemistry notes'});
 await goal.getByRole('button',{name:'Enable Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Pause Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Resume Telegram check-ins'}).click();
 await goal.getByRole('button',{name:'Pause Telegram check-ins'}).waitFor();
 now=Date.parse('2026-11-25T18:00:00Z');
 const {tickStudentStudyGoals}=await import('../lib/oron/student-study-delivery.ts');
 assert.equal((await tickStudentStudyGoals('private-owner',now,'/internal/serviceTick')).sent,1);
 await a.getByRole('button',{name:'Refresh study goals'}).click();
 await goal.getByText(/Last Telegram check-in.*Delivered/).waitFor();
 await goal.getByRole('button',{name:'Stop goal'}).click();await goal.getByText('Stopped',{exact:true}).waitFor();
 assert.equal(await b.getByRole('article',{name:'Chemistry notes'}).count(),0);
 await a.getByRole('button',{name:'Unlink Telegram'}).click();await a.getByRole('button',{name:'Connect my private Telegram'}).waitFor();
 await b.reload();await b.getByText(/Linked to @fixture202/).waitFor();
 assert.equal(await b.getByText(/fixture101/).count(),0);assert.deepEqual(fixture.sends.map(send=>send.chatId),['101']);assert.deepEqual(errors,[]);
});
