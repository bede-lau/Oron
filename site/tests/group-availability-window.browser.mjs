import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {groupPlanFixture} from './group-plan-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

const range=window=>`${new Date(window.start).toISOString().slice(0,16).replace('T',' ')} to ${new Date(window.end).toISOString().slice(0,16).replace('T',' ')} UTC`;

test('a member withdraws one exact window while preserving other windows and plan votes',async t=>{
 const f=groupPlanFixture();t.after(f.close);let groupId='';
 const act=async(actor,input)=>{
  const current=await (await f.request(actor,groupId)).json();
  return f.request(actor,groupId,{...input,revision:current.revision});
 };
 const created=await (await f.request('sam','',{title:'Availability test'})).json();groupId=created.id;
 await act('sam',{operation:'invite',participant:'mira'});await act('mira',{operation:'join'});
 const base=Math.ceil((Date.now()+86_400_000)/60_000)*60_000;
 const firstPart={start:base,end:base+3_600_000},firstPartTwo={start:base+3_600_000,end:base+7_200_000};
 const first={start:base,end:base+7_200_000};
 const second={start:base+10_800_000,end:base+14_400_000};
 const third={start:base+18_000_000,end:base+21_600_000};
 const fourth={start:base+25_200_000,end:base+28_800_000};
 for(const actor of ['sam','mira'])for(const window of [firstPart,firstPartTwo,second,third]){
  assert.equal((await act(actor,{operation:'share-availability',...window})).status,200);
 }
 const proposed=await act('sam',{operation:'propose-plan',title:'Study session',start:first.start+900_000,end:first.start+2_700_000});
 const planId=(await proposed.json()).plan.id;
 await act('sam',{operation:'accept-plan',planId});await act('mira',{operation:'accept-plan',planId});
 const initial=await (await f.request('sam',groupId)).json();
 const entry='/availability-window-entry.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'availability-window-board-fixture',resolveId(id){if(id===entry)return '\0availability-window-entry';},
  load(id){if(id==='\0availability-window-entry')return `import React from 'react';import {createRoot} from 'react-dom/client';import {GroupBoard} from '/app/group-coordination/group-board.tsx';const initial=${JSON.stringify(initial)};createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor:'sam'}));`;},
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const output=Array.isArray(bundle)?bundle[0].output:bundle.output;
 const script=output.find(chunk=>chunk.type==='chunk'&&chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],writes=[];
 const context=await browser.newContext();t.after(()=>context.close());const page=await context.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/group-test',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body><div id="root"></div><script type="module" src="${entry}"></script></body>`}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/group-coordination/*',async route=>{
  const request=route.request(),url=new URL(request.url()),body=request.method()==='POST'?request.postDataJSON():undefined;
  if(body)writes.push(body);
  const response=await f.request('sam',url.pathname.split('/').pop(),body);
  await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
 });
 await page.goto('http://group.example.test/group-test');
 const availability=page.getByRole('region',{name:'Group availability'});
 const firstButton=availability.getByRole('button',{name:`Withdraw availability window ${range(first)}`,exact:true});
 const secondButton=availability.getByRole('button',{name:`Withdraw availability window ${range(second)}`,exact:true});
 const plan=page.getByRole('region',{name:'Group plan'});
 await firstButton.waitFor();await secondButton.waitFor();
 await availability.getByText('The current plan uses this window. Withdrawing it will also remove the plan and its votes.').waitFor();
 assert.equal(await availability.getByText('The current plan uses this window. Withdrawing it will also remove the plan and its votes.').count(),1);
 assert.match(await firstButton.getAttribute('aria-label'),/UTC$/);
 const boardRevision=initial.revision;
 await secondButton.click();
 await plan.getByText('Everyone accepted.').waitFor();
 assert.deepEqual(writes.at(-1),{operation:'withdraw-availability-window',revision:boardRevision,start:second.start,end:second.end});
 let current=await (await f.request('sam',groupId)).json();
 assert.equal(current.plan.id,planId);assert.equal(current.plan.agreed,true);
 assert.deepEqual(current.members.find(member=>member.actor==='sam').availability,[first,third]);

 await act('mira',{operation:'share-availability',...fourth});
 const beforeStale= writes.length;
 await availability.getByRole('button',{name:`Withdraw availability window ${range(first)}`,exact:true}).click();
 await page.getByRole('alert').filter({hasText:'Current windows are refreshed'}).waitFor();
 await availability.getByText(range(fourth)).waitFor();
 assert.equal(writes.length,beforeStale+1,'a stale interval is submitted once and never retried against a different window');
 assert.equal(writes.at(-1).start,first.start);assert.equal(writes.at(-1).end,first.end);
 current=await (await f.request('sam',groupId)).json();
 assert.deepEqual(current.members.find(member=>member.actor==='sam').availability,[first,third]);
 assert.equal(current.plan.id,planId);assert.equal(current.plan.agreed,true);

 await availability.getByRole('button',{name:`Withdraw availability window ${range(first)}`,exact:true}).click();
 await plan.getByLabel('Plan title').waitFor();
 assert.deepEqual(writes.at(-1).start,first.start);assert.deepEqual(writes.at(-1).end,first.end);
 current=await (await f.request('sam',groupId)).json();
 assert.equal(current.plan,null);assert.deepEqual(current.members.find(member=>member.actor==='sam').availability,[third]);
 assert.deepEqual(current.members.find(member=>member.actor==='mira').availability,[first,second,third,fourth]);
 await availability.getByRole('button',{name:'Withdraw my availability'}).waitFor();
 assert.deepEqual(errors,[]);
});
