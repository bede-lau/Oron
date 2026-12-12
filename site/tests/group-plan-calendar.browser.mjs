import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {googleFixture,eventApi} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('an unanimously agreed group plan opens an exact private review and preserves existing or unresolved event reviews',{timeout:60_000},async t=>{
 const entry='/group-calendar-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'group-calendar-browser',resolveId(id){if(id===entry)return '\0group-calendar-browser';},
   load(id){if(id==='\0group-calendar-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import {GroupBoard} from '/app/group-coordination/group-board.tsx';import StudentGoogleCalendar from '/app/student-google-calendar.tsx';const root=createRoot(document.getElementById('root'));if(location.pathname.startsWith('/group/')){const id=decodeURIComponent(location.pathname.split('/').pop());const initial=await(await fetch('/api/group-coordination/'+id)).json();root.render(React.createElement(GroupBoard,{initial,actor:document.body.dataset.actor}));}else root.render(React.createElement(StudentGoogleCalendar,{canCreate:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 let f,origin;const calls=[];
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/group/'+group.id||url.pathname==='/'){
    res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><body data-actor="'+actor+'"><div id="root"></div><script type="module" src="'+entry+'"></script></body>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'Content-Type':'application/javascript'}).end(js);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const raw=Buffer.concat(chunks).toString(),body=raw?JSON.parse(raw):undefined;
   if(url.pathname===eventApi&&req.method==='POST')calls.push(body);
   const response=await f.request(actor,url.pathname+url.search,req.method,body);
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(await response.text());
  }catch(e){res.writeHead(500,{'content-type':'text/plain'}).end(String(e));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());origin='http://localhost:'+server.address().port;
 f=googleFixture(origin);f.enableWrites();t.after(f.close);
 Object.assign(f.config,{GROUP_COORDINATION_PREVIEW:'true',GROUP_COORDINATION_PILOT_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 await f.connect('student-a','100000000000001001');
 const post=async(actor,path,body)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json()};};
 const initial=await post('student-a','/api/group-coordination',{title:'Physics revision'});assert.equal(initial.status,201);const group={id:initial.data.id};
 const change=async(actor,input)=>{const current=await(await f.request(actor,'/api/group-coordination/'+group.id)).json();const result=await post(actor,'/api/group-coordination/'+group.id,{...input,revision:current.revision});assert.equal(result.status,200,`group setup operation ${input.operation} failed`);return result;};
 const staleRevision=initial.data.revision;
 await change('student-a',{operation:'invite',participant:'student-b'});
 await change('student-b',{operation:'join'});
 const day=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10),start=Date.parse(day+'T16:00:00Z'),end=Date.parse(day+'T18:00:00Z');
 assert.equal((await change('student-a',{operation:'share-availability',start,end})).status,200);assert.equal((await change('student-b',{operation:'share-availability',start,end})).status,200);
 assert.equal((await change('student-a',{operation:'propose-plan',title:'Physics problem session',start:start+15*60_000,end:start+75*60_000,format:'in-person',place:'Library Room 2'})).status,200);
 assert.equal((await change('student-a',{operation:'accept-plan',planId:(await(await f.request('student-a','/api/group-coordination/'+group.id)).json()).plan.id})).status,200);
 assert.equal((await change('student-b',{operation:'accept-plan',planId:(await(await f.request('student-b','/api/group-coordination/'+group.id)).json()).plan.id})).status,200);
 const read=await f.status('student-a');
 const stale=await post('student-a',eventApi,{operation:'review-group-plan',groupId:group.id,groupRevision:staleRevision,planId:(await(await f.request('student-a','/api/group-coordination/'+group.id)).json()).plan.id,readVersion:read.version,version:null});
 assert.equal(stale.status,409,'an old group revision cannot become a calendar draft');
 const manual={title:'My manually written event',location:'Lab 2',start:day+'T13:00',end:day+'T14:00',zone:'UTC'};
 const manualReview=await post('student-a',eventApi,{operation:'review',readVersion:read.version,version:null,fields:manual});assert.equal(manualReview.status,200);
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const context=await browser.newContext(),page=await context.newPage();await context.addCookies([{name:'fixture',value:'student-a',url:origin,sameSite:'Lax',httpOnly:true}]);
 await page.goto(origin+'/group/'+group.id);const button=page.getByRole('button',{name:'Review a private copy in Google Calendar'});await button.waitFor();
 assert.equal(await page.getByRole('link',{name:'Open my Google Calendar workspace'}).count(),0);
 await button.click();await page.getByRole('status').filter({hasText:'already have an event review in progress'}).waitFor();
 assert.equal(calls.filter(x=>x.operation==='review-group-plan').length,0,'the manual review is never overwritten');
 await page.getByRole('link',{name:'Open my Google Calendar workspace'}).click();
 const event=page.getByRole('region',{name:'Create a Google Calendar event'});await event.getByText(manual.title,{exact:true}).waitFor();
 assert.equal(await event.getByRole('button',{name:'Edit details'}).count(),1);
 await event.getByRole('button',{name:'Cancel event review'}).click();await event.getByRole('button',{name:'New calendar event'}).waitFor();
 await page.goto(origin+'/group/'+group.id);await page.getByRole('button',{name:'Review a private copy in Google Calendar'}).click();
 await page.waitForURL('**/#student-google-calendar');
 const review=page.getByRole('region',{name:'Create a Google Calendar event'});
 await review.getByText('Physics problem session',{exact:true}).waitFor();
 await review.getByText('In person · Library Room 2',{exact:true}).waitFor();
 await review.getByText(day+' '+ '16:15:00 to '+day+' 17:15:00 · UTC',{exact:true}).waitFor();
 await review.getByText(/Private visibility · No guests or alerts/).waitFor();
 await review.getByText('Private copy of an agreed group plan',{exact:true}).waitFor();
 assert.equal(await review.getByRole('button',{name:'Edit details'}).count(),0,'only the group board can change plan details');
 assert.equal(await review.getByRole('button',{name:'Authorize this event with Google'}).count(),1,'authorization remains a separate explicit action');
 assert.equal(f.inserts.length,0,'reviewing a group plan does not create an event');
 assert.equal(calls.filter(x=>x.operation==='review-group-plan').length,1);
 const body=calls.find(x=>x.operation==='review-group-plan');assert.deepEqual(Object.keys(body).sort(),['groupId','groupRevision','operation','planId','readVersion','version'].sort());
 assert.equal(body.groupId,group.id);assert.equal(body.groupRevision,(await(await f.request('student-a','/api/group-coordination/'+group.id)).json()).revision);
 assert.equal((await f.request('student-b',eventApi)).status,200);assert.equal((await(await f.request('student-b',eventApi)).json()).phase,'empty');
 await page.route('https://accounts.google.com/**',async route=>{
  const auth=new URL(route.request().url());assert.equal(auth.pathname,'/o/oauth2/v2/auth');assert.equal(auth.searchParams.get('redirect_uri'),origin+eventApi+'/callback');
  const callback=f.approvalPath(auth,'100000000000001001');await route.fulfill({contentType:'text/html',body:'<a href="'+origin+callback.replaceAll('&','&amp;')+'">Approve synthetic Google account</a>'});
 });
 await review.getByRole('button',{name:'Authorize this event with Google'}).click();await page.getByRole('link',{name:'Approve synthetic Google account'}).click();
 await review.getByRole('button',{name:'Confirm and create event'}).waitFor();f.loseInsert(true);f.hideRead(true);
 await review.getByRole('button',{name:'Confirm and create event'}).click();await review.getByText(/Creation is unverified/).waitFor();
 assert.equal(f.inserts.length,1,'the explicit create request reaches only the synthetic provider');
 assert.equal(f.inserts[0].body.location,'In person · Library Room 2');
 await page.goto(origin+'/group/'+group.id);await page.getByRole('button',{name:'Review a private copy in Google Calendar'}).click();
 await page.getByRole('status').filter({hasText:'already have an event review in progress'}).waitFor();
 assert.equal(calls.filter(x=>x.operation==='review-group-plan').length,1,'checking state is never replaced by another group draft');
 assert.equal((await(await f.request('student-a',eventApi)).json()).phase,'checking');
});

test('historical private group review keeps group details fixed across authorization phases',{timeout:60_000},async t=>{
 const entry='/group-review-authority-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'group-review-authority-fixture',resolveId(id){if(id===entry)return '\0group-review-authority-fixture';},
  load(id){if(id==='\0group-review-authority-fixture')return `import React from 'react';import {createRoot} from 'react-dom/client';import StudentGoogleEvent from '/app/student-google-event.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentGoogleEvent,{readVersion:'fixture-read',account:'000001'}));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const page=await browser.newPage();page.setDefaultTimeout(4000);
 const fields={title:'Agreed laboratory session',location:'Fixture room',zone:'UTC',start:'2027-02-04T15:00:00',end:'2027-02-04T16:00:00'};
 const operations=[];let state;
 await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**'+eventApi,route=>{
  operations.push(route.request().method());
  return route.fulfill({json:state});
 });
 for(const phase of ['review','oauth','ready','rejected']){
  state={phase,version:'fixture-review-'+phase,source:'group-plan',fields};
  await page.goto('http://localhost/');
  const region=page.getByRole('region',{name:'Create a Google Calendar event'});
  await region.getByText(fields.title,{exact:true}).waitFor();
  assert.equal(await region.getByRole('button',{name:'Edit details',exact:true}).count(),0,phase);
  if(phase==='rejected'){
   assert.match(await region.innerText(),/Return to your group to review the current plan/);
  }else{
   assert.match(await region.innerText(),/update the plan on the group board/);
   assert.equal(await region.getByRole('button',{name:phase==='ready'?'Confirm and create event':'Authorize this event with Google',exact:true}).count(),1,phase);
  }
 }
 state={phase:'review',version:'fixture-manual-review',fields};
 await page.goto('http://localhost/');
 const manual=page.getByRole('region',{name:'Create a Google Calendar event'});
 await manual.getByText(fields.title,{exact:true}).waitFor();
 await manual.getByRole('button',{name:'Edit details',exact:true}).click();
 assert.equal(await manual.getByLabel('Event title').inputValue(),fields.title);
 assert.deepEqual(operations,['GET','GET','GET','GET','GET']);
});
