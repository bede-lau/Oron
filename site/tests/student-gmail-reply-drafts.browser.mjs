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

test('two signed students review, cancel, reopen and save private reply drafts in Oron only',{timeout:60_000},async t=>{
 const f=googleFixture();t.after(f.close);f.enableMail();
 async function connect(actor,sub){
  const started=await f.request(actor,mailApi,'POST',{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,mailApi)).json();assert.equal(review.phase,'review');
  assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
  return (await (await f.request(actor,mailApi)).json()).version;
 }
 const versionA=await connect('student-a','fixture-a-111111'),versionB=await connect('student-b','fixture-b-222222');
 const entry='/gmail-reply-draft-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-reply-draft-fixture',resolveId(id){if(id===entry)return '\0student-reply-draft';},
  load(id){if(id==='\0student-reply-draft')return "import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-google-calendar.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Panel,{gmail:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let loseNextConfirm=false;
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{let value='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{value=text;},readText:async()=>value}});});
  await page.route('http://localhost/',async route=>{
   assert.equal((await f.landing(actor)).branch,'StudentShell');
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**'+mailApi+'*',async route=>{
   const req=route.request(),body=req.postData()?req.postDataJSON():undefined;
   const response=await f.request(actor,new URL(req.url()).pathname,req.method(),body),payload=await response.text(),data=JSON.parse(payload);
   calls.push({actor,method:req.method(),body,status:response.status,data});
   if(actor==='student-a'&&body?.operation==='confirmReplyDraft'&&loseNextConfirm){loseNextConfirm=false;await route.abort();return;}
   await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});
  });
  await page.goto('http://localhost/');
  return {context,page};
 }
 const [{context:contextA,page:a},{context:contextB,page:b}]=await Promise.all([open('student-a'),open('student-b')]);
 t.after(()=>{void contextA.close();void contextB.close();});
 const panel=p=>p.getByRole('region',{name:'Student Gmail Inbox'}),read=p=>panel(p).getByRole('button',{name:'Read Inbox headers'});
 await panel(a).waitFor();await a.waitForTimeout(100);
 assert.equal(await read(a).count(),1,JSON.stringify({text:await a.locator('body').innerText(),calls}));
 await read(a).click();await read(b).click();
 const row=(p,subject)=>panel(p).locator('li').filter({hasText:subject}).first();
 await row(a,'Review <b>notes</b>').waitFor();await row(b,'Review <b>notes</b>').waitFor();
 assert.equal(await a.getByText('private snippet excluded',{exact:true}).count(),0);
 assert.equal(await a.getByText('private body excluded',{exact:true}).count(),0);
 assert.equal(await row(a,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).count(),1);
 assert.equal(await row(b,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).count(),1);
 const sourceA=await f.request('student-a',mailApi,'POST',{operation:'read',version:versionA,mode:'recent'}),sourceB=await f.request('student-b',mailApi,'POST',{operation:'read',version:versionB,mode:'recent'});
 const selectionA=(await sourceA.json()).headers[0].draftSelection,selectionB=(await sourceB.json()).headers[0].draftSelection;
 assert.notEqual(selectionA,selectionB);

 await row(a,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).click();
 const draft=row(a,'Review <b>notes</b>').getByRole('region',{name:'Private Gmail reply draft'});
 const editor=draft.getByLabel('Edit your reply draft');await editor.waitFor();
 const text='Thanks for checking.\n\nI can bring the revised notes.';
 await editor.fill(text);await draft.getByRole('button',{name:'Copy reply text'}).click();
 assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),text);
 assert.equal((await f.request('student-a',mailApi,'POST',{operation:'openReplyDraft',version:versionA,selection:selectionA})).status,200);
 const review=draft.getByRole('button',{name:'Review private reply'});await review.click();
 await draft.getByLabel('Reviewed reply text').waitFor();
 assert.equal(await draft.getByText('fixture-a-111111@example.test',{exact:true}).count(),1,JSON.stringify({text:await draft.innerText(),review:calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='reviewReplyDraft').at(-1)}));
 assert.equal(await draft.locator('bdi').nth(1).innerText(),'Re: Review <b>notes</b>');
 assert.equal(await draft.getByLabel('Reviewed reply text').innerText(),text);
 assert.match(await draft.innerText(),/source only/);assert.match(await draft.innerText(),/will not send or write anything to Gmail/);
 assert.equal(await editor.isDisabled(),true);
 const reviewedToken=calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='reviewReplyDraft').at(-1).data.token;
 await draft.getByRole('button',{name:'Edit reply draft'}).click();
 await draft.getByRole('button',{name:'Review private reply'}).waitFor();
 assert.equal((await f.request('student-a',mailApi,'POST',{operation:'confirmReplyDraft',version:versionA,token:reviewedToken,confirmed:true})).status,409,'Edit retires its prior review token before returning to the editor');
 assert.equal(await editor.inputValue(),text);

 await draft.getByRole('button',{name:'Review private reply'}).click();
 await draft.getByRole('button',{name:'Edit reply draft'}).click();await editor.fill('A replacement stays private.');
 await draft.getByRole('button',{name:'Review private reply'}).click();
 const pendingBody=await draft.getByLabel('Reviewed reply text').innerText();assert.equal(pendingBody,'A replacement stays private.');
 await draft.getByRole('button',{name:'Cancel edit'}).click();
 await draft.waitFor({state:'detached'});
 assert.match(await row(a,'Review <b>notes</b>').innerText(),/No reply draft was saved/);
 await row(a,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).click();
 const reopened=row(a,'Review <b>notes</b>').getByRole('region',{name:'Private Gmail reply draft'});await reopened.getByLabel('Edit your reply draft').waitFor();
 assert.equal(await reopened.getByLabel('Edit your reply draft').inputValue(),'');
 await reopened.getByLabel('Edit your reply draft').fill(text);
 await reopened.getByRole('button',{name:'Review private reply'}).click();
 loseNextConfirm=true;await reopened.getByRole('button',{name:'Save private reply draft'}).click();
 await reopened.getByRole('alert').filter({hasText:/fetch|network|request|failed/i}).waitFor();
 assert.equal(await reopened.getByRole('button',{name:'Save private reply draft'}).count(),1,'lost acknowledgement leaves the exact review available for retry');
 await reopened.getByRole('button',{name:'Save private reply draft'}).click();await row(a,'Review <b>notes</b>').getByText('Private reply draft saved in Oron. Nothing was sent to Gmail.',{exact:true}).waitFor();
 await row(b,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).click();
 const draftB=row(b,'Review <b>notes</b>').getByRole('region',{name:'Private Gmail reply draft'});await draftB.getByLabel('Edit your reply draft').waitFor();
 assert.equal(await draftB.getByLabel('Edit your reply draft').inputValue(),'');
 assert.equal(await b.getByText(text,{exact:true}).count(),0);
 await row(a,'Review <b>notes</b>').getByRole('button',{name:'Open private reply draft'}).click();
 const reopenedA=row(a,'Review <b>notes</b>').getByRole('region',{name:'Private Gmail reply draft'});await reopenedA.getByLabel('Edit your reply draft').waitFor();
 assert.equal(await reopenedA.getByLabel('Edit your reply draft').inputValue(),text);
 await reopenedA.getByRole('button',{name:'Cancel edit'}).click();

 // Disconnect from a second signed-in tab and verify the first tab forgets its loaded private draft.
 const disconnectPage=await contextA.newPage();disconnectPage.setDefaultTimeout(6000);await disconnectPage.addInitScript(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{},readText:async()=>''}});});
  await disconnectPage.route('http://localhost/',async route=>{assert.equal((await f.landing('student-a')).branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});});
 await disconnectPage.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
 await disconnectPage.route('**'+mailApi+'*',async route=>{const req=route.request(),response=await f.request('student-a',new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()}).catch(()=>{});});
  await disconnectPage.goto('http://localhost/');
 const side=panel(disconnectPage);await side.getByRole('button',{name:'Disconnect from this workspace'}).click();await side.getByRole('button',{name:'Confirm disconnect'}).click();
 await a.getByRole('region',{name:'Student Gmail Inbox'}).getByRole('button',{name:'Choose a Google account'}).waitFor();
 assert.equal(await a.getByText(text,{exact:true}).count(),0);
 assert.ok(calls.every(x=>!['reply','send','insert','update'].includes(String(x.body?.operation).toLowerCase())));
 assert.ok(f.mailCalls.every(url=>url.includes('format=metadata')||url.includes('/messages?labelIds=')));
 assert.deepEqual(errors,[]);await disconnectPage.close();
});
