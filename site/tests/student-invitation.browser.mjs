import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('owner issues one private invite and only the right student can review and consent in Chromium',async t=>{
 const f=studentFixture();t.after(f.close);
 const owner='private-owner',student='pilot-joined',peer='pilot-peer';
 const groupOwner='group-owner';
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify([groupOwner])});
 f.allow([groupOwner]);
 const invitations='/api/student-invitations',joinPath='/api/student-workspace/invitation',chat='/api/student-workspace/chat';
 const requests=[];
 const entry='/student-invitation.js';
 const bundle=await build({
  configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{
   name:'student-invitation-fixture',
   resolveId(id){if(id===entry)return '\0student-invitation';},
   load(id){if(id==='\0student-invitation')return "import React from 'react';import {createRoot} from 'react-dom/client';import Access from '/app/oron-student-access.tsx';import Join from '/app/student/join/invitation-client.tsx';import {GroupBoard} from '/app/group-coordination/group-board.tsx';const {kind,actor,group}=document.body.dataset;const root=createRoot(document.querySelector('main'));if(kind==='group'){const initial=await(await fetch('/api/group-coordination/'+encodeURIComponent(group))).json();root.render(React.createElement(GroupBoard,{initial,actor}));}else root.render(React.createElement(kind==='owner'?Access:Join,{email:actor+'@example.test',userId:actor}));";}
  }],build:{write:false,minify:false,rollupOptions:{input:entry}},
 });
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(item=>item.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor,kind,groupId){
  const context=await browser.newContext(),page=await context.newPage();
  const origin='https://fixture.example';
  await page.route(origin+'/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(path===entry)return route.fulfill({contentType:'application/javascript',body:script});
   if(path.startsWith('/api/')){
    const data=req.method()==='POST'?req.postDataJSON():undefined;
    const response=await f.request(actor,path,req.method(),data);
    requests.push({actor,path,operation:data?.operation,status:response.status});
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
   }
   return route.fulfill({contentType:'text/html',body:'<!doctype html><body data-kind="'+kind+'" data-actor="'+actor+'" data-group="'+(groupId??'')+'"><main></main><script type="module" src="'+entry+'"></script></body>'});
  });
  const path=kind==='owner'?'/':kind==='group'?'/group-coordination/'+encodeURIComponent(groupId??''):'/student/join';
  await page.goto(origin+path);
  return page;
 }
 const [admin,learner,other]=await Promise.all([open(owner,'owner'),open(student,'join'),open(peer,'join')]);
 await admin.getByLabel('Student email address').fill(student+'@example.test');
 await admin.getByRole('button',{name:'Create invitation'}).click();
 const codeField=admin.getByRole('region',{name:'New student invitation'}).getByLabel('Invitation code');
 await codeField.waitFor();
 const code=await codeField.inputValue();
 assert.match(code,/^[a-f0-9]{48}$/);
 assert.equal(requests.filter(item=>item.path===invitations&&item.operation==='create').length,1);
 assert.equal((await f.request(student,chat)).status,404);

 await other.getByLabel('Invitation code').fill(code);
 await other.getByRole('button',{name:'Review invitation'}).click();
 await other.getByRole('alert').filter({hasText:/check the signed-in account/i}).waitFor();
 assert.equal(await other.getByRole('button',{name:'Accept and join'}).count(),0);
 await learner.getByLabel('Invitation code').fill(code);
 await learner.getByRole('button',{name:'Review invitation'}).click();
 const accept=learner.getByRole('button',{name:'Accept and join'});
 await accept.waitFor();
 assert.equal(await accept.isEnabled(),false);
 assert.equal((await f.request(student,chat)).status,404,'review is not enrollment');
 await learner.getByRole('checkbox',{name:/I am an adult/}).check();
 await accept.click();
 const enter=learner.getByRole('link',{name:'Open your student workspace'});
 await enter.waitFor();
 assert.equal(await enter.getAttribute('href'),'/');
 assert.equal(learner.url().includes(code),false);
 const workspace=await f.landing(student);
 assert.equal(workspace.props.invitedStudy,true);
 assert.equal(workspace.props.watches,true);
 assert.equal(workspace.props.groups,true,'the normal signed student landing exposes the group directory only while the preview is enabled');
 await learner.getByText(/start a public watch after reviewing its source and schedule/i).waitFor();
 const watches='/api/student-workspace/watches';
 const availableWatches=await f.request(student,watches);
 assert.equal(availableWatches.status,200);
 assert.deepEqual((await availableWatches.json()).watches,[]);
 assert.equal((await f.request(peer,watches)).status,404);
 assert.equal((await f.request(student,chat)).status,200);
 assert.equal((await f.request(peer,chat)).status,404);
 const availableTelegram=await f.request(student,'/api/student-workspace/telegram');
 assert.equal(availableTelegram.status,200);
 assert.equal((await availableTelegram.json()).status,'off');
 assert.equal((await f.request(peer,'/api/student-workspace/telegram')).status,404);

 const created=await f.request(groupOwner,'/api/group-coordination','POST',{title:'Invitation-backed study group'});
 assert.equal(created.status,201);const group=await created.json();
 const unrelated=await f.request(groupOwner,'/api/group-coordination','POST',{title:'Unrelated private group'});
 assert.equal(unrelated.status,201);const unrelatedGroup=await unrelated.json();
 const issued=await f.request(groupOwner,'/api/group-coordination/'+group.id,'POST',{operation:'invite',participant:student,revision:group.revision});
 assert.equal(issued.status,200);
 const directoryResponse=await f.request(student,'/api/group-coordination');assert.equal(directoryResponse.status,200);
 const directory=await directoryResponse.json();
 assert.deepEqual(directory.entries.map(entry=>[entry.id,entry.title,entry.access]),[[group.id,'Invitation-backed study group','invited']]);
 assert.doesNotMatch(JSON.stringify(directory),/Unrelated private group/);
 const wrongGroup=await f.request(student,'/api/group-coordination/'+unrelatedGroup.id);assert.equal(wrongGroup.status,404);

 const invitationPreview=await open(student,'group',group.id);
 const invitationRegion=invitationPreview.getByRole('region',{name:'Group invitation'});
 await invitationRegion.getByText('You’ve been invited to join this group.').waitFor();
 assert.equal(await invitationPreview.getByRole('region',{name:'Shared tasks'}).count(),0);
 assert.equal(await invitationPreview.getByRole('region',{name:'Group availability'}).count(),0);
 await invitationRegion.getByRole('button',{name:'Join group'}).click();
 await invitationPreview.getByRole('region',{name:'Group availability'}).waitFor();
 await invitationPreview.close();

 assert.equal(requests.filter(item=>item.path===joinPath&&item.operation==='accept'&&item.status===200).length,1);
 await admin.reload();
 const revoke=admin.getByRole('button',{name:'Revoke '+student});
 await revoke.waitFor();
 await revoke.locator('..').getByText(/pilot-joined@example\.test/).waitFor();
 assert.equal(await admin.getByRole('region',{name:'New student invitation'}).count(),0,'raw codes are shown only at issuance');
});
