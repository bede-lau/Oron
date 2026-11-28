import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/social-read',ig='https://www.instagram.com/reel/AbCd1234/',yt='https://youtu.be/jNQXAC9IVRw';
test('signed student browsers review once, cancel and distinguish title-only and grounded media while ignoring stale responses',async t=>{
 const f=studentFixture();t.after(f.close);Object.assign(env,{STUDENT_WEB_SOCIAL_READ_PARTICIPANTS:JSON.stringify(['student-a']),ORON_SOCIAL_SERVICE_URL:'https://social-fixture.up.railway.app',ORON_SOCIAL_SERVICE_TOKEN:'fixture-only',OPENAI_API_KEY:'fixture-only'});
 const calls=[];const encoded=btoa('synthetic encoded fixture media only, no real person');let hold;
 t.mock.method(globalThis,'fetch',async(input,init)=>{
  const u=new URL(String(input));calls.push(u.pathname);
  if(u.pathname==='/v1/read'){
   const target=JSON.parse(String(init.body)).url;
   if(hold){const h=hold;hold=null;h.started.resolve();await h.release.promise;}
   if(target===yt)return Response.json({titleOnly:true,caption:'Synthetic title',author:'Example'});
   assert.equal(target,ig);return Response.json({caption:'Synthetic caption',frames:[{seconds:8,jpeg:encoded}],audio:encoded,duration:124});
  }
  if(u.pathname==='/v1/audio/transcriptions')return Response.json({text:'Synthetic speech'});
  assert.equal(u.pathname,'/v1/responses');return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({summary:'Synthetic summary',shown:'A slide at 0:08',said:'Synthetic speech',caption:'Synthetic caption'})}]}]});
 });
 const entry='/social-ui.js';const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'social-ui',resolveId(id){if(id===entry)return '\0social-ui';},load(id){if(id==='\0social-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,{socialRead:document.body.dataset.enrolled==='true'}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){const context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.route('https://student.example.test/',async route=>{const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><body data-enrolled="'+String(props.socialRead===true)+'"><div id="root"></div><script type="module" src="'+entry+'"></script></body>'});});
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{const req=route.request(),response=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()}).catch(()=>{});});
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);const panel=p=>p.getByRole('region',{name:'Summarise a public post'});
 await panel(a).waitFor();assert.equal(await panel(b).count(),0);
 assert.equal(await b.evaluate(async path=>(await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'review',message:'https://youtu.be/jNQXAC9IVRw'})})).status,endpoint),404);
 async function review(page,text){await panel(page).getByLabel('Post link and question').fill(text);await panel(page).getByRole('button',{name:'Review link'}).click();await page.getByRole('region',{name:'Review public post'}).waitFor();}
 await review(a,yt+'?tracking=secret');assert.match(await a.getByRole('region',{name:'Review public post'}).innerText(),/OpenAI.*90 seconds/s);assert.equal(await a.getByText(yt,{exact:true}).count(),1);assert.deepEqual(calls,[]);
 await a.getByRole('button',{name:'Cancel',exact:true}).click();assert.deepEqual(calls,[]);
 env.STUDENT_WEB_SOCIAL_READ_PARTICIPANTS=JSON.stringify(['student-a','student-b']);await b.reload();await panel(b).waitFor();
 await review(b,yt);await b.getByRole('button',{name:'Confirm read'}).click();const bResult=b.getByRole('region',{name:'Public post summary'});await bResult.getByText('Synthetic title').waitFor();assert.match(await bResult.innerText(),/metadata only/);assert.equal(await bResult.getByRole('link').getAttribute('href'),yt);assert.deepEqual(calls,['/v1/read']);
 await review(a,'What is shown and said in '+ig);await a.getByRole('button',{name:'Confirm read'}).click();const result=a.getByRole('region',{name:'Public post summary'});await result.getByText('A slide at 0:08').waitFor();assert.match(await result.innerText(),/What’s shown[\s\S]*What’s said[\s\S]*Post text[\s\S]*first 90 seconds/);assert.equal(await result.getByRole('link').getAttribute('href'),ig);
 const gate={started:Promise.withResolvers(),release:Promise.withResolvers()};hold=gate;
 await review(a,ig);await a.getByRole('button',{name:'Confirm read'}).click();await gate.started.promise;await a.getByRole('button',{name:'Cancel',exact:true}).click();gate.release.resolve();await a.waitForTimeout(150);assert.equal(await result.count(),0);assert.equal(await a.getByRole('region',{name:'Review public post'}).count(),0);
});
