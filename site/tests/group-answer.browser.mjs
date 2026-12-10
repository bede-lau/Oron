import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

const groupId='11111111-1111-4111-8111-111111111111';
const makeView=(actor,access='owner',revision='revision-one')=>({
 id:groupId,title:'Physics study group',revision,access,
 ...(access==='invited'?{expiresAt:Date.now()+60_000}:{}),
 ...(access==='invited'?{}:{members:[{actor,state:'joined'}],tasks:[],overlap:[],noticesEnabled:false,telegramEligible:false,telegramEnabled:false,notices:[],plan:null}),
});

test('group questions stay private, use the current revision, and discard stale or failed answers',async t=>{
 const entry='/group-answer-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'group-answer-entry',resolveId(id){if(id===entry)return '\0group-answer-entry';},load(id){if(id==='\0group-answer-entry')return `import React from 'react';import{createRoot}from'react-dom/client';import{GroupBoard}from'/app/group-coordination/group-board.tsx';const actor=document.body.dataset.actor;const initial=await(await fetch('/api/group-coordination/${groupId}')).json();createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const output=Array.isArray(bundle)?bundle[0].output:bundle.output,script=output.find(x=>x.type==='chunk'&&x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const requests=[],views=new Map(),pages=[];
 let nextAsk;
 function holdNextAnswer(){
  const started=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
  nextAsk={started,release,finished};t.after(release.resolve);
  return {started:started.promise,release:release.resolve,finished:finished.promise};
 }
 async function open(actor,access='owner'){
  const context=await browser.newContext(),page=await context.newPage();pages.push({context,page});page.setDefaultTimeout(7000);
  const view=makeView(actor,access);views.set(actor,view);
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname==='/group-test')return route.fulfill({contentType:'text/html',body:`<!doctype html><main id="root"></main><body data-actor="${actor}"></body><script type="module" src="${entry}"></script>`});
   if(url.pathname===entry)return route.fulfill({contentType:'application/javascript',body:script});
   if(url.pathname===`/api/group-coordination/${groupId}`&&request.method()==='GET'){
    const current=views.get(actor);return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(current)});
   }
   if(url.pathname===`/api/group-coordination/${groupId}/ask`&&request.method()==='POST'){
    const body=request.postDataJSON(),mode=nextAsk;
    requests.push({actor,body});nextAsk=undefined;
    if(mode==='error')return route.fulfill({status:503,contentType:'application/json',body:'{"error":"The shared group answer is temporarily unavailable."}'});
    const current=views.get(actor);
    const answer={revision:current.revision,kind:'answer',plan:{title:'Physics review',start:Date.parse('2027-05-12T16:00:00Z'),end:Date.parse('2027-05-12T17:00:00Z'),agreed:true,format:'online'},tasks:[{title:'Bring the formula sheet',status:'open',assignee:'you'}]};
    try{
     if(mode){mode.started.resolve();await mode.release.promise;}
     await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(answer)});
    }catch(error){if(!mode)throw error;}finally{mode?.finished.resolve();}
    return;
   }
   return route.fulfill({status:404,contentType:'application/json',body:'{"error":"Not found"}'});
  });
  await page.goto('http://group.example.test/group-test');
  await page.getByRole('heading',{name:'Physics study group'}).waitFor();
  return page;
 }
 const owner=await open('student-a'),peer=await open('student-b','member'),invitee=await open('student-c','invited');
 assert.equal(await invitee.getByRole('region',{name:'Ask this group'}).count(),0,'pending invitees cannot ask before joining');
 const ownerPanel=owner.getByRole('region',{name:'Ask this group'});
 await ownerPanel.getByLabel('Your question').fill('What should I bring?');
 await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('region',{name:'Private group answer'}).getByText(/Bring the formula sheet/).waitFor();
 assert.deepEqual(requests[0],{actor:'student-a',body:{revision:'revision-one',question:'What should I bring?'}});
 assert.equal(await peer.getByRole('region',{name:'Private group answer'}).count(),0,'the other member’s browser does not receive this answer');
 await ownerPanel.getByText('Uses this group’s shared plan and tasks. Only you see the answer.',{exact:true}).waitFor();
 assert.equal(requests.some(call=>JSON.stringify(call.body).includes('private-memory-canary')),false);

 const held=holdNextAnswer();
 await ownerPanel.getByLabel('Your question').fill('Which session is agreed?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await held.started;
 const updated=makeView('student-a','owner','revision-two');views.set('student-a',updated);
 await owner.getByRole('button',{name:'Refresh group'}).click();await ownerPanel.getByLabel('Your question').waitFor();
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'a group revision change clears the pending answer');
 held.release();await held.finished;
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'a late response from the previous group revision is discarded');
 const cancelled=holdNextAnswer();
 await ownerPanel.getByLabel('Your question').fill('What is our study plan?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await cancelled.started;
 await ownerPanel.getByRole('button',{name:'Cancel request'}).click();
 cancelled.release();await cancelled.finished;
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'cancel discards the held response');
 await ownerPanel.getByLabel('Your question').fill('What does this group plan say?');nextAsk='error';await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('alert').getByText('The shared group answer is temporarily unavailable.').waitFor();
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'failed reads do not produce an answer');
 assert.deepEqual(requests.map(call=>call.body.revision),['revision-one','revision-one','revision-two','revision-two']);
 for(const {context} of pages)await context.close();
});
