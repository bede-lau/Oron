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

test('signed students review private workout routines, record only the current session, and retain isolated histories',{timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);let now=Date.parse('2026-12-07T17:45:00Z'),actualNow=Date.now;Date.now=()=>now;t.after(()=>{Date.now=actualNow;});
 const entry='/student-workout-routine-fixture.js',built=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'student-workout-routine-fixture',resolveId(id){return id===entry?'\0student-workout-routine-fixture':null;},load(id){return id==='\0student-workout-routine-fixture'?"import React from 'react';import {createRoot} from 'react-dom/client';import StudentStudyGoals from '/app/student-study-goals.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentStudyGoals,{telegram:false}));":null;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(built)?built[0]:built).output.find(chunk=>chunk.isEntry).code,browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const writes=[],errors=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7_000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{await f.landing(actor);await route.fulfill({contentType:'text/html',body:`<!doctype html><body><div id="root"></div><script type="module" src="${entry}"></script></body>`});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async route=>{const request=route.request(),path=new URL(request.url()).pathname,body=request.postData()?request.postDataJSON():undefined;const response=await f.request(actor,path,request.method(),body),text=await response.text();if(request.method()!=='GET')writes.push({actor,path,body,status:response.status,text});await route.fulfill({status:response.status,contentType:'application/json',body:text});});
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Study goals',exact:true}).waitFor();return {context,page};
 }
 const a=await open('student-a'),b=await open('student-b');t.after(()=>Promise.all([a.context.close(),b.context.close()]));
 const card=(page,name)=>page.getByRole('article',{name,exact:true}),button=(page,name)=>page.getByRole('button',{name,exact:true});
 await button(a.page,'Set up a workout routine').click();const setup=a.page.getByRole('form',{name:'Workout routine setup'});await setup.getByLabel('Routine name').fill('Campus gym routine');await setup.getByLabel('Small preparation step').fill('Pack my bag');
 await setup.getByLabel('Session 1 label').fill('Upper body');await button(setup,'Add session').click();await setup.getByLabel('Day').nth(1).selectOption('4');await setup.getByLabel('Time').nth(1).fill('18:30');await setup.getByLabel('Session 2 label').fill('Easy run');
 const before=await (await f.request('student-a',endpoint)).json();await button(setup,'Review workout routine').click();const review=a.page.locator('section[aria-label="Review workout routine"]');try{await review.getByText(/Upper body/).waitFor();}catch{throw new Error('Routine review did not render. '+JSON.stringify(writes.at(-1))+' page='+await a.page.locator('body').innerText());}await review.getByText(/Easy run/).waitFor();assert.equal((await (await f.request('student-a',endpoint)).json()).goals.length,before.goals.length,'review does not create a routine');
 await button(review,'Save workout routine').click();const routine=card(a.page,'Campus gym routine');await routine.getByRole('list',{name:'Workout routine sessions'}).getByText(/Monday at 18:00.*Upper body/).waitFor();await routine.getByRole('list',{name:'Workout routine sessions'}).getByText(/Thursday at 18:30.*Easy run/).waitFor();assert.equal(await card(b.page,'Campus gym routine').count(),0,'another student cannot see the routine');
 const initial=(await (await f.request('student-a',endpoint)).json()).goals.find(goal=>goal.title==='Campus gym routine');assert.equal(initial.workoutHistory,undefined);
 now=Date.parse('2026-12-07T18:01:00Z');await button(a.page,'Refresh study goals').click();const stale=await open('student-a');await button(a.page,'Mark session done').click();await routine.getByRole('list',{name:'Workout session history'}).getByText(/Upper body.*Completed/).waitFor();
 await button(card(stale.page,'Campus gym routine'),'Defer this session').click();await stale.page.getByRole('alert').waitFor();const current=(await (await f.request('student-a',endpoint)).json()).goals.find(goal=>goal.title==='Campus gym routine');assert.equal(current.workoutHistory.length,1);assert.equal(current.workoutHistory[0].session,'Upper body');assert.equal((await (await f.request('student-b',endpoint)).json()).goals.length,0);
 await button(routine,'Revise workout routine').click();const revision=a.page.getByRole('form',{name:'Workout routine setup'});await revision.getByLabel('Session 2 label').fill('Recovery run');await button(revision,'Review routine changes').click();await a.page.locator('section[aria-label="Review workout routine"]').getByText(/Recovery run/).waitFor();await button(a.page,'Save reviewed routine changes').click();await routine.getByText(/Recovery run/).waitFor();
 assert.ok(writes.some(write=>write.actor==='student-a'&&write.body?.operation==='review'&&write.body?.schedule?.type==='routine'));assert.ok(writes.some(write=>write.actor==='student-a'&&write.body?.operation==='reviewRevision'&&write.body?.schedule?.type==='routine'));assert.ok(writes.some(write=>write.actor==='student-a'&&write.body?.operation==='completeStep'));assert.deepEqual(errors,[]);
});
