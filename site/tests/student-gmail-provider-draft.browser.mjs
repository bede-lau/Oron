import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('Gmail reply copy requires explicit review and consent, then checks uncertain create without retry',{timeout:60_000},async t=>{
 const entry='/gmail-provider-draft-ui.js',selection='signed-fixture-selection',version='signed-fixture-version';
 const recipient='teacher@example.test',subject='Re: Seminar notes',sourceSubject='Seminar notes',threadId='thread-fixture-42',body='Thanks for the notes. I will bring the revised outline.';
 const revision='revision-fixture-1',calls=[],errors=[];let statusCount=0,dropBrowserAck=false,lostBrowserAck=false;
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'gmail-provider-draft-browser-fixture',resolveId(id){if(id===entry)return '\0gmail-provider-draft-browser';},
  load(id){if(id==='\0gmail-provider-draft-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import {GmailReplyDraft} from '/app/student-gmail-reply-draft.tsx';createRoot(document.querySelector('#root')).render(React.createElement(GmailReplyDraft,{selection:window.__selection,version:window.__version}));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const context=await browser.newContext(),page=await context.newPage();t.after(()=>context.close());page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(({selection,version})=>{window.__selection=selection;window.__version=version;},{selection,version});
 await page.route('https://fixture.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('https://accounts.google.com/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><p>Google draft permission fixture</p>'}));
 await page.route('**/api/student-workspace/gmail',async route=>{
  const req=route.request(),payload=req.postDataJSON();calls.push({path:'gmail',payload});
  let data;
  if(payload.operation==='openReplyDraft')data={body,providerDraftEnabled:true};
  else throw new Error('Unexpected private Gmail operation '+payload.operation);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.route('**/api/student-workspace/gmail-provider-draft',async route=>{
  const req=route.request(),payload=req.postDataJSON();calls.push({path:'provider',payload});
  let data;
  if(payload.operation==='status'){
   statusCount++;
   data=lostBrowserAck?{phase:'uncertain',revision,canCheck:false}:statusCount===1?{phase:'empty',revision}:{phase:'ready',revision,review:{recipient,subject,sourceSubject,body,threadId,account:'fixture-account'}};
  }else if(payload.operation==='review'){
   data={phase:'review',revision,review:{recipient,subject,sourceSubject,body,threadId,account:'fixture-account'}};
  }else if(payload.operation==='authorize'){
   data={url:'https://accounts.google.com/o/oauth2/v2/auth'};
  }else if(payload.operation==='create'){
   if(dropBrowserAck){lostBrowserAck=true;await route.abort('failed');return;}
   data={phase:'uncertain',revision,canCheck:true};
  }else if(payload.operation==='check'){
   data={phase:'verified',revision,draftId:'known-draft-id'};
  }else throw new Error('Unexpected provider-draft operation '+payload.operation);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.goto('https://fixture.example.test/');
 assert.equal(calls.length,0,'mounting the selected Gmail message makes no provider-draft request');
 await page.getByRole('button',{name:'Open private reply draft'}).click();
 const panel=page.getByRole('region',{name:'Private Gmail reply draft'});
 await panel.getByRole('heading',{name:'Copy to Gmail Drafts'}).waitFor();
 assert.equal(calls.filter(x=>x.path==='provider').length,0,'opening a saved Oron reply does not check Gmail automatically');
 await panel.getByRole('button',{name:'Check Gmail draft status'}).click();
 await panel.getByRole('button',{name:'Review Gmail draft copy'}).waitFor();
 await panel.getByRole('button',{name:'Review Gmail draft copy'}).click();
 await panel.getByLabel('Exact Gmail draft text').waitFor();
 assert.equal(await panel.getByText(recipient,{exact:true}).count(),1);
 assert.equal(await panel.getByText(subject,{exact:true}).count(),1);
 assert.equal(await panel.getByText(sourceSubject,{exact:true}).count(),1);
 assert.equal(await panel.getByText(threadId,{exact:true}).count(),1);
 assert.equal(await panel.getByLabel('Exact Gmail draft text').innerText(),body);
 assert.equal(await panel.getByText('fixture-account',{exact:true}).count(),1);
 await panel.getByText(/Google grants compose access, which includes sending/).waitFor();
 const authorize=panel.getByRole('button',{name:'Authorize Gmail draft access'});
 assert.equal(await authorize.isDisabled(),true,'authorization requires the explicit separate-consent checkbox');
 assert.equal(calls.filter(x=>x.path==='provider'&&x.payload.operation==='authorize').length,0);
 await panel.getByLabel(/I want to authorize this separate Gmail Drafts permission/).check();
 assert.equal(await authorize.isEnabled(),true);
 await authorize.click();
 await page.getByText('Google draft permission fixture',{exact:true}).waitFor();
 const authorizeCall=calls.find(x=>x.path==='provider'&&x.payload.operation==='authorize');
 assert.deepEqual(Object.keys(authorizeCall.payload).sort(),['operation','revision','selection','version']);
 assert.equal(authorizeCall.payload.revision,revision);

 await page.goto('https://fixture.example.test/');
 await page.getByRole('button',{name:'Open private reply draft'}).click();
 const returned=page.getByRole('region',{name:'Private Gmail reply draft'});
 await returned.getByRole('heading',{name:'Copy to Gmail Drafts'}).waitFor();
 await returned.getByRole('button',{name:'Check Gmail draft status'}).click();
 const finalReview=returned.getByRole('button',{name:'Confirm and create Gmail draft'});
 await finalReview.waitFor();
 assert.equal(await returned.getByLabel('Confirmed Gmail draft text').innerText(),body);
 assert.equal(calls.filter(x=>x.path==='provider'&&x.payload.operation==='create').length,0,'status and authorization alone never create a draft');
 await finalReview.click();
 await returned.getByText(/response was inconclusive/).waitFor();
 assert.equal(await returned.getByRole('button',{name:'Confirm and create Gmail draft'}).count(),0,'uncertain state offers no create retry');
 assert.equal(await returned.getByRole('button',{name:/Authorize Gmail draft access/}).count(),0,'uncertain state cannot reauthorize to retry');
 const check=returned.getByRole('button',{name:'Check original Gmail draft'});
 await check.waitFor();
 const createCalls=calls.filter(x=>x.path==='provider'&&x.payload.operation==='create');
 assert.equal(createCalls.length,1,'only the final explicit confirmation creates');
 await check.click();
 await returned.getByText(/Gmail verified your draft/).waitFor();
 assert.equal(await returned.getByText('known-draft-id',{exact:true}).count(),1);
 const checkCall=calls.find(x=>x.path==='provider'&&x.payload.operation==='check');
 assert.deepEqual(Object.keys(checkCall.payload).sort(),['operation','revision','selection','version']);
 assert.equal(checkCall.payload.revision,revision,'uncertain recovery checks the original revision-bound draft');

 dropBrowserAck=true;
 await page.goto('https://fixture.example.test/');
 await page.getByRole('button',{name:'Open private reply draft'}).click();
 await page.getByRole('button',{name:'Check Gmail draft status'}).click();
 await page.getByRole('button',{name:'Confirm and create Gmail draft'}).click();
 await page.getByText('Waiting for Gmail to confirm this draft.').waitFor();
 assert.equal(await page.getByRole('button',{name:'Confirm and create Gmail draft'}).count(),0);
 await page.getByRole('button',{name:'Refresh status'}).click();
 await page.getByText(/Open Gmail Drafts to see whether it appeared/).waitFor();
 assert.equal(await page.getByRole('button',{name:'Check original Gmail draft'}).count(),0,'an unknown ID has no lookup action');
 assert.deepEqual(errors,[]);
});

// Historical fix 4fff4acc
test('Lost Gmail create acknowledgement only allows status reads in Chromium',{timeout:60_000},async t=>{
 const entry='/historical-gmail-copy.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'historical-gmail-copy',
  resolveId(id){if(id===entry)return '\0historical-gmail-copy';},
  load(id){if(id==='\0historical-gmail-copy')return "import React from 'react';import {createRoot} from 'react-dom/client';import Draft from '/app/student-gmail-provider-draft.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Draft,{selection:'fixture-selection',version:'fixture-version'}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const review={recipient:'teacher@example.test',subject:'Re: Seminar',sourceSubject:'Seminar',body:'Synthetic reply.',threadId:'fixture-thread',account:'fixture-owner'};
 for(const failure of ['dropped','unavailable'])await t.test(failure,async sub=>{
  const context=await browser.newContext(),page=await context.newPage();sub.after(()=>context.close());page.setDefaultTimeout(4000);
  const calls=[],revision='fixture-revision';
  let status=0;
  await page.route('https://fixture.example.test/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/')return await route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="'+entry+'"></script>'});
   if(path===entry)return await route.fulfill({contentType:'application/javascript',body:script});
   assert.equal(path,'/api/student-workspace/gmail-provider-draft');
   const request=route.request().postDataJSON();calls.push(request);
   if(request.operation==='create'){
    if(failure==='dropped')return await route.abort('failed');
    return await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture acknowledgement unavailable'})});
   }
   assert.equal(request.operation,'status');
   const data=(++status===1)?{phase:'ready',revision,review}:status===2?{phase:'checking',canCheck:false}:{phase:'verified',revision,draftId:'seen-on-status'};
   return await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.goto('https://fixture.example.test/');
  await page.getByRole('button',{name:'Check Gmail draft status'}).click();
  const create=page.getByRole('button',{name:'Confirm and create Gmail draft'});
  await create.click();
  await page.getByRole('alert').waitFor();
  assert.equal(await create.count(),0,'the browser must not offer a second create after an ambiguous acknowledgement');
  assert.equal(await page.getByRole('button',{name:'Check original Gmail draft'}).count(),0);
  assert.equal(await page.getByText('Waiting for Gmail to confirm this draft.').count(),1);
  const refresh=page.getByRole('button',{name:'Refresh status'});
  await refresh.click();await refresh.click();
  await page.getByText('seen-on-status',{exact:true}).waitFor();
  assert.deepEqual(calls,[
   {operation:'status',version:'fixture-version',selection:'fixture-selection'},
   {operation:'create',version:'fixture-version',selection:'fixture-selection',revision},
   {operation:'status',version:'fixture-version',selection:'fixture-selection'},
   {operation:'status',version:'fixture-version',selection:'fixture-selection'}
  ]);
 });
});
