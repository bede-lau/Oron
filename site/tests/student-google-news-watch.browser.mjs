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

test('a student reviews an exact Google News query, establishes a silent baseline, and can pause it privately',{timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const now=Date.parse('2026-12-01T12:00:00Z');let clock=now;t.mock.method(Date,'now',()=>clock);
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
 const entry='/student-google-news-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'student-google-news-watch',resolveId(id){if(id===entry)return '\0student-google-news-watch';},load(id){if(id==='\0student-google-news-watch')return `import React from 'react';import {createRoot} from 'react-dom/client';import Watches from '/app/student-public-watches.tsx';createRoot(document.getElementById('root')).render(React.createElement(Watches,{telegram:true}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],requests=[],query='London student concerts',feed='https://news.google.com/rss/search?q=London+student+concerts&hl=en-GB&gl=GB&ceid=GB%3Aen';
 let reads=0;
 let rssBody='<rss version="2.0"><channel><title>Google News</title></channel></rss>';
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();t.after(()=>context.close());page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/watches',async route=>{
   const request=route.request(),body=request.postData()?request.postDataJSON():undefined;
   let response;
   try{response=await f.request(actor,'/api/student-workspace/watches',request.method(),body);}
   catch(error){const payload=JSON.stringify({error:error instanceof Error?error.message:String(error)});requests.push({actor,method:request.method(),body,status:500,payload});await route.fulfill({status:500,contentType:'application/json',body:payload});return;}
   const payload=await response.text();requests.push({actor,method:request.method(),body,status:response.status,payload});
   await route.fulfill({status:response.status,contentType:'application/json',body:payload});
  });
  await page.goto('https://student.example.test/');return page;
 }
 await f.link('student-a',101);
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const priorFetch=globalThis.fetch;
 globalThis.fetch=async(target,init)=>{
  if(String(target)===feed){reads++;return new Response(rssBody,{headers:{'content-type':'application/rss+xml'}});}
  if(String(target).startsWith('https://api.telegram.org/'))return priorFetch(target,init);
  throw Error('Unexpected provider request '+String(target));
 };
 t.after(()=>{globalThis.fetch=priorFetch;});
 await a.getByLabel('Watch source').selectOption('google-news');
 await a.getByLabel('Google News search terms').fill(' '+query+' ');
 await a.getByRole('checkbox',{name:'Alert my verified private Telegram when this watch changes'}).check();
 const reviewButton=a.getByRole('button',{name:'Review Google News watch'});
 assert.equal(await reviewButton.evaluate(button=>button.form?.checkValidity()),true);
 assert.deepEqual(errors,[]);
 const reviewed=a.waitForResponse(response=>new URL(response.url()).pathname==='/api/student-workspace/watches'&&response.request().method()==='POST'&&response.request().postDataJSON().operation==='review');
 await reviewButton.click();await reviewed;
 const reviewRequest=requests.find(item=>item.actor==='student-a'&&item.method==='POST'&&item.body?.operation==='review');
 assert.equal(reviewRequest.status,200,reviewRequest.payload);
 assert.deepEqual(Object.keys(reviewRequest.body).sort(),['hours','operation','query','source','telegram']);
 assert.deepEqual(reviewRequest.body,{operation:'review',source:'google-news',query,hours:6,telegram:true});
 assert.equal(Object.hasOwn(reviewRequest.body,'url'),false);
 const review=a.getByRole('region',{name:'Review Google News watch'});
 await review.getByText('Google News (UK) · '+query,{exact:true}).waitFor();
 assert.equal(await review.getByRole('link',{name:feed}).getAttribute('href'),feed);
 await review.getByText(/indexed results.*incomplete or delayed.*query is sent to Google/i).waitFor();
 await review.getByText(/first successful check sets a quiet baseline/i).first().waitFor();
 await review.getByRole('button',{name:'Confirm watch'}).click();
 const row=a.getByRole('article',{name:'Google News (UK) · '+query});
 await row.getByText('Awaiting first check').waitFor();
 assert.equal(reads,0,'review and confirmation must not read Google News');
 await tickStudentWatches('private-owner',clock);
 await a.getByRole('button',{name:'Refresh watch status'}).click();
 await row.getByText('Baseline saved').waitFor();
 assert.equal(reads,1);assert.equal(f.sends.length,0,'the first read stays silent even for an approved Telegram destination');
 const story='https://news.google.com/rss/articles/CBMiFixtureStory';
 clock+=6*60*60_000;
 rssBody='<rss version="2.0"><channel><title>Google News</title><item><guid>fixture-guid</guid><title>Campus concert announced</title><link>'+story+'?oc=5&amp;hl=en-GB</link><pubDate>'+new Date(clock-1_000).toUTCString()+'</pubDate><source url="https://fixture.example/article">Fixture Music Desk</source></item></channel></rss>';
 await tickStudentWatches('private-owner',clock);await a.getByRole('button',{name:'Refresh watch status'}).click();
 const matches=row.getByRole('list',{name:'Latest Google News matches'}),headline=matches.getByRole('link',{name:'Campus concert announced'});
 assert.equal(await headline.getAttribute('href'),story);await matches.getByText(/Posted .* UTC · Fixture Music Desk/).waitFor();assert.equal(reads,2);
 await row.getByRole('button',{name:'Pause watch'}).click();await row.getByText(/paused ·/).waitFor();
 clock+=6*60*60_000;await tickStudentWatches('private-owner',clock);assert.equal(reads,2,'a paused query must not fetch Google News');
 await b.getByRole('button',{name:'Refresh watch status'}).click();
 assert.equal(await b.getByRole('article',{name:'Google News (UK) · '+query}).count(),0,'the other student never receives the query or watch');
 assert.deepEqual(errors,[]);
});
