import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/study-goals';

test('two signed study workspaces distinguish achievement from an occurrence and a stopped goal, invalidate stale review and retain exactly one completion',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const {tickStudentStudyGoals}=await import('../lib/oron/student-study-delivery.ts');
 let now=Date.parse('2026-11-26T10:00:00Z');t.mock.method(Date,'now',()=>now);
 await f.link('student-a',101);
 const entry='/achieved-goals.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'achieved-goal-fixture',resolveId(id){if(id===entry)return '\0achieved-goals';},
  load(id){if(id==='\0achieved-goals')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 let loseConfirm=false,hideCheck=false,holdCancel;const approvals=[],errors=[];
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://student.example.test/',async r=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async r=>{
   const req=r.request(),path=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():undefined;
   const res=await f.request(actor,path,req.method(),body);
   if(path===endpoint&&actor==='student-a'){
    if(body?.operation==='cancelAchievement'&&holdCancel){const gate=holdCancel;holdCancel=undefined;gate.started.resolve();await gate.release.promise;}
    if(body?.operation==='confirmAchievement'){
     approvals.push(body);
     if(res.ok&&loseConfirm){loseConfirm=false;hideCheck=true;await r.fulfill({status:504,json:{error:'Fixture lost the completion acknowledgement.'}});return;}
    }else if(req.method()==='GET'&&hideCheck){hideCheck=false;await r.fulfill({status:503,json:{error:'Fixture status temporarily unavailable.'}});return;}
   }
   await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Study goals',exact:true}).waitFor();return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const title='Prepare a seminar',other='Learn calligraphy',revised='Finish the seminar outline';
 const button=(p,name)=>p.getByRole('button',{name,exact:true});
 const card=(p,name)=>p.getByRole('article',{name,exact:true});
 const review=p=>p.getByRole('region',{name:'Review goal achievement'});
 const goals=async actor=>(await (await f.request(actor,endpoint)).json()).goals;
 async function create(p,name){
  await p.getByLabel('Study goal',{exact:true}).fill(name);await p.getByLabel('First step').fill('Write an outline.');
  await p.getByLabel('Check-in time').fill('12:00');await button(p,'Review study goal').click();await button(p,'Save study goal').click();await card(p,name).waitFor();
 }
 await Promise.all([create(a,title),create(b,title)]);await create(b,other);
 await button(card(b,other),'Stop goal').click();await card(b,other).getByText('Stopped',{exact:true}).waitFor();
 assert.equal(await button(card(b,other),'Mark goal as achieved').count(),0);
 await button(card(a,title),'Enable Telegram check-ins').click();await button(card(a,title),'Pause Telegram check-ins').waitFor();
 now=(await goals('student-a'))[0].nextDueAt+1000;
 await button(a,'Refresh study goals').click();await button(card(a,title),'Record check-in').click();
 await card(a,title).getByText(/Last checked in/).waitFor();
 const checked=(await goals('student-a'))[0];assert.equal(checked.status,'active');assert.ok(checked.nextDueAt>now);
 now=checked.nextDueAt+1000;await tickStudentStudyGoals('private-owner',now,'/internal/serviceTick');await button(a,'Refresh study goals').click();
 await card(a,title).getByText(/Last Telegram check-in.*Delivered/).waitFor();assert.deepEqual(f.sends.map(x=>x.chatId),['101']);

 await button(card(a,title),'Mark goal as achieved').click();await review(a).getByText(title,{exact:true}).waitFor();
 await review(a).getByText(/ends future workspace and private Telegram check-ins/).waitFor();
 assert.equal((await goals('student-a'))[0].status,'active');
 await button(review(a),'Cancel achievement review').click();await button(card(a,title),'Mark goal as achieved').waitFor();
 await a.waitForFunction(id=>document.activeElement?.id==='finish-goal-'+id,checked.id);
 await button(card(a,title),'Mark goal as achieved').click();await review(a).waitFor();
 const cancelling={started:Promise.withResolvers(),release:Promise.withResolvers()};holdCancel=cancelling;
 await button(review(a),'Cancel achievement review').click();await cancelling.started.promise;
 const chosenField=a.getByLabel('Study goal',{exact:true});await chosenField.focus();cancelling.release.resolve();
 await a.waitForFunction(id=>document.getElementById('finish-goal-'+id)?.disabled===false,checked.id);
 assert.equal(await chosenField.evaluate(field=>field===document.activeElement),true);
 assert.equal((await goals('student-a'))[0].status,'active');
 await button(card(a,title),'Mark goal as achieved').click();await review(a).waitFor();
 const otherTab=await open('student-a');await button(card(otherTab,title),'Revise goal').click();
 await otherTab.getByLabel('Study goal',{exact:true}).fill(revised);await button(otherTab,'Review changes').click();await button(otherTab,'Save reviewed changes').click();
 await card(otherTab,revised).waitFor();await button(review(a),'Confirm achievement').click();
 await card(a,revised).waitFor();assert.equal(await review(a).count(),0);assert.equal((await goals('student-a'))[0].status,'active');

 await button(card(a,revised),'Mark goal as achieved').click();await review(a).getByText(revised,{exact:true}).waitFor();
 loseConfirm=true;await button(review(a),'Confirm achievement').click();
 await a.getByRole('alert').filter({hasText:/lost the completion acknowledgement/}).waitFor();
 const durable=(await goals('student-a'))[0];assert.equal(durable.status,'completed');assert.equal(durable.nextDueAt,null);
 await button(review(a),'Confirm achievement').click();
 const achieved=card(a,revised);await achieved.getByText('Achieved',{exact:true}).waitFor();
 assert.equal(await achieved.locator('time').getAttribute('datetime'),new Date(durable.completedAt).toISOString());
 await a.waitForFunction(id=>document.activeElement?.id==='achieved-'+id,durable.id);
 await achieved.getByText(/Last checked in/).waitFor();await achieved.getByText(/Last Telegram check-in.*Delivered/).waitFor();
 assert.equal(await button(achieved,'Record check-in').count(),0);assert.equal(await button(achieved,'Stop goal').count(),0);
 assert.deepEqual(approvals.at(-1),approvals.at(-2));assert.equal((await goals('student-a')).length,1);
 assert.equal((await goals('student-a'))[0].completedAt,durable.completedAt);
 await b.reload();await card(b,title).waitFor();assert.equal((await goals('student-b')).find(g=>g.title===title).status,'active');
 assert.equal(await b.getByText('Achieved',{exact:true}).count(),0);
 now+=24*3600_000;await tickStudentStudyGoals('private-owner',now,'/internal/serviceTick');assert.deepEqual(f.sends.map(x=>x.chatId),['101']);
 await a.reload();await card(a,revised).getByText('Achieved',{exact:true}).waitFor();assert.deepEqual(errors,[]);
});
