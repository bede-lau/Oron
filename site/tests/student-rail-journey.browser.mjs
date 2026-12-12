import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const endpoint='/api/student-workspace/rail-journey';

test('signed students review an exact National Rail handoff and optionally save one private reminder',{timeout:60_000},async t=>{
 const f=studentFixture(),apiCalls=[],apiResponses=[],errors=[],popups=[];t.after(f.close);
 Object.assign(env,{STUDENT_RAIL_JOURNEY_PARTICIPANTS:'["student-a","student-b"]',STUDENT_STUDY_GOAL_PARTICIPANTS:'["student-a"]'});
 let now=Date.parse('2026-12-10T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const entry='/student-rail-journey.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-rail-journey-ui',resolveId(id){if(id===entry)return '\0student-rail-journey-ui';},load(id){if(id==='\0student-rail-journey-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journey from '/app/student-rail-journey.tsx';createRoot(document.querySelector('main')).render(React.createElement(Journey,{canFollowUp:document.body.dataset.followUp==='true'}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();page.setDefaultTimeout(8_000);page.on('pageerror',error=>errors.push(error.message));page.on('popup',popup=>popups.push(popup.url()));
  await page.route('https://student.example.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body data-follow-up="'+(actor==='student-a')+'"><main></main><script type="module" src="'+entry+'"></script></body>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+endpoint,async route=>{
   const body=route.request().postDataJSON();
   if(body.operation==='confirmFollowUp'&&actor==='student-a'&&dropConfirmAck){
    dropConfirmAck=false;apiCalls.push({actor,body});const saved=await f.request(actor,endpoint,'POST',body);assert.equal(saved.status,200);
    await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'The confirmation response did not arrive.'})});return;
   }
   const response=await f.request(actor,endpoint,'POST',body),data=await response.json();apiCalls.push({actor,body,status:response.status});apiResponses.push({actor,body,data});
   await route.fulfill({status:response.status,contentType:'application/json',body:JSON.stringify(data)});
  });
  await page.addInitScript(value=>{Date.now=()=>value;},now);await page.goto('https://student.example.test/');return page;
 }
 let dropConfirmAck=false;const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const panel=page=>page.getByRole('region',{name:'Plan a rail journey'});
 assert.equal(await panel(b).getByLabel('From station').inputValue(),'');assert.equal(await panel(b).getByRole('button',{name:'Plan a private journey follow-up'}).count(),0,'a student without study reminders has no follow-up control');assert.equal(popups.length,0);
 async function chooseStation(page,side,query,name,code){
  await panel(page).getByLabel(side==='from'?'From station':'To station').fill(query);
  await panel(page).getByRole('button',{name:'Find station'}).nth(side==='from'?0:1).click();
  const matches=panel(page).getByRole('region',{name:side==='from'?'Origin station matches':'Destination station matches'});
  await matches.getByRole('button',{name:`${name} (${code})`}).click();
 }
 await chooseStation(a,'from','London Kings Cross','London Kings Cross','KGX');
 await chooseStation(a,'to','Edinburgh','Edinburgh','EDB');
 await panel(a).getByLabel('Travel date in London').fill('2026-12-11');const departureTime=panel(a).getByLabel('Travel time in London');await departureTime.fill('10:17');assert.equal(await departureTime.evaluate(input=>input.validity.stepMismatch),true,'off-grid departures must be rejected by the browser');const previewsBeforeInvalid=apiCalls.filter(call=>call.body.operation==='preview').length;await panel(a).getByRole('button',{name:'Review journey'}).click();assert.equal(apiCalls.filter(call=>call.body.operation==='preview').length,previewsBeforeInvalid,'an off-grid departure makes no API request');await departureTime.fill('10:15');
 await panel(a).getByRole('button',{name:'Review journey'}).click();
 const reviewed=panel(a).getByRole('region',{name:'Reviewed rail journey'});await reviewed.getByText('London Kings Cross to Edinburgh').waitFor();
 const link=reviewed.getByRole('link',{name:'Open journey in National Rail'}),href=await link.getAttribute('href');
 assert.equal((await link.getAttribute('target')),'_blank');assert.equal(await link.getAttribute('rel'),'noreferrer');
 const planner=new URL(href);assert.equal(planner.origin,'https://www.nationalrail.co.uk');assert.equal(planner.pathname,'/journey-planner/');assert.equal(planner.hash,'');
 assert.deepEqual([...planner.searchParams.entries()],[["type","single"],["origin","KGX"],["destination","EDB"],["leavingType","departing"],["leavingDate","111226"],["leavingHour","10"],["leavingMin","15"],["adults","1"]]);
 assert.equal(await reviewed.getByText(/one adult/i).count(),1);assert.equal(popups.length,0,'preview does not open or navigate to the planner');
 const previewRequest=apiCalls.find(call=>call.body.operation==='preview');assert.deepEqual(previewRequest?.body,{operation:'preview',from:'KGX',to:'EDB',date:'2026-12-11',time:'10:15'});
 const previewToken=apiResponses.find(call=>call.body.operation==='preview')?.data.token;assert.equal(typeof previewToken,'string');
 assert.equal((await f.request('student-b',endpoint,'POST',{operation:'reviewFollowUp',token:previewToken,date:'2026-12-11',time:'08:30'})).status,409,'another student cannot use the journey preview token');
 await panel(a).getByLabel('From station').fill('King’s Cross');
 assert.equal(await reviewed.count(),0,'editing a station clears the old journey review');
 await chooseStation(a,'from','London Kings Cross','London Kings Cross','KGX');await panel(a).getByRole('button',{name:'Review journey'}).click();await reviewed.waitFor();
 await reviewed.getByRole('button',{name:'Plan a private journey follow-up'}).click();
 const form=reviewed.getByRole('form',{name:'Private journey follow-up'});await form.getByLabel('Date in London').fill('2026-12-11');await form.getByLabel('Time in London').fill('08:30');
 const beforeCancel=apiCalls.length;await form.getByRole('button',{name:'Cancel follow-up'}).click();assert.equal(apiCalls.length,beforeCancel,'cancelling the form makes no request');
 await reviewed.getByRole('button',{name:'Plan a private journey follow-up'}).click();const followForm=reviewed.getByRole('form',{name:'Private journey follow-up'});
 await followForm.getByLabel('Date in London').fill('2026-12-11');await followForm.getByLabel('Time in London').fill('08:30');await followForm.getByRole('button',{name:'Review private follow-up'}).click();
 const followReview=reviewed.getByRole('region',{name:'Review private journey follow-up'});await followReview.getByText('Check your rail journey from London Kings Cross to Edinburgh').waitFor();
 const reviewCall=apiCalls.filter(call=>call.body.operation==='reviewFollowUp').at(-1);assert.equal(reviewCall?.actor,'student-a');assert.deepEqual(Object.keys(reviewCall.body).sort(),['date','operation','time','token']);assert.equal(reviewCall.body.date,'2026-12-11');assert.equal(reviewCall.body.time,'08:30');
 assert.equal((await f.request('student-b',endpoint,'POST',{operation:'followUpStatus',token:reviewCall.body.token})).status,409,'the reminder review token belongs to its student');
 const beforeReviewCancel=apiCalls.length;await followReview.getByRole('button',{name:'Cancel review'}).click();assert.equal(apiCalls.length,beforeReviewCancel,'cancelling the reviewed reminder is local only');
 await reviewed.getByRole('button',{name:'Plan a private journey follow-up'}).click();const retryForm=reviewed.getByRole('form',{name:'Private journey follow-up'});
 await retryForm.getByLabel('Date in London').fill('2026-12-11');await retryForm.getByLabel('Time in London').fill('08:30');await retryForm.getByRole('button',{name:'Review private follow-up'}).click();
 await reviewed.getByRole('region',{name:'Review private journey follow-up'}).waitFor();
 const savedReviewCall=apiCalls.filter(call=>call.body.operation==='reviewFollowUp').at(-1);assert.ok(savedReviewCall?.body.token);
 dropConfirmAck=true;
 await reviewed.getByRole('button',{name:'Confirm and save follow-up'}).click();await reviewed.getByText('The save response is unclear. Check Your day before trying again.').waitFor();
 const status=reviewed.getByRole('button',{name:'Check follow-up status'}),statusResponse=a.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().postDataJSON()?.operation==='followUpStatus');await status.click();const statusResult=await (await statusResponse).json();assert.equal(statusResult.kind,'follow-up-saved',JSON.stringify(statusResult));await reviewed.getByRole('status',{name:'Private journey follow-up receipt'}).getByText('Private follow-up saved in Your day.').waitFor();
 assert.equal(apiCalls.filter(call=>call.actor==='student-a'&&call.body.operation==='confirmFollowUp').length,1,'ambiguous confirm is not repeated automatically');
 assert.equal(await panel(b).getByRole('region',{name:'Reviewed rail journey'}).count(),0);assert.equal(await panel(b).getByRole('status',{name:'Private journey follow-up receipt'}).count(),0);
 const statusFromPeer=await f.request('student-b',endpoint,'POST',{operation:'followUpStatus',token:savedReviewCall.body.token});assert.equal(statusFromPeer.status,409,'another student cannot read the saved private reminder');
 now+=11*60_000;const stale=await f.request('student-a',endpoint,'POST',{operation:'reviewFollowUp',token:previewToken,date:'2026-12-11',time:'08:30'});assert.equal(stale.status,409,'an expired journey preview cannot create a follow-up');
 assert.deepEqual(errors,[]);
});
