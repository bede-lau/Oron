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

test('students explicitly select one Premier League team for final scores or future kickoff updates', {timeout:60_000},async t=>{
 const f=await studentTelegramFixture();t.after(f.close);Object.assign(env,{STUDENT_PUBLIC_WATCH_PARTICIPANTS:JSON.stringify(['student-a','student-b'])});
 const entry='/premier-league-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{name:'premier-league-watch-fixture',resolveId(id){if(id===entry)return '\0premier-league-watch';},load(id){if(id==='\0premier-league-watch')return `import React from 'react';import {createRoot} from 'react-dom/client';import Watches from '/app/student-public-watches.tsx';createRoot(document.getElementById('root')).render(React.createElement(Watches,{telegram:true}));`;}}],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 let now=Date.parse('2026-12-01T12:00:00Z');const season=2026,roster=Array.from({length:20},(_,index)=>({teamId:index+1,teamName:index===0?'Chelsea':'Fixture Team '+(index+1),shortName:index===0?'Chelsea':'Team '+(index+1)}));
 let rosterReads=0,failRoster=false,heldRoster,fixtureKickoff='2026-12-04T20:00:00Z',fixtureMarker='2026-12-01T10:00:00';
 const priorFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url==='https://api.openligadb.de/getavailableteams/pl/'+season){rosterReads++;if(failRoster)return new Response('unavailable',{status:503,headers:{'content-type':'text/plain'}});return Response.json(roster);}
  if(url==='https://api.openligadb.de/getcurrentgroup/pl')return Response.json({groupOrderID:14,groupID:14,groupName:'Matchday 14'});
  if(url==='https://api.openligadb.de/getlastchangedate/pl/'+season+'/14'||url==='https://api.openligadb.de/getlastchangedate/pl/'+season+'/13')return Response.json('2026-12-01T10:00:00');
  if(url==='https://api.openligadb.de/getlastchangedate/pl/'+season+'/15')return Response.json(fixtureMarker);
  if(url==='https://api.openligadb.de/getmatchdata/pl/'+season+'/14')return Response.json([{matchID:7001,leagueName:'Premier League 2026/2027',group:{groupOrderID:14},matchIsFinished:true,matchDateTimeUTC:'2026-11-29T15:00:00Z',team1:{teamId:1,teamName:'Chelsea'},team2:{teamId:2,teamName:'Fixture Team 2'},matchResults:[{resultTypeKind:'After90Minutes',pointsTeam1:2,pointsTeam2:1}]}]);
  if(url==='https://api.openligadb.de/getmatchdata/pl/'+season+'/15')return Response.json([{matchID:7002,leagueName:'Premier League 2026/2027',group:{groupOrderID:15},matchIsFinished:false,matchDateTimeUTC:fixtureKickoff,team1:{teamId:1,teamName:'Chelsea'},team2:{teamId:3,teamName:'Fixture Team 3'},matchResults:[]}]);
  if(url==='https://api.openligadb.de/getmatchdata/pl/'+season+'/13')return Response.json([]);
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
   const held=actor==='student-b'&&url.pathname==='/api/student-workspace/premier-league-teams'?heldRoster:null;
   held?.start();
   try{
    const response=await f.request(actor,url.pathname,request.method(),input);
    if(held)await held.release;
    const delivery=route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    if(held)await delivery.catch(()=>{});else await delivery;
   }finally{held?.settle();}
  });
  await page.goto('https://student.example.test/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 await a.getByLabel('Watch source').selectOption('premier-league-results');
 assert.equal(rosterReads,0,'mount and source selection do not read the roster');
 await a.getByRole('button',{name:'Load Premier League teams'}).click();
 await a.getByLabel('Premier League team').selectOption('1');
 await a.getByText(/Season 2026 roster checked/).waitFor();assert.equal(rosterReads,1);
 await a.getByRole('button',{name:'Review Premier League results watch'}).click();
 const review=a.getByRole('region',{name:'Review Premier League results watch'});
 await review.getByText(/Chelsea.*Season 2026\/27/).waitFor();await review.getByText(/current and previous matchweeks only/).waitFor();await review.getByText(/ODbL 1.0/).waitFor();
 const reviewRequest=requests.find(request=>request.actor==='student-a'&&request.path==='/api/student-workspace/watches'&&request.input?.operation==='review');
 assert.deepEqual(reviewRequest?.input,{operation:'review',source:'premier-league-results',teamId:1,hours:6,telegram:false});
 await review.getByRole('button',{name:'Confirm watch'}).click();
 const card=a.getByRole('article',{name:'Chelsea'});await card.getByText('Awaiting first check').waitFor();
 await b.reload();assert.equal(await b.getByRole('article',{name:'Chelsea'}).count(),0);
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');await tickStudentWatches('private-owner',now);
 await a.getByRole('button',{name:'Refresh watch status'}).click();
 const finals=card.getByRole('list',{name:'Latest Premier League final scores'}),score=finals.getByRole('link',{name:'Chelsea 2–1 Fixture Team 2'});
 assert.equal(await score.getAttribute('href'),'https://api.openligadb.de/getmatchdata/7001');await finals.getByText(/Final.*Played 29 Nov 2026.*OpenLigaDB/).waitFor();
 const lateRoster=Promise.withResolvers(),startedRoster=Promise.withResolvers(),sentRoster=Promise.withResolvers();
 heldRoster={release:lateRoster.promise,start:startedRoster.resolve,settle:sentRoster.resolve};
 try{
  await b.getByLabel('Watch source').selectOption('premier-league-results');
  await b.getByRole('button',{name:'Load Premier League teams'}).click();
  await startedRoster.promise;
  await b.getByRole('status').getByText('Loading Premier League teams…').waitFor();
  await b.getByLabel('Watch source').selectOption('page');
 }finally{heldRoster=undefined;lateRoster.resolve();}
 await sentRoster.promise;
 assert.equal(await b.getByLabel('Premier League team').count(),0,'a late roster cannot populate a changed source');
 await b.getByLabel('Watch source').selectOption('premier-league-results');now+=21_000;failRoster=true;await b.getByRole('button',{name:'Load Premier League teams'}).click();await b.getByRole('alert').getByText(/OpenLigaDB could not verify/).waitFor();assert.equal(await b.getByRole('button',{name:'Review Premier League results watch'}).isDisabled(),true);
 failRoster=false;
 now+=61_000;
 await a.getByLabel('Watch source').selectOption('premier-league-fixtures');
 assert.deepEqual(await a.getByLabel('Check frequency').locator('option').allTextContents(),['Every 6 hours','Every 24 hours']);
 await a.getByRole('button',{name:'Load Premier League teams'}).click();await a.getByLabel('Premier League team').selectOption('1');
 await a.getByRole('button',{name:'Review Premier League fixtures watch'}).click();
 const fixtureReview=a.getByRole('region',{name:'Review Premier League fixtures watch'});
 await fixtureReview.getByText(/Chelsea.*Season 2026\/27/).waitFor();await fixtureReview.getByText(/OpenLigaDB is community-maintained, and fixture times can change or arrive late\./).waitFor();
 const fixtureReviewRequest=requests.findLast(request=>request.actor==='student-a'&&request.path==='/api/student-workspace/watches'&&request.input?.operation==='review');
 assert.deepEqual(fixtureReviewRequest?.input,{operation:'review',source:'premier-league-fixtures',teamId:1,hours:6,telegram:false});
 await fixtureReview.getByRole('button',{name:'Confirm watch'}).click();
 const fixtureCard=a.getByRole('article',{name:'Chelsea'}).filter({hasText:'upcoming fixtures and kickoff changes from the current and next matchweeks'});await fixtureCard.getByText('Awaiting first check').waitFor();
 await b.reload();assert.equal(await b.getByRole('article',{name:'Chelsea'}).count(),0,'a peer cannot see the saved fixture watch');
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();await fixtureCard.getByText('Baseline saved').waitFor();
 const fixtures=fixtureCard.getByRole('list',{name:'Latest Premier League fixtures and kickoff changes'}),upcoming=fixtures.getByRole('link',{name:'Chelsea v Fixture Team 3'});
 assert.equal(await upcoming.getAttribute('href'),'https://api.openligadb.de/getmatchdata/7002');await fixtures.getByText(/Upcoming fixture.*4 Dec 2026.*20:00.*London.*OpenLigaDB/).waitFor();
 fixtureKickoff='2026-12-04T21:00:00Z';fixtureMarker='2026-12-01T10:01:00';now+=6*3600_000+21_000;
 await tickStudentWatches('private-owner',now);await a.getByRole('button',{name:'Refresh watch status'}).click();
 await fixtures.getByText(/Kickoff changed from.*4 Dec 2026.*20:00.*to.*4 Dec 2026.*21:00.*London/).waitFor();
});
