import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {calendarCaptureFixture} from './student-calendar-capture-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
test('signed students review a captured event in the existing Google panel without an early provider write and retain the .ics fallback',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const entry='/capture-google-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'capture-google-browser',resolveId(id){if(id===entry)return '\0capture-google-browser';},
  load(id){if(id==='\0capture-google-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import Capture from '/app/student-calendar-capture.tsx';import GoogleCalendar from '/app/student-google-calendar.tsx';const flags=window.__studentFlags;createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(GoogleCalendar,{canCreate:flags.googleEvent}),React.createElement(Capture,{googleEvent:flags.googleEvent})));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const requests=[],errors=[];let origin,staleNextGoogleReview=false,eventView={phase:'empty',version:'event-version-empty'};
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    const landing=await f.landing(actor);assert.equal(landing.props.calendarCapture,true);
    const flags={calendarCapture:true,googleCalendar:true,googleEvent:actor==='student-a'};
    res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><div id="root"></div><script>window.__studentFlags='+JSON.stringify(flags)+'</script><script type="module" src="'+entry+'"></script>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'Content-Type':'application/javascript'}).end(script);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const raw=Buffer.concat(chunks),contentType=String(req.headers['content-type']??'');
   let body;
   if(raw.length&&contentType.startsWith('multipart/form-data'))body=await new Response(raw,{headers:{'content-type':contentType}}).formData();
   else if(raw.length)body=JSON.parse(raw.toString());
   requests.push({actor,path:url.pathname,method:req.method,body});
   let result={};
   if(url.pathname==='/api/student-workspace/google-calendar')result={phase:'connected',version:'read-version-a',account:'123456'};
   else if(url.pathname==='/api/student-workspace/google-event'&&req.method==='GET')result=eventView;
   else if(url.pathname==='/api/student-workspace/google-event'&&req.method==='POST'){
    const operation=body?.operation;
    if(operation==='review-capture'){
     if(staleNextGoogleReview){staleNextGoogleReview=false;res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'This review expired or changed. Select the attachment again.'}));return;}
     if(actor==='student-a'&&body.token==='opaque-capture-token'){result={phase:'review',version:'event-version-capture',source:'capture',fields:{title:'Open day',location:'Main Hall',start:'2027-06-19',end:'2027-06-20',zone:'UTC',allDay:true}};eventView=result;}
     else if(actor==='student-a'&&body.token==='timed-capture-token'){result={phase:'review',version:'event-version-capture',source:'capture',fields:{title:'Evening seminar',location:'Room 3',start:'2027-03-28T00:30:00.000Z',end:'2027-03-28T01:30:00.000Z',zone:'Europe/London',allDay:false}};eventView=result;}
     else {res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'This review expired or changed. Select the attachment again.'}));return;}
    }else if(operation==='discard'){result={phase:'empty',version:'event-version-empty'};eventView=result;}
    else {res.writeHead(500).end('Unexpected provider operation');return;}
   }else if(url.pathname==='/api/student-workspace/calendar-capture'&&req.method==='POST'){
    if(body instanceof FormData){const file=body.get('file'),timed=file instanceof File&&file.name==='timed-notice.txt';result={fields:timed?{title:'Evening seminar',start:'2027-03-28T00:30:00+00:00',end:'2027-03-28T01:30:00+00:00',timeZone:'Europe/London',allDay:false,location:'Room 3'}:{title:'Open day',start:'2027-06-19',end:'2027-06-20',timeZone:'UTC',allDay:true,location:'Main Hall'},question:null,source:{name:timed?'timed-notice.txt':'student-source.txt',fingerprint:'ab'.repeat(32)},expires:Date.now()+600_000,token:timed?'timed-capture-token':'opaque-capture-token',canCorrect:true};}
    else if(body?.operation==='export'){
     res.writeHead(200,{'Content-Type':'text/calendar; charset=utf-8'}).end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');return;
    }else if(body?.operation==='discard')result={ok:true};
    else {res.writeHead(409).end();return;}
   }
   res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result));
  }catch(e){res.writeHead(500).end(String(e));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());origin='http://localhost:'+server.address().port;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor){
  const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await context.addCookies([{name:'fixture',value:actor,url:origin,sameSite:'Lax',httpOnly:true}]);await page.goto(origin);return {context,page};
 }
 const a=await open('student-a'),b=await open('student-b');
 const captureA=a.page.getByRole('region',{name:'Review event file'}),googleA=a.page.getByRole('region',{name:'Create a Google Calendar event'});
 await a.page.waitForTimeout(500);assert.match(await a.page.locator('body').innerText(),/Event attachment/,JSON.stringify({errors,body:await a.page.locator('body').innerText()}));
 const attachment=page=>page.getByLabel('Event attachment');
 await attachment(a.page).setInputFiles({name:'student-source.txt',mimeType:'text/plain',buffer:Buffer.from('Student-private event notice')});
 await a.page.getByRole('button',{name:'Extract event for review'}).click();await captureA.getByText('Open day',{exact:true}).waitFor();
 assert.equal(await captureA.getByRole('button',{name:'Review for Google Calendar'}).count(),1);
 await captureA.getByRole('button',{name:'Review for Google Calendar'}).click();
 await googleA.getByText('2027-06-19 through 2027-06-20 (end date exclusive) · All day').waitFor();
 await googleA.getByText(/No event is written during review or authorization/).waitFor();
 await a.page.waitForFunction(()=>document.activeElement?.textContent==='Create one event');
 const submitted=requests.find(x=>x.path==='/api/student-workspace/google-event'&&x.method==='POST');
 assert.deepEqual(Object.keys(submitted.body).sort(),['operation','readVersion','token','version']);
 assert.deepEqual(submitted.body,{operation:'review-capture',token:'opaque-capture-token',readVersion:'read-version-a',version:'event-version-empty'});
 assert.equal(requests.some(x=>['authorize','create'].includes(x.body?.operation)),false);
 assert.equal(requests.some(x=>x.body&&JSON.stringify(x.body).includes('Student-private event notice')),false);
 await googleA.getByRole('button',{name:'Cancel event review'}).click();await googleA.getByRole('button',{name:'New calendar event'}).waitFor();
 await captureA.getByRole('button',{name:'Discard review'}).click();await attachment(a.page).waitFor();
 await attachment(a.page).setInputFiles({name:'timed-notice.txt',mimeType:'text/plain',buffer:Buffer.from('A timed event notice')});
 await a.page.getByRole('button',{name:'Extract event for review'}).click();await captureA.getByText('Evening seminar',{exact:true}).waitFor();
 await captureA.getByRole('button',{name:'Review for Google Calendar'}).click();
 const timedDisplay=await a.page.evaluate(()=>{
  const start=new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeStyle:'long',timeZone:'Europe/London'}).format(new Date('2027-03-28T00:30:00.000Z'));
  const end=new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeStyle:'long',timeZone:'Europe/London'}).format(new Date('2027-03-28T01:30:00.000Z'));
  return start+' to '+end+' · Europe/London';
 });
 await googleA.getByText(timedDisplay,{exact:true}).waitFor();
 await googleA.getByRole('button',{name:'Cancel event review'}).click();await captureA.getByRole('button',{name:'Discard review'}).click();await attachment(a.page).waitFor();
 await attachment(a.page).setInputFiles({name:'changed-notice.txt',mimeType:'text/plain',buffer:Buffer.from('A changed event notice')});
 await a.page.getByRole('button',{name:'Extract event for review'}).click();await captureA.getByText('Open day',{exact:true}).waitFor();
 // The next source is deliberately stale, so the capture review and its local export remain available.
 staleNextGoogleReview=true;
 await captureA.getByRole('button',{name:'Review for Google Calendar'}).click();await a.page.getByRole('alert').filter({hasText:'expired or changed'}).waitFor();
 assert.equal(await captureA.getByRole('button',{name:'Approve and download .ics'}).count(),1);
 const download=a.page.waitForEvent('download');await captureA.getByRole('button',{name:'Approve and download .ics'}).click();assert.equal((await download).suggestedFilename(),'oron-event.ics');
 const captureB=b.page.getByRole('region',{name:'Review event file'});
 await attachment(b.page).setInputFiles({name:'student-b.txt',mimeType:'text/plain',buffer:Buffer.from('Another event')});
 await b.page.getByRole('button',{name:'Extract event for review'}).click();await captureB.getByText('Open day',{exact:true}).waitFor();
 assert.equal(await captureB.getByRole('button',{name:'Review for Google Calendar'}).count(),0);
 assert.equal(await captureB.getByRole('button',{name:'Approve and download .ics'}).count(),1);
 assert.equal(requests.filter(x=>x.path==='/api/student-workspace/google-event'&&x.method==='POST').length,5);
 assert.deepEqual(errors,[]);
});
