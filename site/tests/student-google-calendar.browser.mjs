import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {api,eventApi,mailApi,googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
test('two private browsers choose, review, read and disconnect their own Google fixture accounts',{timeout:60_000},async t=>{
 const entry='/google-calendar-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'student-google-browser',resolveId(id){if(id===entry)return '\0student-google-browser';},
   load(id){if(id==='\0student-google-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentJournal,{googleCalendar:true,googleEvent:true,gmail:true,studyGoals:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 let f,origin,loseFollowupAck=false;
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    const landing=await f.landing(actor);assert.equal(landing.props.googleCalendar,true);assert.equal(landing.props.gmail,true);
    res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'Content-Type':'application/javascript'}).end(js);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=Buffer.concat(chunks).toString(),response=await f.request(actor,url.pathname+url.search,req.method,body?JSON.parse(body):undefined);
   if(loseFollowupAck&&response.ok&&body&&JSON.parse(body).operation==='confirmFollowup'){loseFollowupAck=false;res.writeHead(504,{'content-type':'application/json'}).end(JSON.stringify({error:'Fixture gateway lost the save acknowledgement.'}));return;}
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(await response.text());
  }catch{res.writeHead(500).end('Fixture route failed');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 origin='http://localhost:'+server.address().port;f=googleFixture(origin);f.enableWrites();f.enableMail();f.allowGoals(['student-a','student-b']);t.after(f.close);
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor,sub){
  const context=await browser.newContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await context.addCookies([{name:'fixture',value:actor,url:origin,sameSite:'Lax',httpOnly:true}]);
  await page.route('https://accounts.google.com/**',r=>{
   const url=new URL(r.request().url());assert.equal(url.pathname,'/o/oauth2/v2/auth');const endpoint=url.searchParams.get('scope')?.includes('/gmail.metadata')?mailApi:url.searchParams.get('access_type')==='online'?eventApi:api;assert.equal(url.searchParams.get('redirect_uri'),origin+endpoint+'/callback');
   return r.fulfill({contentType:'text/html',body:'<a href="'+origin+f.approvalPath(url,sub).replaceAll('&','&amp;')+'">Approve synthetic Google account</a>'});
  });
  await page.goto(origin);const panel=page.getByRole('region',{name:'Student Google Calendar'});
  await panel.getByRole('button',{name:'Choose a Google account'}).click();
  await page.getByRole('link',{name:'Approve synthetic Google account'}).click();
  await panel.getByText(new RegExp('verified the account ending in '+sub.slice(-6))).waitFor({timeout:6500});
  return {page,panel};
 }
 const one=await open('student-a','100000000000001001'),two=await open('student-b','100000000000002002');
 assert.equal(f.calls.some(c=>c.path.endsWith('/events')),false);
 for(const student of [one,two])await student.panel.getByRole('button',{name:'Confirm read-only connection'}).click();
 const firstBrief=one.page.getByRole('region',{name:'Your day',exact:true}),secondBrief=two.page.getByRole('region',{name:'Your day',exact:true});
 const firstAgenda=firstBrief.getByRole('region',{name:'Google Calendar in your brief'}),secondAgenda=secondBrief.getByRole('region',{name:'Google Calendar in your brief'});
 await firstBrief.getByRole('button',{name:'Tomorrow',exact:true}).click();await firstBrief.getByLabel('One-time reminder').fill('Remind me to pack lab notes tomorrow at 07:30 Europe/London');
 await firstBrief.getByRole('button',{name:'Review reminder',exact:true}).click();await firstBrief.getByRole('button',{name:'Confirm reminder',exact:true}).click();
 const local=firstBrief.locator('[aria-live="polite"]').first();await local.getByText(/pack lab notes/).waitFor();
 await firstAgenda.getByRole('button',{name:'Include Google events'}).waitFor();assert.equal(f.calls.some(c=>c.path.endsWith('/events')),false);
 await firstAgenda.getByRole('button',{name:'Include Google events'}).click();
 const firstTimeline=firstBrief.getByRole('region',{name:'Daily timeline'}),secondTimeline=secondBrief.getByRole('region',{name:'Daily timeline'});
 await firstTimeline.getByText(/Seminar 100000000000001001/).waitFor();
 assert.ok(await firstTimeline.locator('time[datetime]').count());assert.equal(await secondTimeline.getByText(/Seminar/).count(),0);
 await secondAgenda.getByRole('button',{name:'Include Google events'}).click();await secondTimeline.getByText(/Seminar 100000000000002002/).waitFor();
 f.atEvents(async()=>{throw new Error('synthetic outage');});
 await firstAgenda.getByRole('button',{name:'Refresh Google events'}).click();await firstTimeline.getByText('Google Calendar is unavailable. Your workspace items are still shown.').waitFor();assert.equal(await firstTimeline.getByText(/Seminar/).count(),0);await firstTimeline.getByText(/pack lab notes/).waitFor();
 let arrived,release;const started=new Promise(resolve=>{arrived=resolve;}),finish=new Promise(resolve=>{release=resolve;});f.atEvents(async()=>{arrived();await finish;});
 await firstAgenda.getByRole('button',{name:'Include Google events'}).click();await started;
 await firstBrief.getByRole('button',{name:'Today',exact:true}).click();release();f.atEvents();
 await firstAgenda.getByRole('button',{name:'Include Google events'}).waitFor();assert.equal(await firstBrief.getByRole('region',{name:'Daily timeline'}).getByText(/Seminar/).count(),0);
 await one.panel.getByLabel('Calendar time zone').fill('Asia/Tokyo');await one.panel.getByRole('button',{name:'Read tomorrow'}).click();
 await one.panel.getByText(/Seminar 100000000000001001/).waitFor();await one.panel.getByText(/first 50 entries/).waitFor();
 assert.equal(await two.panel.getByText(/Seminar/).count(),0);
 await two.panel.getByRole('button',{name:'Read today'}).click();await two.panel.getByText(/Seminar 100000000000002002/).waitFor();
 const creation=one.panel.getByRole('region',{name:'Create a Google Calendar event'});
 const independent=two.panel.getByRole('region',{name:'Create a Google Calendar event'});
 await creation.getByRole('button',{name:'New calendar event'}).click();
 const year=new Date().getUTCFullYear()+1;
 await creation.getByLabel('Event title').fill('Science seminar');await creation.getByLabel('Location (optional)').fill('Room 18');
 await creation.getByLabel('Local start').fill(year+'-02-09T14:30');await creation.getByLabel('Local end').fill(year+'-02-09T15:30');await creation.getByLabel('Event time zone').fill('Europe/London');
 await creation.getByRole('button',{name:'Review event details'}).click();await creation.getByText('Science seminar',{exact:true}).waitFor();
 await creation.getByRole('button',{name:'Edit details'}).click();await creation.getByLabel('Event title').fill('Revised science seminar');await creation.getByRole('button',{name:'Review event details'}).click();
 await creation.getByRole('button',{name:'Authorize this event with Google'}).click();await one.page.getByRole('link',{name:'Approve synthetic Google account'}).click();
 await creation.getByRole('button',{name:'Confirm and create event'}).waitFor();assert.equal(f.inserts.length,0);
 f.loseInsert(true);f.hideRead(true);await creation.getByRole('button',{name:'Confirm and create event'}).click();
 await creation.getByText(/Creation is unverified/).waitFor();assert.equal(f.inserts.length,1);
 await one.page.reload();f.hideRead(false);await creation.getByRole('button',{name:'Check original event'}).click();
 await creation.getByText('Created and verified in your primary Google Calendar').waitFor();assert.equal(f.inserts.length,1);
 assert.equal(await independent.getByText('Revised science seminar').count(),0);await independent.getByRole('button',{name:'New calendar event'}).waitFor();
 const secondTab=await one.page.context().newPage();await secondTab.goto(origin);
 const sameAccount=secondTab.getByRole('region',{name:'Student Google Calendar'});
 const tabAgenda=secondTab.getByRole('region',{name:'Google Calendar in your brief'}),tabDay=secondTab.getByRole('region',{name:'Your day',exact:true});
 await tabAgenda.getByRole('button',{name:'Include Google events'}).click();await tabDay.getByRole('region',{name:'Daily timeline'}).getByText(/Seminar 100000000000001001/).waitFor();
 await sameAccount.getByRole('button',{name:'Read today'}).click();await sameAccount.getByText(/Seminar 100000000000001001/).waitFor();
 await one.panel.getByRole('button',{name:'Disconnect from this workspace'}).click();
 await one.panel.getByRole('button',{name:'Keep connection'}).click();await one.panel.getByRole('button',{name:'Disconnect from this workspace'}).click();
 await one.panel.getByRole('button',{name:'Confirm disconnect'}).click();await one.panel.getByRole('button',{name:'Choose a Google account'}).waitFor();
 await sameAccount.getByRole('button',{name:'Choose a Google account'}).waitFor();
 await tabAgenda.getByText(/No Google Calendar connected/).waitFor();
 const timelineAfterDisconnect=tabDay.getByRole('region',{name:'Daily timeline'});
 assert.equal(await timelineAfterDisconnect.getByText(/Seminar|Google Calendar checked/).count(),0);
 await tabDay.getByRole('button',{name:'Tomorrow',exact:true}).click();
 await timelineAfterDisconnect.getByText(/pack lab notes/).waitFor();
 assert.equal(await timelineAfterDisconnect.getByText(/Seminar|Google Calendar checked/).count(),0);
 assert.equal(await sameAccount.getByText(/Seminar/).count(),0);assert.equal(await one.panel.getByText(/Seminar/).count(),0);assert.equal((await f.status('student-b')).phase,'connected');
 const firstMail=one.page.getByRole('region',{name:'Student Gmail Inbox'}),secondMail=two.page.getByRole('region',{name:'Student Gmail Inbox'});
 for(const [page,panel] of [[one.page,firstMail],[two.page,secondMail]]){
  await panel.getByRole('button',{name:'Choose a Google account'}).click();
  await page.getByRole('link',{name:'Approve synthetic Google account'}).click();await panel.getByRole('button',{name:'Confirm read-only connection'}).click();
 }
 assert.equal(f.mailCalls.length,0);
 await firstMail.getByLabel('Exact subject').fill('review <b>notes</b>');await firstMail.getByRole('button',{name:'Find exact subject'}).click();
 await firstMail.getByText('Review <b>notes</b>',{exact:true}).waitFor();await firstMail.getByText('100000000000001001@example.test').waitFor();
 assert.equal(await firstMail.locator('bdi b').count(),0);assert.equal(await secondMail.getByRole('region',{name:'Inbox results'}).count(),0);
 await secondMail.getByRole('button',{name:'Read Inbox headers'}).click();await secondMail.getByText(/Checked 10 Inbox headers/).waitFor();
 assert.equal(await secondMail.getByText('100000000000001001@example.test').count(),0);
 await firstMail.getByRole('button',{name:'Follow up in my workspace'}).click();
 const follow=firstMail.getByRole('form',{name:'Private email follow-up'});
 await follow.getByLabel('Follow-up task').fill('Check the seminar instructions');await follow.getByLabel('Follow-up due').fill(year+'-03-04T14:00');
 await follow.getByRole('button',{name:'Review follow-up'}).click();await follow.getByText('Review private follow-up').waitFor();
 await follow.getByRole('button',{name:'Edit follow-up'}).click();await follow.getByLabel('Follow-up due').fill(year+'-03-04T16:30');
 await follow.getByRole('button',{name:'Review follow-up'}).click();await follow.getByText(/16:30 Europe\/London/).waitFor();
 loseFollowupAck=true;await follow.getByRole('button',{name:'Save private follow-up'}).click();await follow.getByRole('alert').waitFor();
 await follow.getByRole('button',{name:'Save private follow-up'}).click();await firstMail.getByText('Follow-up saved in Your day.').waitFor();
 const active=one.page.getByRole('region',{name:'Unfinished commitments'}),saved=active.getByRole('listitem').filter({hasText:'Check the seminar instructions'});
 await saved.getByText(/16:30 Europe\/London/).waitFor();assert.equal(await saved.count(),1);
 assert.equal(await one.page.getByRole('region',{name:'Active reminders'}).getByText('Check the seminar instructions').count(),0);
 await saved.getByRole('button',{name:'Verify original Inbox header'}).click();await saved.getByText('100000000000001001@example.test').waitFor();
 assert.equal(await two.page.getByText('Check the seminar instructions').count(),0);
 await firstMail.getByRole('button',{name:'Disconnect from this workspace'}).click();await firstMail.getByRole('button',{name:'Confirm disconnect'}).click();
 await firstMail.getByRole('button',{name:'Choose a Google account'}).waitFor();
 await saved.getByRole('button',{name:'Verify original Inbox header'}).click();await saved.getByRole('alert').waitFor();
 assert.equal(await saved.getByText('100000000000001001@example.test').count(),0);
 assert.equal(await firstMail.getByText('100000000000001001@example.test').count(),0);
 await two.page.reload();await secondMail.getByRole('button',{name:'Read Inbox headers'}).waitFor();assert.equal(await secondMail.getByRole('region',{name:'Inbox results'}).count(),0);
 assert.equal((await f.request('student-a',api)).status,200);assert.deepEqual(errors,[]);
});
