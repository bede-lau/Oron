import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';
import {studentWorkspaceScope} from '../lib/oron/student-workspace.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('students review and leave only their own workspace, clear same-scope tabs and keep shared membership unchanged',{timeout:60_000},async t=>{
 const f=studentFixture();t.after(f.close);
 const scopeA=await studentWorkspaceScope('private-owner','student-a'),scopeB=await studentWorkspaceScope('private-owner','student-b');
 const entry='/student-workspace-self-leave-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-workspace-self-leave-fixture',resolveId(id){if(id===entry)return '\0student-workspace-self-leave';},
  load(id){if(id==='\0student-workspace-self-leave')return `import React from 'react';import {createRoot} from 'react-dom/client';import Shell from '/app/student-workspace-access-shell.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Shell,{scope:window.__scope},React.createElement('p',{'data-testid':'private-child'},'Private student workspace data')));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const context=await browser.newContext(),calls=[],errors=[];t.after(()=>context.close());
 async function open(actor,scope){
  const page=await context.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(scope=>{
   window.__scope=scope;window.__leaveBroadcasts=[];
   const listener=new BroadcastChannel('oron-student-workspace-access');listener.onmessage=event=>window.__leaveBroadcasts.push(event.data);
  },scope);
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/self-access',async route=>{
   const req=route.request(),payload=req.postDataJSON(),response=await f.request(actor,'/api/student-workspace/self-access',req.method(),payload),text=await response.text();
   calls.push({actor,payload,status:response.status,text});
   await route.fulfill({status:response.status,contentType:'application/json',body:text});
  });
  await page.goto('http://localhost/');return page;
 }
 const [a,aOther,b]=await Promise.all([open('student-a',scopeA),open('student-a',scopeA),open('student-b',scopeB)]);
 for(const page of [a,aOther,b]){
  await page.getByTestId('private-child').waitFor();
  assert.equal(await page.getByRole('region',{name:'Workspace access'}).count(),1);
 }
 assert.equal(calls.length,0,'mounting the shell does not make a network request');
 await a.getByText('Workspace access',{exact:true}).click();
 const disclosureText=a.getByText(/Leaving withdraws your access/);
 await disclosureText.waitFor();
 assert.match(await disclosureText.innerText(),/Site owner can restore your access to saved work/);
 assert.match(await disclosureText.innerText(),/connections must be set up again/);
 assert.match(await disclosureText.innerText(),/Membership in shared groups remains unchanged/);
 await a.getByRole('button',{name:'Leave this workspace'}).click();
 await a.getByRole('region',{name:'Review leaving workspace'}).waitFor();
 assert.deepEqual(calls.map(x=>x.payload),[{operation:'review'}]);
 await a.getByRole('button',{name:'Cancel'}).click();
 assert.equal(await a.getByTestId('private-child').count(),1,'cancel leaves private panels mounted');
 assert.equal(calls.length,1,'cancelling the local review makes no network request');

 await a.getByRole('button',{name:'Leave this workspace'}).click();
 await a.getByRole('region',{name:'Review leaving workspace'}).waitFor();
 assert.equal(calls.length,2);
 await a.getByRole('button',{name:'Confirm leave workspace'}).click();
 await a.getByRole('heading',{name:'Workspace access ended'}).waitFor();
 assert.equal(await a.getByTestId('private-child').count(),0,'private children unmount immediately after confirmed leave');
 await aOther.getByRole('heading',{name:'Workspace access ended'}).waitFor();
 assert.deepEqual(await aOther.evaluate(()=>window.__leaveBroadcasts),[{scope:scopeA}],'same-scope tabs receive only the exact scope message');
 assert.equal(await b.getByTestId('private-child').count(),1,'another student scope ignores this leave broadcast');
 assert.equal(calls[2].actor,'student-a');assert.deepEqual(calls[2].payload,{operation:'leave',token:JSON.parse(calls[1].text).token});
 assert.equal((await f.landing('student-a')).branch,'main','the signed fixture confirms workspace access is revoked');
 assert.equal((await f.landing('student-b')).branch,'StudentShell','the other signed student remains enrolled');
 assert.deepEqual(errors,[]);
});
