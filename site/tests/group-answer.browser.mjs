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

test('group questions stay private until reviewed sharing publishes only selected facts to the current group',async t=>{
 const entry='/group-answer-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'group-answer-entry',resolveId(id){if(id===entry)return '\0group-answer-entry';},load(id){if(id==='\0group-answer-entry')return `import React from 'react';import{createRoot}from'react-dom/client';import{GroupBoard}from'/app/group-coordination/group-board.tsx';const actor=document.body.dataset.actor;const initial=await(await fetch('/api/group-coordination/${groupId}')).json();createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const output=Array.isArray(bundle)?bundle[0].output:bundle.output,script=output.find(x=>x.type==='chunk'&&x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const requests=[],shareRequests=[],views=new Map(),pages=[];
 let nextAsk, nextShare, sharedAnswerState=null;
 function holdNextAnswer(){
  const started=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
  nextAsk={started,release,finished};t.after(release.resolve);
  return {started:started.promise,release:release.resolve,finished:finished.promise};
 }
 function holdNextShare(){
  const started=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers();
  nextShare={started,release,finished};t.after(release.resolve);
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
    const current=views.get(actor);
    if(!current)return route.fulfill({status:404,contentType:'application/json',body:'{"error":"Group unavailable"}'});
    const answer=sharedAnswerState?{...sharedAnswerState,tasks:sharedAnswerState.tasks.map(task=>({...task,assignee:task.owner===actor?'you':task.owner==='student-a'?'owner':'member'}))}:null;
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(answer?{...current,sharedAnswer:answer}:current)});
   }
   if(url.pathname===`/api/group-coordination/${groupId}/ask`&&request.method()==='POST'){
    const body=request.postDataJSON(),mode=nextAsk;
    requests.push({actor,body});nextAsk=undefined;
    if(mode==='error')return route.fulfill({status:503,contentType:'application/json',body:'{"error":"The shared group answer is temporarily unavailable."}'});
    const current=views.get(actor);
    const answer={revision:current.revision,kind:'answer',plan:{title:'Physics review',start:Date.parse('2027-05-12T16:00:00Z'),end:Date.parse('2027-05-12T17:00:00Z'),agreed:true,format:'online'},tasks:[{title:'Bring the formula sheet',status:'open',assignee:'you'}],shareToken:'signed-share-token'};
    try{
     if(mode){mode.started.resolve();await mode.release.promise;}
     await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(answer)});
    }catch(error){if(!mode)throw error;}finally{mode?.finished.resolve();}
    return;
   }
   if(url.pathname===`/api/group-coordination/${groupId}/share-answer`&&request.method()==='POST'){
    const body=request.postDataJSON();shareRequests.push({actor,body});const mode=nextShare;nextShare=undefined;
    if(mode&&typeof mode==='object'){mode.started.resolve();try{await mode.release.promise;}finally{mode.finished.resolve();}}
    if(mode==='error')return route.fulfill({status:503,contentType:'application/json',body:'{"error":"The group answer could not be shared right now."}'});
    if(mode==='stale')return route.fulfill({status:409,contentType:'application/json',body:'{"error":"The group changed before sharing."}'});
    if(actor!=='student-a'||body.token!=='signed-share-token'||body.approved!==true)return route.fulfill({status:400,contentType:'application/json',body:'{"error":"Invalid review."}'});
    const revision=`shared-revision-${shareRequests.length}`;
    for(const view of views.values())view.revision=revision;
    sharedAnswerState={id:`shared-answer-${shareRequests.length}`,createdAt:Date.now(),revision,plan:{title:'Physics review',start:Date.parse('2027-05-12T16:00:00Z'),end:Date.parse('2027-05-12T17:00:00Z'),agreed:true,format:'online'},tasks:[{title:'Bring the formula sheet',status:'open',owner:'student-a'}]};
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({id:sharedAnswerState.id,revision:sharedAnswerState.revision})});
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
 await ownerPanel.getByRole('button',{name:'Review sharing'}).click();
 const shareReview=ownerPanel.getByRole('region',{name:'Review group answer sharing'});
 await shareReview.getByText('Current group members can see these facts until this meeting ends or the board changes.',{exact:true}).waitFor();
 await shareReview.getByText(/Bring the formula sheet/).waitFor();
 assert.equal(shareRequests.length,0,'opening review sends no share request');
 await shareReview.getByRole('button',{name:'Cancel sharing review'}).click();
 assert.equal(shareRequests.length,0,'cancel has no share side effect');
 await ownerPanel.getByRole('button',{name:'Review sharing'}).click();
 const pendingShare=holdNextShare();
 await ownerPanel.getByRole('region',{name:'Review group answer sharing'}).getByRole('button',{name:'Share with current group members'}).click();
 await pendingShare.started;
 assert.equal(await ownerPanel.getByLabel('Your question').isDisabled(),true,'question edits are disabled during confirmation');
 assert.equal(await ownerPanel.getByRole('button',{name:'Ask privately'}).isDisabled(),true,'a second ask is disabled during confirmation');
 pendingShare.release();await pendingShare.finished;
 await owner.getByRole('status').getByText('Shared with current group members.').waitFor();
 assert.deepEqual(shareRequests[0],{actor:'student-a',body:{token:'signed-share-token',approved:true}});
 await peer.getByRole('button',{name:'Refresh group'}).click();
 const peerCard=peer.getByRole('region',{name:'Shared group answer'});
 await peerCard.getByText(/Bring the formula sheet/).waitFor();
 await peerCard.getByText('Assigned to the group owner').waitFor();
 assert.equal(await peerCard.getByText('What should I bring?').count(),0,'the original question is not included on the shared board');
 assert.equal(await peer.getByRole('region',{name:'Private group answer'}).count(),0,'publishing does not expose the requester’s private panel to the peer');

 await ownerPanel.getByLabel('Your question').fill('Which session is agreed?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('region',{name:'Private group answer'}).getByText(/Bring the formula sheet/).waitFor();
 await ownerPanel.getByRole('button',{name:'Review sharing'}).click();
 await ownerPanel.getByRole('region',{name:'Review group answer sharing'}).getByText(/replaces the group’s current shared answer/).waitFor();
 await ownerPanel.getByRole('button',{name:'Cancel sharing review'}).click();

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
 await ownerPanel.getByLabel('Your question').fill('Can I share this fact?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('region',{name:'Private group answer'}).getByText(/Bring the formula sheet/).waitFor();
 await ownerPanel.getByRole('button',{name:'Review sharing'}).click();nextShare='error';
 await ownerPanel.getByRole('region',{name:'Review group answer sharing'}).getByRole('button',{name:'Share with current group members'}).click();
 await owner.getByRole('alert').getByText('The group answer could not be shared right now.').waitFor();
 await ownerPanel.getByRole('region',{name:'Review group answer sharing'}).getByRole('button',{name:'Share with current group members'}).click();
 await owner.getByRole('status').getByText('Shared with current group members.').waitFor();
 assert.deepEqual(shareRequests.slice(-2).map(call=>call.body),[{token:'signed-share-token',approved:true},{token:'signed-share-token',approved:true}],'retry after a lost/failed response reuses the same review token');
 await ownerPanel.getByLabel('Your question').fill('Can this become stale?');await ownerPanel.getByRole('button',{name:'Ask privately'}).click();
 await owner.getByRole('region',{name:'Private group answer'}).getByText(/Bring the formula sheet/).waitFor();
 await ownerPanel.getByRole('button',{name:'Review sharing'}).click();nextShare='stale';
 await ownerPanel.getByRole('region',{name:'Review group answer sharing'}).getByRole('button',{name:'Share with current group members'}).click();
 await owner.getByRole('alert').getByText('The group changed before sharing.').waitFor();
 await ownerPanel.getByRole('button',{name:'Cancel sharing review'}).click();
 assert.deepEqual(requests.map(call=>call.body.revision),['revision-one','shared-revision-1','shared-revision-1','revision-two','revision-two','revision-two','shared-revision-3']);
 const peerPanel=peer.getByRole('region',{name:'Ask this group'});
 const revokedAnswer=holdNextAnswer();
 await peerCard.getByText(/Bring the formula sheet/).waitFor();
 await peerPanel.getByLabel('Your question').fill('What does the latest plan say?');
 await peerPanel.getByRole('button',{name:'Ask privately'}).click();
 await revokedAnswer.started;
 views.delete('student-b');
 await peer.getByRole('button',{name:'Refresh group'}).click();
 await peer.getByRole('alert').getByText('This group or invitation is no longer available to this account.').waitFor();
 revokedAnswer.release();await revokedAnswer.finished;
 assert.equal(await peerCard.count(),0,'membership loss removes the already visible shared card');
 assert.equal(await peerPanel.count(),0,'membership loss removes the question panel');
 assert.equal(await peer.getByRole('region',{name:'Private group answer'}).count(),0,'a late answer cannot restore content after membership loss');
 for(const {context} of pages)await context.close();
});
