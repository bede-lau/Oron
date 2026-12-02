import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('students review the exact Lemmy.World community and see only their verified local posts', {timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const entry='/lemmy-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'lemmy-watch-fixture',resolveId(id){if(id===entry)return '\0lemmy-watch';},load(id){if(id==='\0lemmy-watch')return `import React from 'react';import {createRoot} from 'react-dom/client';import Watches from '/app/student-public-watches.tsx';createRoot(document.getElementById('root')).render(React.createElement(Watches,{telegram:true}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 let now=Date.parse('2026-12-02T12:00:00Z'),communityReads=0,postReads=0,unavailable=false,posts=[];
 const community={id:2478,name:'technology',title:'Technology',actor_id:'https://lemmy.world/c/technology',local:true,visibility:'Public',deleted:false,removed:false,hidden:false,nsfw:false};
 const priorFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url==='https://lemmy.world/api/v3/community?name=technology'){
   communityReads++;assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(init?.headers?.Accept,'application/json');
   return unavailable?new Response('unavailable',{status:503,headers:{'content-type':'text/plain'}}):Response.json({community_view:{community}});
  }
  if(url==='https://lemmy.world/api/v3/post/list?community_id=2478&type_=Local&sort=New&limit=20'){
   postReads++;assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(init?.headers?.Accept,'application/json');
   return Response.json({posts:posts.map(post=>({post:{...post,community_id:2478,local:true,deleted:false,removed:false,nsfw:false},community}))});
  }
  return priorFetch(input,init);
 };
 t.after(()=>{globalThis.fetch=priorFetch;});t.mock.method(Date,'now',()=>now);
 const requests=[];
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(8_000);
  await page.route('https://student.example.test/',async route=>{
   assert.equal((await f.landing(actor)).props.watches,true);
   await route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async route=>{
   const request=route.request(),url=new URL(request.url()),input=request.postData()?request.postDataJSON():undefined;
   requests.push({actor,path:url.pathname,input});
   const response=await f.request(actor,url.pathname,request.method(),input);
   await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await a.getByLabel('Watch source').selectOption('lemmy-community');
 assert.equal(communityReads,0);assert.equal(postReads,0,'selecting the source makes no provider read');
 await a.getByLabel('Public Lemmy.World community URL').fill('https://lemmy.world/c/technology');
 await a.getByLabel('Check frequency').selectOption('6');
 await a.getByRole('button',{name:'Review Lemmy.World community watch'}).click();
 const review=a.getByRole('region',{name:'Review Lemmy.World community watch'});
 await review.getByText('Technology',{exact:true}).waitFor();
 const source=review.getByRole('link',{name:'https://lemmy.world/c/technology'});
 assert.equal(await source.getAttribute('href'),'https://lemmy.world/c/technology');
 await review.getByText(/Checks the latest 20 posts returned for this community/).waitFor();
 const reviewRequest=requests.find(request=>request.actor==='student-a'&&request.path==='/api/student-workspace/watches'&&request.input?.operation==='review');
 assert.deepEqual(reviewRequest?.input,{operation:'review',source:'lemmy-community',url:'https://lemmy.world/c/technology',hours:6,telegram:false});
 assert.equal(communityReads,1);assert.equal(postReads,0,'the review does not list posts');
 await review.getByRole('button',{name:'Confirm watch'}).click();
 const card=a.getByRole('article',{name:'Technology'});await card.getByText('Awaiting first check').waitFor();
 assert.equal(postReads,0,'saving the review does not read Lemmy');
 await b.reload();assert.equal(await b.getByRole('article',{name:'Technology'}).count(),0,'the other student cannot see this watch');
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await card.getByText('Baseline saved').waitFor();assert.equal(postReads,1);
 now+=6*3600_000;posts=[{id:813,name:'Verified Lemmy fixture post',published:new Date(now-60_000).toISOString()}];
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const latest=card.getByRole('list',{name:'Latest Lemmy.World posts'}),post=latest.getByRole('link',{name:'Verified Lemmy fixture post'});
 assert.equal(await post.getAttribute('href'),'https://lemmy.world/post/813');
 assert.equal(await latest.getByRole('time').getAttribute('datetime'),new Date(now-60_000).toISOString());
 await b.getByLabel('Watch source').selectOption('lemmy-community');await b.getByLabel('Public Lemmy.World community URL').fill('https://lemmy.world/c/technology');unavailable=true;
 await b.getByRole('button',{name:'Review Lemmy.World community watch'}).click();
 await b.getByRole('alert').getByText(/could not verify this public community/i).waitFor();
 assert.equal(await b.getByRole('region',{name:'Review Lemmy.World community watch'}).count(),0);
});
