import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {googleFixture,mailApi} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two signed students include Google events in one private timeline and discard a stale day response',async t=>{
 const f=googleFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 await f.connect('student-a','100000000000001001');await f.connect('student-b','100000000000002002');
 f.enableMail();
 async function connectMail(actor,sub){
  const started=await f.request(actor,mailApi,'POST',{operation:'start'}),auth=new URL((await started.json()).url);
  const callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,mailApi)).json();
  assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
 }
 await connectMail('student-a','100000000000001001');await connectMail('student-b','100000000000002002');
 for(const [actor,title] of [['student-a','pack the lab notebook'],['student-b','bring the sketchbook']]){
  const draft=await (await f.request(actor,'/api/student-workspace/day','POST',{text:'Remind me to '+title+' tomorrow at 09:00 Europe/London',timeZone:'Europe/London'})).json();
  assert.equal((await f.request(actor,'/api/student-workspace/day','POST',{text:'confirm reminder',version:draft.version,timeZone:'Europe/London'})).status,200);
 }
 let outage=true,holdB=false,heldResolve=()=>{},releaseResolve=()=>{},holdA=false,aHeldResolve=()=>{},aReleaseResolve=()=>{},aDoneResolve=()=>{},gmailOutage=false,holdGmail=false,gmailHeld=()=>{},gmailRelease=()=>{};
 const waitARelease=new Promise(resolve=>{aReleaseResolve=resolve;}),aHeld=new Promise(resolve=>{aHeldResolve=resolve;}),aDone=new Promise(resolve=>{aDoneResolve=resolve;});
 f.atEvents(async()=>{if(holdA){holdA=false;aHeldResolve();await waitARelease;aDoneResolve();}if(outage)throw new Error('synthetic provider outage');});
 f.atInbox(async()=>{if(gmailOutage)throw new Error('synthetic Gmail outage');if(holdGmail){holdGmail=false;gmailHeld();await waitGmailRelease;}});
 const entry='/calendar-day-brief.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-calendar-brief-ui',resolveId(id){if(id===entry)return '\0student-calendar-brief-ui';},load(id){if(id==='\0student-calendar-brief-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import Day from '/app/student-day.tsx';createRoot(document.querySelector('main')).render(React.createElement(Day,{telegram:false,googleCalendar:true,gmail:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext({timezoneId:'Europe/London'}),page=await context.newPage();
  await page.route('https://fixture.example/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async route=>{
   const request=route.request(),url=new URL(request.url()),body=request.method()==='GET'?undefined:request.postDataJSON();
   try{
    const result=await f.request(actor,url.pathname+url.search,request.method(),body);
    let responseBody=await result.text();
    if(url.pathname==='/api/student-workspace/day'&&body?.operation==='calendar-brief'&&actor==='student-b'&&result.ok){
     let value=JSON.parse(responseBody);
     value={...value,googleCalendar:body.day==='today'?{state:'checked',checkedAt:Date.now(),partial:false,events:[{title:'Old selection event',time:'08:00'}]}:{state:'checked',checkedAt:Date.now(),partial:false,events:[]}};
     responseBody=JSON.stringify(value);
     if(body.day==='today'&&holdB){holdB=false;heldResolve();await waitForRelease;}
    }
    await route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:responseBody});
   }catch(error){if(!request.isNavigationRequest())try{await route.fulfill({status:500,contentType:'text/plain',body:String(error)});}catch{}}
  });
  await page.goto('https://fixture.example/');return {context,page};
 }
 const [one,two]=await Promise.all([open('student-a'),open('student-b')]);
 const calendarReadCount=()=>f.calls.filter(call=>call.path.endsWith('/calendar/v3/calendars/primary/events')).length;
 const waitForCalendarReads=async(count)=>{const deadline=Date.now()+5000;while(calendarReadCount()<count&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));assert.equal(calendarReadCount(),count,'wait for the expected number of Calendar reads');};
 const automaticLabel='Automatically include Google Calendar in Your day';
 assert.equal(calendarReadCount(),0,'connected Calendar remains manual until the student opts in');
 assert.equal(await one.page.getByRole('checkbox',{name:automaticLabel}).isChecked(),false);
 assert.equal(await two.page.getByRole('checkbox',{name:automaticLabel}).isChecked(),false);
 assert.equal(f.mailCalls.length,0,'Gmail provider must not be read on mount');
 await one.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 const timeline=one.page.getByRole('region',{name:'Daily timeline'});
 await one.page.getByRole('button',{name:'Include Google events'}).waitFor();
 await timeline.getByText('pack the lab notebook').waitFor();
 await one.page.getByRole('button',{name:'Include Google events'}).click();
 await timeline.getByText('Google Calendar is unavailable. Your workspace items are still shown.').waitFor();
 await timeline.getByText('pack the lab notebook').waitFor();
 outage=false;
 const workspaceLoadedAt=await timeline.locator('time').first().getAttribute('datetime');
 await one.page.getByRole('button',{name:'Include Google events'}).click();
 await timeline.getByText('Seminar 100000000000001001').waitFor();
 await timeline.getByText('Your workspace · Reminder').waitFor();
 await timeline.getByText(/Google has more events/).waitFor();
 assert.equal(await timeline.getByText('Seminar 100000000000001001',{exact:true}).count(),1);
 const beforeEnable=calendarReadCount();
 await one.page.getByRole('checkbox',{name:automaticLabel}).check();
 await waitForCalendarReads(beforeEnable+1);
 await timeline.getByText('Seminar 100000000000001001',{exact:true}).waitFor();
 assert.equal(await timeline.locator('time').first().getAttribute('datetime'),workspaceLoadedAt,'Calendar overlay freshness must not change the local workspace load time');
 assert.equal(calendarReadCount(),beforeEnable+1,'explicit opt-in automatically checks the selected day once');
 assert.equal(await timeline.getByText('pack the lab notebook',{exact:true}).count(),1,'the Calendar overlay must preserve one copy of the local item');
 assert.equal(await two.page.getByRole('checkbox',{name:automaticLabel}).isChecked(),false,'preference is private to the connected student');
 assert.equal(await two.page.getByText('Seminar 100000000000001001',{exact:true}).count(),0);

 const beforeDayChange=calendarReadCount();
 await one.page.getByRole('button',{name:'Today',exact:true}).click();
 await one.page.getByText(/Today ·/).waitFor();
 await waitForCalendarReads(beforeDayChange+1);
 await timeline.getByText('Seminar 100000000000001001',{exact:true}).waitFor();
 assert.equal(calendarReadCount(),beforeDayChange+1,'an opted-in day change checks the newly selected day');
 const beforeReload=calendarReadCount();
 await one.page.reload();
 await one.page.getByRole('checkbox',{name:automaticLabel}).waitFor();
 await waitForCalendarReads(beforeReload+1);
 await one.page.getByRole('region',{name:'Daily timeline'}).getByText('Seminar 100000000000001001',{exact:true}).waitFor();
 assert.equal(calendarReadCount(),beforeReload+1,'an opted-in future mount checks the selected day once');

 holdA=true;
 await one.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 await aHeld;
 const autoControl=one.page.getByRole('checkbox',{name:automaticLabel});
 assert.equal(await autoControl.isChecked(),true);
 await autoControl.uncheck();
 assert.equal(await autoControl.isChecked(),false,'the preference stays operable while a Calendar request is pending');
 const optedOutTimeline=one.page.getByRole('region',{name:'Daily timeline'});
 await one.page.getByText(/Tomorrow ·/).waitFor();
 assert.equal(await optedOutTimeline.getByText('Seminar 100000000000001001',{exact:true}).count(),0);
 await optedOutTimeline.getByText('pack the lab notebook').waitFor();
 aReleaseResolve();await aDone;
 await one.page.waitForTimeout(100);
 assert.equal(await optedOutTimeline.getByText('Seminar 100000000000001001',{exact:true}).count(),0,'a late response after opt-out must not restore Google events');
 const afterOptOut=calendarReadCount();
 await one.page.reload();
 await one.page.getByRole('checkbox',{name:automaticLabel}).waitFor();
 assert.equal(await one.page.getByRole('checkbox',{name:automaticLabel}).isChecked(),false);
 await one.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 await one.page.getByText(/Tomorrow ·/).waitFor();
 await one.page.getByText('pack the lab notebook',{exact:true}).waitFor();
 assert.equal(calendarReadCount(),afterOptOut,'a later mount and day selection make no automatic Calendar reads after opt-out');
 assert.equal(await one.page.getByText('Seminar 100000000000001001',{exact:true}).count(),0);
 assert.equal(await two.page.getByText('pack the lab notebook').count(),0);

 const held=new Promise(resolve=>{heldResolve=resolve;}),waitForRelease=new Promise(resolve=>{releaseResolve=resolve;});holdB=true;
 await two.page.getByRole('button',{name:'Include Google events'}).click();await held;
 await two.page.getByRole('button',{name:'Tomorrow',exact:true}).click();
 await two.page.getByText(/Tomorrow ·/).waitFor();releaseResolve();
 await two.page.waitForTimeout(100);
 assert.equal(await two.page.getByText('Old selection event').count(),0,'the previous day response must not enter the new timeline');
 const secondTimeline=two.page.getByRole('region',{name:'Daily timeline'});
 await two.page.getByRole('button',{name:'Include Google events'}).click();
 await secondTimeline.getByText('No Google Calendar events returned for this day.').waitFor();
 await secondTimeline.getByText('bring the sketchbook').waitFor();
 assert.equal(await secondTimeline.getByText('pack the lab notebook').count(),0);
 assert.deepEqual(f.calls.filter(call=>call.path.endsWith('/events')).map(call=>call.token).filter(Boolean).length>0,true);
 const inbox=one.page.getByRole('region',{name:'Gmail Inbox in your day'});
 await one.page.getByRole('button',{name:'Check Gmail Inbox'}).click();
 await inbox.getByText('Review <b>notes</b>',{exact:true}).waitFor();
 await inbox.getByText('100000000000001001@example.test',{exact:true}).first().waitFor();
 assert.equal(await inbox.getByText('100000000000001001@example.test',{exact:true}).count(),3);
 assert.equal(await two.page.getByText('100000000000001001@example.test',{exact:true}).count(),0,'a signed student peer must not see another inbox');
 const peerInbox=two.page.getByRole('region',{name:'Gmail Inbox in your day'});
 await peerInbox.getByRole('button',{name:'Check Gmail Inbox'}).click();
 await peerInbox.getByText('100000000000002002@example.test',{exact:true}).first().waitFor();
 assert.equal(await peerInbox.getByText('100000000000001001@example.test',{exact:true}).count(),0);
 await one.page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await inbox.getByText('Review <b>notes</b>',{exact:true}).waitFor({state:'detached'});
 assert.ok(await peerInbox.getByText('100000000000002002@example.test',{exact:true}).count()>0);
 await one.page.getByRole('button',{name:'Include Google events'}).click();
 await timeline.getByText('Seminar 100000000000001001',{exact:true}).waitFor();
 gmailOutage=true;
 await inbox.getByRole('button',{name:'Check Gmail Inbox'}).click();
 await inbox.getByText(/Gmail is unavailable/).waitFor();
 await one.page.getByText('pack the lab notebook',{exact:true}).waitFor();
 await timeline.getByText('Seminar 100000000000001001',{exact:true}).waitFor();
 gmailOutage=false;
 const heldGmailResult=new Promise(resolve=>{gmailHeld=resolve;}),waitGmailRelease=new Promise(resolve=>{gmailRelease=resolve;});holdGmail=true;
 await inbox.getByRole('button',{name:'Check Gmail Inbox'}).click();await heldGmailResult;
 await one.page.evaluate(()=>window.dispatchEvent(new Event('oron-student-gmail-changed')));gmailRelease();
 await one.page.waitForTimeout(100);
 assert.equal(await inbox.getByText('Review <b>notes</b>',{exact:true}).count(),0,'late data after a Gmail change is discarded');
 await one.context.close();await two.context.close();
});
