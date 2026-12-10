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
 const requests=[],views=new Map(),pages=[];let nextAsk='success',releaseHeld=null,heldResponseFinished;const heldResponseDone=new Promise(resolve=>{heldResponseFinished=resolve;});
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
    const body=request.postDataJSON();requests.push({actor,body});
    if(nextAsk==='error'){nextAsk='success';return route.fulfill({status:503,contentType:'application/json',body:'{"error":"The shared group answer is temporarily unavailable."}'});}
    if(nextAsk==='held'){nextAsk='success';await new Promise(resolve=>{releaseHeld=resolve;});}
    const current=views.get(actor);
    const answer={revision:current.revision,kind:'answer',plan:{title:'Physics review',start:Date.parse('2027-05-12T16:00:00Z'),end:Date.parse('2027-05-12T17:00:00Z'),agreed:true,format:'online'},tasks:[{title:'Bring the formula sheet',status:'open',assignee:'you'}]};
    try{return await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(answer)});}catch{return;}finally{if(requests.at(-1)?.body.question==='Which session is agreed?')heldResponseFinished();}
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
 assert.match(await owner.getByRole('region',{name:'Private group answer'}).innerText(),/Visible only to you; it has not been posted to the group/);
 assert.equal(requests.some(call=>JSON.stringify(call.body).includes('private-memory-canary')),false);

 nextAsk='held';await ownerPanel.getByLabel('Your question').fill('Which session is agreed?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await ownerPanel.getByRole('button',{name:'Cancel request'}).waitFor();
 const updated=makeView('student-a','owner','revision-two');views.set('student-a',updated);
 await owner.getByRole('button',{name:'Refresh group'}).click();await ownerPanel.getByLabel('Your question').waitFor();
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'a group revision change clears the pending answer');
 if(releaseHeld){releaseHeld();releaseHeld=null;}await heldResponseDone;assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'a late response from the previous group revision is discarded');
 await ownerPanel.getByLabel('Your question').fill('What does this group plan say?');nextAsk='error';await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('alert').getByText('The shared group answer is temporarily unavailable.').waitFor();
 assert.equal(await owner.getByRole('region',{name:'Private group answer'}).count(),0,'failed reads do not produce an answer');
 assert.equal(requests[1].body.revision,'revision-one');assert.equal(requests[2].body.revision,'revision-two');
 for(const {context} of pages)await context.close();
});
