import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/day',sourceUrl='https://discoveruni.gov.uk/how-apply/',quote='The application deadline is 16:00 GMT on 23 January 2027.';

test('two signed students explicitly review public deadline evidence before saving a private commitment',{timeout:60_000},async t=>{
 const f=studentFixture();f.allowGoals(['student-a','student-b']);t.after(f.close);
 let now=Date.parse('2026-12-02T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const entry='/public-deadline-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'public-deadline-browser',resolveId(id){if(id===entry)return '\0public-deadline-browser';},
  load(id){if(id==='\0public-deadline-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Day from '/app/student-day.tsx';createRoot(document.querySelector('main')).render(React.createElement(Day,{telegram:false}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const requests=[],sourceRequests=[],errors=[],readResults=[];let staleDiscardOnce=false;const priorFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const address=new URL(input instanceof Request?input.url:String(input));
  if(address.hostname!=='discoveruni.gov.uk')return priorFetch(input,init);
  sourceRequests.push(address.href);assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
  assert.equal(init?.referrerPolicy,'no-referrer');assert.equal(init?.cache,'no-store');
  for(const field of ['authorization','cookie','referer'])assert.equal(new Headers(init?.headers).has(field),false);
  if(address.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  if(address.href===sourceUrl)return new Response('<main><p>'+quote+'</p><p>Unrelated course information stays outside the selected excerpt.</p></main>',{headers:{'content-type':'text/html'}});
  throw new Error('Unexpected public source URL '+address.href);
 };
 t.after(()=>{globalThis.fetch=priorFetch;});
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://student.example.test/',async route=>{const landing=await f.landing(actor);assert.equal(landing.branch,'StudentShell');await route.fulfill({contentType:'text/html',body:'<!doctype html><body><main></main><script type="module" src="'+entry+'"></script></body>'});});
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async route=>{
   const req=route.request(),address=new URL(req.url()),body=req.method()==='GET'?undefined:req.postDataJSON();requests.push({actor,path:address.pathname,method:req.method(),body});
   if(staleDiscardOnce&&actor==='student-b'&&body?.operation==='discard-public-deadline'){
    staleDiscardOnce=false;await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'This deadline review changed or expired. Read the page again.'})});return;
   }
   const response=await f.request(actor,address.pathname+address.search,req.method(),body),payload=await response.text();
   if(body?.operation==='read-public-deadlines'&&response.ok)readResults.push({actor,value:JSON.parse(payload)});
   await route.fulfill({status:response.status,contentType:'application/json',body:payload});
  });
  await page.goto('https://student.example.test/');await page.getByRole('region',{name:'Public education deadlines'}).waitFor();return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const areaA=a.getByRole('region',{name:'Public education deadlines'}),areaB=b.getByRole('region',{name:'Public education deadlines'});
 const urlA=areaA.getByLabel('Public education deadline page URL');
 await urlA.fill(sourceUrl);await areaA.getByLabel('I want Oron to read this public page now.').check();
 assert.equal(requests.filter(row=>row.body?.operation==='read-public-deadlines').length,0,'typing and consent do not read the public source');assert.deepEqual(sourceRequests,[],'the source is not fetched before the explicit button click');
 await areaA.getByRole('button',{name:'Check public deadline page'}).click();await areaA.getByText(quote,{exact:true}).waitFor();
 const aRead=readResults.find(row=>row.actor==='student-a').value;assert.equal(aRead.url,sourceUrl);assert.ok(Number.isFinite(aRead.checkedAt));assert.equal(aRead.candidates.length,1);
 assert.deepEqual(aRead.candidates[0],{quote,date:'2027-01-23',time:'16:00',timeZone:'UTC'});
 assert.doesNotMatch(await areaA.innerText(),/Unrelated course information/,'only the exact relevant sentence is exposed as evidence');
 assert.deepEqual(sourceRequests,['https://discoveruni.gov.uk/robots.txt',sourceUrl]);
 const sourceLink=areaA.getByRole('link',{name:'Open checked public page'});assert.equal(await sourceLink.getAttribute('href'),sourceUrl);assert.equal(await sourceLink.getAttribute('rel'),'noopener noreferrer');
 assert.equal(await areaA.getByRole('button',{name:'Review private deadline'}).count(),0,'the student must select evidence and write the task');
 await areaA.getByLabel(quote).check();
 const fields=areaA.getByRole('group',{name:'Commitment details'});
 assert.equal(await fields.getByLabel('Task',{exact:true}).inputValue(),'','the page does not supply or infer task wording');
 assert.equal(await fields.getByLabel('Person',{exact:true}).inputValue(),'none','no person is inferred');
 assert.equal(await fields.getByLabel('Deadline date').inputValue(),'2027-01-23');assert.equal(await fields.getByLabel('Deadline time',{exact:true}).inputValue(),'16:00');assert.equal(await fields.getByLabel('Deadline time zone').inputValue(),'UTC');
 assert.equal(await fields.getByLabel('No follow-up reminder').isChecked(),true);
 await fields.getByLabel('Task',{exact:true}).fill('Submit my course application');
 await fields.getByLabel('Set a separate follow-up').check();await fields.getByLabel('Follow-up date',{exact:true}).fill('2027-01-24');await fields.getByLabel('Follow-up time',{exact:true}).fill('10:00');await fields.getByLabel('Follow-up time zone',{exact:true}).fill('Europe/London');
 await areaA.getByRole('button',{name:'Review private deadline'}).click();const review=areaA.getByRole('region',{name:'Review private public deadline'});await review.getByRole('heading',{name:'Review private deadline'}).waitFor();
 const aReviewRequest=requests.findLast(row=>row.actor==='student-a'&&row.body?.operation==='review-public-deadline');
 assert.equal(aReviewRequest.body.selection,0);assert.deepEqual(aReviewRequest.body.fields,{task:'Submit my course application',person:'',personState:'none',date:'2027-01-23',time:'16:00',timeZone:'UTC',followUp:{date:'2027-01-24',time:'10:00',timeZone:'Europe/London'}});
 assert.equal(await review.getByRole('link',{name:'Open checked public page'}).getAttribute('href'),sourceUrl);await review.getByLabel('Exact source excerpt').getByText(quote,{exact:true}).waitFor();
 assert.equal(await review.getByRole('button',{name:'Approve and save private deadline'}).count(),1);
 assert.deepEqual((await (await f.request('student-a',endpoint+'?day=today&zone=Europe%2FLondon')).json()).commitments,[],'review remains non-persistent until approval');
 const dayReadsBeforeConfirm=requests.filter(row=>row.actor==='student-a'&&row.path===endpoint&&row.method==='GET').length;
 await review.getByRole('button',{name:'Approve and save private deadline'}).click();await areaA.getByRole('status').filter({hasText:'Private deadline saved in Your day.'}).waitFor();
 assert.ok(requests.filter(row=>row.actor==='student-a'&&row.path===endpoint&&row.method==='GET').length>dayReadsBeforeConfirm,'confirm refreshes the day brief');
 const saved=(await (await f.request('student-a',endpoint+'?day=today&zone=Europe%2FLondon')).json()).commitments;
 assert.equal(saved.length,1);assert.deepEqual(saved[0].fields,{task:'Submit my course application',person:'',personState:'none',date:'2027-01-23',time:'16:00',timeZone:'UTC',followUp:{date:'2027-01-24',time:'10:00',timeZone:'Europe/London'}});
 assert.deepEqual(saved[0].source,{url:sourceUrl,quote,checkedAt:aRead.checkedAt});
 await b.reload();assert.equal(await areaB.getByText('Submit my course application',{exact:true}).count(),0,'another signed student cannot see the saved commitment');
 assert.deepEqual((await (await f.request('student-b',endpoint+'?day=today&zone=Europe%2FLondon')).json()).commitments,[]);
 // The second signed student can read the same public page, then discard only their own source ticket.
 const urlB=areaB.getByLabel('Public education deadline page URL');await urlB.fill('https://mirror.discoveruni.gov.uk/how-apply/');await areaB.getByLabel('I want Oron to read this public page now.').check();
 await areaB.getByRole('button',{name:'Check public deadline page'}).click();await areaB.getByRole('alert').filter({hasText:'supported public education'}).waitFor();assert.equal(sourceRequests.length,2,'a lookalike subdomain is rejected before any fetch');
 await urlB.fill(sourceUrl);await areaB.getByLabel('I want Oron to read this public page now.').check();
 await areaB.getByRole('button',{name:'Check public deadline page'}).click();await areaB.getByText(quote,{exact:true}).waitFor();
 assert.deepEqual(sourceRequests,['https://discoveruni.gov.uk/robots.txt',sourceUrl,'https://discoveruni.gov.uk/robots.txt',sourceUrl]);
 staleDiscardOnce=true;await areaB.getByRole('button',{name:'Discard source check'}).click();await areaB.getByRole('status').filter({hasText:'changed or expired'}).waitFor();
 assert.equal(await areaB.getByRole('region',{name:'Checked public deadline source'}).count(),0,'a stale source ticket is cleared only in the current browser');assert.equal(await areaB.getByRole('alert').count(),0);
 await areaB.getByLabel('I want Oron to read this public page now.').check();await areaB.getByRole('button',{name:'Check public deadline page'}).click();await areaB.getByText(quote,{exact:true}).waitFor();
 assert.deepEqual(sourceRequests,['https://discoveruni.gov.uk/robots.txt',sourceUrl,'https://discoveruni.gov.uk/robots.txt',sourceUrl,'https://discoveruni.gov.uk/robots.txt',sourceUrl]);
 await areaB.getByRole('button',{name:'Discard source check'}).click();await areaB.getByRole('status').filter({hasText:'Public deadline review discarded.'}).waitFor();
 assert.equal(readResults.length,3);assert.equal(requests.filter(row=>row.body?.operation==='confirm-public-deadline').length,1);assert.equal(requests.filter(row=>row.body?.operation==='discard-public-deadline').length,2);
 assert.equal(requests.some(row=>row.body&&JSON.stringify(row.body).includes('Unrelated course information')) ,false,'unrelated page text never leaves the source reader');
 assert.deepEqual(errors,[]);
});
