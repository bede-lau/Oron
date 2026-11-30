import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two signed students create, edit, cancel and save isolated assisted Gmail reply drafts',{timeout:60_000},async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();
 Object.assign(f.config,{STUDENT_GMAIL_DRAFT_MODEL:'gpt-6.1-terra',OPENAI_API_KEY:'fixture-openai-draft-key'});
 const modelRequests=[],slowRequests=new Map();
 const fixtureFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.href==='https://api.openai.com/v1/responses'){
   const payload=JSON.parse(String(init?.body));modelRequests.push(payload);
   const spec=JSON.parse(payload.input);
   const slow=slowRequests.get(spec.instructions);if(slow){slow.start();return await slow.response;}
   const text=spec.instructions==='Confirm Wednesday and thank them.'?'Thanks for the notes.':'A separate reply suggestion.';
   return Response.json({id:'fixture-draft',status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
  }
  return fixtureFetch(input,init);
 };

 async function connect(actor,sub){
  const start=await f.request(actor,mailApi,'POST',{operation:'start'});assert.equal(start.status,200);
  const auth=new URL((await start.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,mailApi)).json();assert.equal(review.phase,'review');
  assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
  return (await (await f.request(actor,mailApi)).json()).version;
 }
 function hold(instructions){
  let startResolve,responseResolve;const started=new Promise(resolve=>{startResolve=resolve;}),response=new Promise(resolve=>{responseResolve=resolve;});
  const pending={started,response,start:()=>startResolve(),release:()=>responseResolve(Response.json({id:'fixture-late',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'LATE RESULT'}]}]}))};
  slowRequests.set(instructions,pending);return pending;
 }
 const versionA=await connect('student-a','fixture-a-111111');
 const versionB=await connect('student-b','fixture-b-222222');
 async function headers(actor,version){return (await f.request(actor,mailApi,'POST',{operation:'read',mode:'recent',version})).json().then(x=>x.headers);}
 const headersA=await headers('student-a',versionA),headersB=await headers('student-b',versionB);
 const selectionA=headersA[0].draftSelection,secondSelectionA=headersA[1].draftSelection,selectionB=headersB[0].draftSelection;
 assert.notEqual(selectionA,selectionB);
 const entry='/gmail-assisted-draft-ui.js';
 const built=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-assisted-draft-fixture',resolveId(id){if(id===entry)return '\0student-assisted-draft';},
  load(id){if(id==='\0student-assisted-draft')return "import React from 'react';import {createRoot} from 'react-dom/client';import {GmailReplyDraft} from '/app/student-gmail-reply-draft.tsx';const root=createRoot(document.querySelector('#root'));window.renderDraft=(selection,version)=>root.render(React.createElement(GmailReplyDraft,{selection,version,key:selection}));window.renderDraft(window.__selection,window.__version);";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(built)?built[0]:built).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const calls=[],errors=[];
 async function open(actor,selection,version){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({selection,version})=>{window.__selection=selection;window.__version=version;}, {selection,version});
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**'+mailApi+'*',async route=>{
   const req=route.request(),body=req.postData()?req.postDataJSON():undefined;
   const response=await f.request(actor,new URL(req.url()).pathname,req.method(),body),payload=await response.text();
   calls.push({actor,body,status:response.status,payload});
   await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});
  });
  await page.goto('http://localhost/');return {context,page};
 }
 const a=await open('student-a',selectionA,versionA),b=await open('student-b',selectionB,versionB);
 t.after(()=>{void a.context.close();void b.context.close();});
 const panel=p=>p.getByRole('region',{name:'Private Gmail reply draft'});
 const openDraft=p=>p.getByRole('button',{name:'Open private reply draft'});
 await openDraft(a.page).click();
 const draftA=panel(a.page);await draftA.getByLabel('Reply suggestion instructions').waitFor();
 assert.match(await draftA.innerText(),/Only the instructions and optional excerpt you enter here are sent to OpenAI/);
 assert.equal(modelRequests.length,0,'nothing is sent to the model before the student clicks Generate');
 await draftA.getByLabel('Reply suggestion instructions').fill('Confirm Wednesday and thank them.');
 await draftA.getByLabel('Optional reply suggestion context').fill('The invitation offers Wednesday or Thursday.');
 await draftA.getByRole('button',{name:'Generate reply suggestion'}).click();
 const suggestion=draftA.getByLabel('Edit generated reply suggestion');await suggestion.waitFor();
 assert.equal(await suggestion.inputValue(),'Thanks for the notes.');
 assert.equal(await draftA.getByLabel('Edit your reply draft').inputValue(),'','generation stays separate from the existing reply editor');
 const modelInput=JSON.stringify(modelRequests.at(-1));
 assert.match(modelInput,/Confirm Wednesday and thank them\./);assert.match(modelInput,/The invitation offers Wednesday or Thursday\./);
 assert.doesNotMatch(modelInput,/fixture-a-111111|Review <b>notes<\/b>|private snippet excluded|private body excluded/);
 const submitted=calls.findLast(x=>x.actor==='student-a'&&x.body?.operation==='suggestReplyDraft');
 assert.deepEqual(Object.keys(submitted.body).sort(),['consent','context','instructions','operation','selection','version']);
 assert.equal(submitted.body.consent,'generate');assert.equal(submitted.body.selection,selectionA);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-gmail-reply-draft'").get().n,0,'generation does not persist a draft');

 await suggestion.fill('Thanks, Wednesday works for me.');
 await draftA.getByRole('button',{name:'Use suggestion in reply draft'}).click();
 const exact='Thanks, Wednesday works for me.';
 assert.equal(await draftA.getByLabel('Edit your reply draft').inputValue(),exact);
 assert.equal(await draftA.getByLabel('Edit generated reply suggestion').count(),0);
 await draftA.getByRole('button',{name:'Review private reply'}).click();
 assert.equal(await draftA.getByLabel('Reviewed reply text').innerText(),exact);
 await draftA.getByRole('button',{name:'Save private reply draft'}).click();
 await a.page.getByRole('status').filter({hasText:'Private reply draft saved in Oron'}).waitFor();
 const persisted=await f.request('student-a',mailApi,'POST',{operation:'openReplyDraft',version:versionA,selection:selectionA});assert.equal((await persisted.json()).body,exact);
 assert.equal((await (await f.request('student-b',mailApi,'POST',{operation:'openReplyDraft',version:versionB,selection:selectionB})).json()).body,null);

 await openDraft(b.page).click();
 const draftB=panel(b.page);await draftB.getByLabel('Reply suggestion instructions').waitFor();
 await draftB.getByLabel('Reply suggestion instructions').fill('context will change while the request is pending');
 const contextInstruction='context will change while the request is pending',contextPending=hold(contextInstruction);
 await draftB.getByRole('button',{name:'Generate reply suggestion'}).click();
 await contextPending.started;
 await draftB.getByLabel('Optional reply suggestion context').fill('New context after starting the request.');
 assert.match(await draftB.getByRole('status').innerText(),/Inputs changed/);
 contextPending.release();await b.page.waitForTimeout(50);
 assert.equal(await draftB.getByLabel('Edit generated reply suggestion').count(),0,'late response after context change is ignored');
 assert.equal(await draftB.getByLabel('Edit your reply draft').inputValue(),'');
 assert.equal(await b.page.getByText(exact,{exact:true}).count(),0,'student A draft is isolated from student B');

 await a.page.evaluate(({selection,version})=>window.renderDraft(selection,version),{selection:secondSelectionA,version:versionA});
 await openDraft(a.page).click();
 const secondDraft=panel(a.page);await secondDraft.getByLabel('Reply suggestion instructions').waitFor();
 await secondDraft.getByLabel('Reply suggestion instructions').fill('late response after closing the editor');
 const closeInstruction='late response after closing the editor',closePending=hold(closeInstruction);
 await secondDraft.getByRole('button',{name:'Generate reply suggestion'}).click();
 await closePending.started;
 await secondDraft.getByRole('button',{name:'Cancel edit'}).click();
 await openDraft(a.page).waitFor();
 closePending.release();await a.page.waitForTimeout(50);
 await openDraft(a.page).click();
 const reopened=panel(a.page);await reopened.getByLabel('Reply suggestion instructions').waitFor();
 assert.equal(await reopened.getByLabel('Reply suggestion instructions').inputValue(),'','closing clears supplied context and instructions');
 assert.equal(await reopened.getByLabel('Edit generated reply suggestion').count(),0,'late response after closing does not reappear');
 assert.equal(await reopened.getByLabel('Edit your reply draft').inputValue(),'','another selected message has its own draft');
 assert.deepEqual(errors,[]);
});
