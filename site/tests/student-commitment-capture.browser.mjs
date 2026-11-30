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
 const external=[],reviewVersions=[];t.mock.method(globalThis,'fetch',async target=>{external.push(String(target));throw Error('Unexpected provider request');});
 let holdForgetReload=false;
 const forgetReloadStarted=Promise.withResolvers(),releaseForgetReload=Promise.withResolvers();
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
   const req=r.request(),url=new URL(req.url()),body=req.method()==='GET'?undefined:req.postDataJSON(),res=await f.request(actor,url.pathname+url.search,req.method(),body);
   if(actor==='student-a'&&body?.operation==='review-commitment'){const data=await res.clone().json();if(data.version)reviewVersions.push(data.version);}
   let responseBody=await res.text();
   if(actor==='student-a'&&req.method()==='GET'&&url.pathname==='/api/student-workspace/day'&&holdForgetReload){
    holdForgetReload=false;forgetReloadStarted.resolve();await releaseForgetReload.promise;
   }
   if(actor==='student-b'&&req.method()==='GET'&&url.pathname==='/api/student-workspace/day'){
    const snapshot=JSON.parse(responseBody),date=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
    snapshot.commitments=[...(snapshot.commitments??[]),{id:'legacy-fixture',version:'legacy-v1',status:'Unfinished',deadlineAt:Date.now()+5*86400000,overdue:false,fields:{task:'Legacy commitment',person:'',personState:'none',date,time:'12:00',timeZone:'Europe/London'}}];
    responseBody=JSON.stringify(snapshot);
   }
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:responseBody});
  });
  await page.goto('https://fixture.example/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await b.getByRole('region',{name:'Unfinished commitments'}).getByText('Legacy commitment').waitFor();
 await b.getByRole('region',{name:'Unfinished commitments'}).getByText('Reminder at the deadline',{exact:true}).waitFor();
 await a.getByLabel('One-time reminder or commitment').fill('I promised them I would bring the slides by Friday afternoon');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('group',{name:'Commitment details'}).waitFor();assert.equal(await a.getByLabel('Task',{exact:true}).inputValue(),'bring the slides');
 assert.equal(await a.getByLabel('No follow-up reminder').isChecked(),true);
 assert.equal(await a.getByLabel('Person',{exact:true}).inputValue(),'unresolved');
 assert.equal(await a.getByRole('button',{name:'Review commitment',exact:true}).isEnabled(),false);
 await a.getByLabel('Person',{exact:true}).selectOption('named');await a.getByLabel('Literal person name').fill('Maya Example');
 await a.getByLabel('Deadline date').fill(new Date(Date.now()+3*86400000).toISOString().slice(0,10));
 await a.getByLabel('Deadline time',{exact:true}).fill('16:00');await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('button',{name:'Save private commitment'}).waitFor();await a.getByRole('status').filter({hasText:'No follow-up'}).waitFor();
 await a.getByLabel('Literal person name').fill('Ava Example');assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0);
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();await a.getByRole('status').filter({hasText:'Person: Ava Example'}).waitFor();
 assert.equal(reviewVersions.length,2);const stale=await f.request('student-a','/api/student-workspace/day','POST',{text:'confirm reminder',version:reviewVersions[0]});assert.equal(stale.status,409);assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),1);
 assert.equal(await a.getByRole('region',{name:'Active reminders'}).count(),0);
 await a.getByRole('button',{name:'Save private commitment'}).click();
 const saved=a.getByRole('region',{name:'Unfinished commitments'});await saved.getByText(/bring the slides.*Ava Example/i).waitFor();
 await saved.getByText(/Deadline: .* at 16:00 Europe\/London/).waitFor();await saved.getByText('No follow-up reminder',{exact:true}).waitFor();
 const snapshot=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const stored=snapshot.commitments.find(row=>row.fields.task==='bring the slides');assert.equal(stored.fields.followUp,null);assert.equal(snapshot.reminders.some(row=>row.id===stored.id),false);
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
 await saved.getByText(new RegExp('Mina Example.*Unfinished')).waitFor();
 await saved.getByText('Deadline: '+originalDate+' at 16:00 Europe/London').waitFor();assert.equal(await saved.getByText('No follow-up reminder',{exact:true}).count(),1);
 assert.equal(await a.getByText(/Ava Example/).count(),0);
 await saved.getByRole('button',{name:'Edit commitment'}).click();
 const secondEditor=saved.getByRole('group',{name:'Commitment details'}),followUpDate=new Date(Date.now()+86400000).toISOString().slice(0,10);
 await secondEditor.getByLabel('Set a separate follow-up').check();await secondEditor.getByLabel('Follow-up date',{exact:true}).fill(followUpDate);
 await secondEditor.getByLabel('Follow-up time',{exact:true}).fill('09:00');await secondEditor.getByLabel('Follow-up time zone',{exact:true}).fill('Europe/London');
 await saved.getByRole('button',{name:'Review corrections'}).click();await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await saved.getByText('Deadline: '+originalDate+' at 16:00 Europe/London').waitFor();
 await saved.getByText('Follow-up reminder: '+followUpDate+' at 09:00 Europe/London').waitFor();
 const withFollowUp=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const separated=withFollowUp.commitments.find(row=>row.fields.task==='bring the slides');assert.deepEqual(separated.fields.followUp,{date:followUpDate,time:'09:00',timeZone:'Europe/London'});assert.equal(withFollowUp.reminders.some(row=>row.id===separated.id),true);
 await saved.getByRole('button',{name:'Edit commitment'}).click();const removeFollowUp=saved.getByRole('group',{name:'Commitment details'});
 await removeFollowUp.getByLabel('No follow-up reminder').check();await saved.getByRole('button',{name:'Review corrections'}).click();await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await saved.getByText('No follow-up reminder',{exact:true}).waitFor();
 const withoutFollowUp=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const separatedRemoved=withoutFollowUp.commitments.find(row=>row.fields.task==='bring the slides');assert.equal(separatedRemoved.fields.followUp,null);assert.equal(withoutFollowUp.reminders.some(row=>row.id===separatedRemoved.id),false);
 await saved.getByRole('button',{name:'Mark completed'}).click();
 await saved.getByRole('button',{name:'Confirm mark completed'}).click();
 await a.getByText('Completed and dismissed commitments (1)').click();
 await a.getByText(/Mina Example.*Completed/).waitFor();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();await a.getByRole('button',{name:'Back',exact:true}).click();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();
 holdForgetReload=true;
 await a.getByRole('button',{name:'Confirm forget commitment'}).click();
 await forgetReloadStarted.promise;
 try{assert.equal(await a.getByRole('status').filter({hasText:'Commitment forgotten.'}).count(),0);}
 finally{releaseForgetReload.resolve();}
 await a.getByRole('status').filter({hasText:'Commitment forgotten.'}).waitFor();
 assert.equal(await a.getByText(/Mina Example/).count(),0);
 await a.reload();await a.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await a.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);
 await b.reload();await b.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await b.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);
 assert.deepEqual(external,[]);
});
