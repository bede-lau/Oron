import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {googleFixture,gmailLabelApi,mailApi} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two signed students explicitly review and check one Gmail label addition',{timeout:60_000},async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();f.enableGmailLabelWrite();
 async function connect(actor,sub){
  const started=await f.request(actor,mailApi,'POST',{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,mailApi)).json();assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
  return (await (await f.request(actor,mailApi)).json()).version;
 }
 await connect('student-a','fixture-a-111111');await connect('student-b','fixture-b-222222');
 const entry='/gmail-label-ui.js',built=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-gmail-label-browser',resolveId(id){if(id===entry)return '\0student-gmail-label';},load(id){if(id==='\0student-gmail-label')return "import React from 'react';import {createRoot} from 'react-dom/client';import Inbox from '/app/student-google-calendar.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Inbox,{gmail:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}}),script=(Array.isArray(built)?built[0]:built).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const calls=[],mailCalls=[],errors=[];let loseApplyReply=true;
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('https://accounts.google.com/**',async route=>{const auth=new URL(route.request().url()),callback=f.approvalPath(auth,actor==='student-a'?'fixture-a-111111':'fixture-b-222222'),result=await f.request(actor,callback);assert.equal(result.status,303);calls.push({actor,status:result.status});await route.fulfill({contentType:'text/html',body:'<a href="http://localhost/#student-gmail">Approve Gmail label access</a>'});});
  await page.route('**'+mailApi,async route=>{
   const request=route.request(),body=request.postData()?request.postDataJSON():undefined,response=await f.request(actor,new URL(request.url()).pathname,request.method(),body),text=await response.text();
   let data=JSON.parse(text);if(body?.operation==='read')data={...data,headers:data.headers.map((item,index)=>index===0?{...item,labelSelection:'label-message-'+actor}:item)};
   mailCalls.push({actor,body});await route.fulfill({status:response.status,contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.route('**'+gmailLabelApi+'**',async route=>{const request=route.request(),body=request.postData()?request.postDataJSON():undefined,response=await f.request(actor,new URL(request.url()).pathname+new URL(request.url()).search,request.method(),body),text=await response.text();calls.push({actor,body,status:response.status});if(actor==='student-a'&&body?.operation==='apply'&&loseApplyReply){loseApplyReply=false;await route.abort();return;}await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:text});});
  await page.goto('http://localhost/');return {context,page};
 }
 const [{context:contextA,page:a},{context:contextB,page:b}]=await Promise.all([open('student-a'),open('student-b')]);t.after(()=>Promise.all([contextA.close(),contextB.close()]));
 const panel=page=>page.getByRole('region',{name:'Student Gmail Inbox'}),row=page=>panel(page).locator('li').filter({hasText:'Review <b>notes</b>'}).first();
 await Promise.all([panel(a).getByRole('button',{name:'Read Inbox headers'}).click(),panel(b).getByRole('button',{name:'Read Inbox headers'}).click()]);await Promise.all([row(a).waitFor(),row(b).waitFor()]);
 assert.deepEqual(calls,[],'mounting and Inbox metadata reads never open the label lane');assert.equal(f.labelReadCalls.length,0);assert.equal(f.labelWrites.length,0);assert.equal(await row(b).getByRole('button',{name:'Use a Gmail label'}).count(),1);
 await row(a).getByRole('button',{name:'Use a Gmail label'}).click();const label=row(a).getByRole('region',{name:'Apply a Gmail label'});await label.getByRole('button',{name:'Use Gmail label Coursework'}).waitFor();
 await label.getByRole('button',{name:'Use Gmail label Coursework'}).click();await label.getByText('Review the exact Gmail change before it is applied.').waitFor();assert.match(await label.innerText(),/Review <b>notes<\/b>.*Coursework/s);assert.equal(calls.filter(call=>call.body?.operation==='apply').length,0);
 await label.getByRole('button',{name:'Authorize Gmail label access'}).click();await a.getByRole('link',{name:'Approve Gmail label access'}).click();await panel(a).getByRole('button',{name:'Read Inbox headers'}).click();try{await row(a).getByRole('button',{name:'Use a Gmail label'}).waitFor();}catch{throw new Error('OAuth return did not restore label choice: '+await a.locator('body').innerText()+' calls='+JSON.stringify(calls));}await row(a).getByRole('button',{name:'Use a Gmail label'}).click();await label.getByRole('button',{name:'Apply this Gmail label'}).waitFor();
 await label.getByRole('button',{name:'Apply this Gmail label'}).click();await label.getByRole('button',{name:'Check label status'}).waitFor();assert.equal(calls.filter(call=>call.body?.operation==='apply').length,1,'a lost acknowledgement does not repeat the mutation');
 await label.getByRole('button',{name:'Check label status'}).click();await label.getByRole('status').filter({hasText:'Gmail label applied'}).waitFor();assert.equal(calls.filter(call=>call.body?.operation==='apply').length,1);assert.equal(f.labelWrites.length,1);assert.equal(await b.getByText('Coursework',{exact:true}).count(),0,'another student sees no selected label or receipt');
 assert.ok(mailCalls.every(call=>call.body===undefined||call.body.operation==='read'||['start','confirm'].includes(call.body.operation)),'label UI does not add Gmail metadata mutations');assert.deepEqual(errors,[]);
});
