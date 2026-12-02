import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {contentApi,mailApi,googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('signed students open, summarize and review a calendar event from only the selected Gmail message',{timeout:60_000},async t=>{
 const entry='/student-gmail-content-fixture.js';
 const built=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-gmail-content-browser',resolveId(id){if(id===entry)return '\0student-gmail-content-browser';},
  load(id){if(id==='\0student-gmail-content-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentGoogleCalendar from '/app/student-google-calendar.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentGoogleCalendar,{gmail:true,calendarCapture:true}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(built)?built[0]:built).output.find(chunk=>chunk.isEntry).code;
 let f,origin;
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){res.writeHead(200,{'content-type':'text/html'}).end('<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>');return;}
   if(url.pathname===entry){res.writeHead(200,{'content-type':'application/javascript'}).end(js);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=Buffer.concat(chunks).toString(),payload=body?JSON.parse(body):undefined;
   const response=await f.request(actor,url.pathname+url.search,req.method,payload),text=await response.text();
   if(res.destroyed)return;
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(text);
  }catch(error){if(!res.destroyed)res.writeHead(500).end(error instanceof Error?error.message:'Fixture route failed');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 origin='http://localhost:'+server.address().port;f=googleFixture(origin);f.enableMail();f.enableContent();f.allowGoals(['student-a','student-b']);t.after(f.close);
 Object.assign(f.config,{STUDENT_GMAIL_SUMMARY_MODEL:'gpt-6.1-terra',OPENAI_API_KEY:'fixture-summary-key',STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-a","student-b"]'});
 const modelRequests=[];let delayedModel;
 const fixtureFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.href==='https://api.openai.com/v1/responses'){
   const payload=JSON.parse(String(init?.body));modelRequests.push(payload);
   if(delayedModel){delayedModel.started();return delayedModel.response;}
   return Response.json({id:'fixture-summary',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'The sender asks you to keep the review notes unchanged.'}]}]});
  }
  return fixtureFetch(input,init);
 };
 async function connectMail(actor,sub){
  const start=await f.request(actor,mailApi,'POST',{operation:'start'});assert.equal(start.status,200);
  const auth=new URL((await start.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,mailApi)).json();assert.equal(review.phase,'review');
  assert.equal((await f.request(actor,mailApi,'POST',{operation:'confirm',version:review.version})).status,200);
  assert.equal((await (await f.request(actor,mailApi)).json()).phase,'connected');
 }
 await connectMail('student-a','100000000000001001');await connectMail('student-b','100000000000002002');
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],requests=[];let dropCommitmentConfirmReply=false;
 async function open(actor,sub,existingContext){
  const context=existingContext??await browser.newContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await context.addCookies([{name:'fixture',value:actor,url:origin,sameSite:'Lax',httpOnly:true}]);
  await page.route('https://accounts.google.com/**',route=>{
   const auth=new URL(route.request().url()),scope=auth.searchParams.get('scope')||'';
   assert.ok(scope.includes('/gmail.metadata')||scope.includes('/gmail.readonly'),'Google consent remains on a Gmail read-only OAuth lane');
   const callback=f.approvalPath(auth,sub);
   return route.fulfill({contentType:'text/html',body:'<a href="'+origin+callback.replaceAll('&','&amp;')+'">Approve synthetic Google account</a>'});
  });
  await page.route('**/api/student-workspace/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(path.endsWith('/callback'))return route.continue();
   const body=req.postData()?req.postDataJSON():undefined;
   const response=await f.request(actor,path,req.method(),body),text=await response.text();
   requests.push({actor,path,body,status:response.status,text});
   if(dropCommitmentConfirmReply&&actor==='student-a'&&path===contentApi&&body?.operation==='confirmBodyCommitment'&&response.ok){dropCommitmentConfirmReply=false;await route.abort('failed');return;}
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:text}).catch(()=>{});
  });
  await page.goto(origin);return {actor,context,page,panel:page.getByRole('region',{name:'Student Gmail Inbox'})};
 }
 const a=await open('student-a','100000000000001001'),b=await open('student-b','100000000000002002');
 t.after(()=>{void a.context.close();void b.context.close();});
 try{await a.panel.getByRole('button',{name:'Read Inbox headers'}).waitFor({timeout:8000});await b.panel.getByRole('button',{name:'Read Inbox headers'}).waitFor({timeout:8000});}
 catch{throw new Error('Gmail metadata link was not visible; page='+await a.page.locator('body').innerText()+' requests='+JSON.stringify(requests.filter(call=>call.actor==='student-a').map(call=>({path:call.path,body:call.body,status:call.status,text:call.text.slice(0,250)}))));}
 await a.panel.getByRole('button',{name:'Read Inbox headers'}).click();await b.panel.getByRole('button',{name:'Read Inbox headers'}).click();
 const resultsA=a.panel.getByRole('region',{name:'Inbox results'}),resultsB=b.panel.getByRole('region',{name:'Inbox results'});
 await resultsA.getByText('Review <b>notes</b>',{exact:true}).waitFor();await resultsB.getByText('Review <b>notes</b>',{exact:true}).waitFor();
 const responseA=requests.findLast(call=>call.actor==='student-a'&&call.path===mailApi&&call.body?.operation==='read');
 assert.ok(responseA,'the browser should call the real signed Inbox read route');
 assert.ok(JSON.parse(responseA.text).headers.find(header=>header.subject==='Review <b>notes</b>')?.contentSelection,'the exact selected Inbox header should carry its opaque contentSelection');
 assert.equal(f.contentCalls.length,0,'Inbox header reads never fetch a message body');
 const selectMessage=async student=>{
  const results=student.panel.getByRole('region',{name:'Inbox results'}),latest=requests.findLast(call=>call.actor===student.actor&&call.path===mailApi&&call.body?.operation==='read'),headers=JSON.parse(latest.text).headers,index=headers.findIndex(header=>header.subject==='Review <b>notes</b>');
  assert.notEqual(index,-1,'selected message must be present in the signed Inbox headers');
  const row=results.getByRole('listitem').nth(index);
  await row.getByRole('button',{name:'Select this message to read'}).click();
  return results.getByRole('region',{name:'Selected Gmail message content'});
 };
 let contentA=await selectMessage(a);
 await contentA.getByRole('button',{name:'Connect to read this message'}).click();
 await a.page.getByRole('link',{name:'Approve synthetic Google account'}).click();
 try{await a.panel.getByRole('button',{name:'Read Inbox headers'}).waitFor({timeout:8000});}
 catch{throw new Error('OAuth return did not restore Inbox controls; URL='+a.page.url()+' page='+await a.page.locator('body').innerText()+' requests='+JSON.stringify(requests.filter(call=>call.actor==='student-a').map(call=>({path:call.path,body:call.body,status:call.status,text:call.text.slice(0,250)}))));}
 await a.panel.getByRole('button',{name:'Read Inbox headers'}).click();
 await a.panel.getByRole('region',{name:'Inbox results'}).getByText('Review <b>notes</b>',{exact:true}).waitFor();
 contentA=await selectMessage(a);
 await contentA.getByText(/Google’s permission can read your mailbox/).waitFor();
 assert.equal(f.contentCalls.length,0,'OAuth permission confirmation alone never reads message content');
 await contentA.getByRole('button',{name:'Confirm message access'}).click();
 await contentA.getByLabel('I consent to Oron reading this selected message now.').waitFor();
 assert.equal(f.contentCalls.length,0,'connecting content permission does not auto-load a message');
 await contentA.getByLabel('I consent to Oron reading this selected message now.').check();
 assert.equal(f.contentCalls.length,0,'checking consent is separate from the explicit read action');
 assert.equal(await contentA.getByLabel('Message body').count(),0);
 await contentA.getByRole('button',{name:'Read this message'}).click();
 const bodyA=contentA.getByLabel('Message body');await bodyA.getByText('Private message for 100000000000001001',{exact:false}).waitFor();
 assert.match(await bodyA.innerText(),/Keep <b>this literal<\/b>\./);
 assert.equal(await bodyA.locator('b').count(),0,'message body markup is rendered as literal text');
 assert.equal(await resultsB.getByLabel('Message body').count(),0,'one student cannot see another student’s selected message');
 assert.equal(await resultsB.getByLabel('Selected message summary').count(),0,'one student cannot see another student’s summary');
 const read=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='readContent');
 assert.ok(read);assert.equal(read.body.consent,'read');
 const inboxRead=requests.findLast(call=>call.actor==='student-a'&&call.path===mailApi&&call.body?.operation==='read');
 assert.ok(inboxRead);assert.equal(read.body.selection,JSON.parse(inboxRead.text).headers.find(header=>header.subject==='Review <b>notes</b>').contentSelection);
 assert.deepEqual(Object.keys(read.body).sort(),['consent','metadataVersion','operation','selection','version']);
 assert.ok(read.body.metadataVersion);assert.ok(read.body.version);
 assert.equal(f.contentCalls.length,1,'only the explicit read action reaches the selected-message provider read');
 const readPayload=JSON.parse(read.text);assert.equal(typeof readPayload.summaryProof,'string','configured summary access returns an opaque receipt for this checked body');
 const summaryConsent=contentA.getByLabel('I consent to sending this selected message’s text to OpenAI for a summary now.');
 await summaryConsent.waitFor();assert.equal(modelRequests.length,0,'reading a message does not call OpenAI');
 await summaryConsent.check();assert.equal(modelRequests.length,0,'summary consent is separate from the explicit summary action');
 await contentA.getByRole('button',{name:'Summarize this message'}).click();
 const summaryA=contentA.getByLabel('Selected message summary');await summaryA.waitFor();
 assert.match(await summaryA.innerText(),/The sender asks you to keep the review notes unchanged\./);
 assert.match(await summaryA.innerText(),/Source checked/);
 assert.equal(modelRequests.length,1,'only the explicit summary action reaches synthetic OpenAI');
 assert.equal(modelRequests[0].input,'Private message for 100000000000001001\nKeep <b>this literal</b>.','OpenAI receives only the selected plain-text body');
 assert.equal(modelRequests[0].store,false,'the provider request disables response storage');
 const summaryCall=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='summarizeContent');
 assert.ok(summaryCall);assert.equal(summaryCall.body.consent,'summarize');
 assert.deepEqual(Object.keys(summaryCall.body).sort(),['consent','metadataVersion','operation','selection','summaryProof','version']);
 assert.equal(summaryCall.body.summaryProof,readPayload.summaryProof);

 const calendarPath='/api/student-workspace/calendar-capture';
 assert.ok(readPayload.calendarProof);
 assert.notEqual(readPayload.calendarProof,readPayload.summaryProof);
 assert.equal(requests.filter(call=>call.path===calendarPath).length,0);
 const captureResponse=a.page.waitForResponse(response=>new URL(response.url()).pathname===calendarPath);
 await contentA.getByRole('button',{name:'Review a calendar event from this email'}).click();
 assert.equal((await captureResponse).status(),200);
 const eventReview=contentA.getByRole('region',{name:'Calendar event from Gmail'});
 await eventReview.getByLabel('Event title').fill('Reviewed study session');
 await eventReview.getByLabel('Start with UTC offset').fill('2026-12-03T14:00:00+00:00');
 await eventReview.getByLabel('End with UTC offset').fill('2026-12-03T15:00:00+00:00');
 await eventReview.getByLabel('Event time zone').fill('Europe/London');
 const capture=requests.find(call=>call.path===calendarPath);
 assert.deepEqual(capture.body,{operation:'captureGmailMessage',calendarProof:readPayload.calendarProof});
 assert.equal(requests.filter(call=>call.path===calendarPath).length,1);
 assert.equal(modelRequests.length,1,'calendar capture does not send Gmail content to OpenAI');
 assert.equal(await b.panel.getByRole('region',{name:'Calendar event from Gmail'}).count(),0);
 await eventReview.getByRole('button',{name:'Review corrected event'}).click();
 await eventReview.getByText('Reviewed study session',{exact:true}).waitFor();
 const downloaded=a.page.waitForEvent('download');
 await eventReview.getByRole('button',{name:'Approve and download .ics'}).click();
 const eventFile=await downloaded;
 assert.equal(eventFile.suggestedFilename(),'oron-event.ics');
 const eventText=await readFile(await eventFile.path(),'utf8');
 assert.match(eventText,/SUMMARY:Reviewed study session/);
 assert.doesNotMatch(eventText,/Private message|100000000000001001/);
 assert.equal(f.inserts.length,0,'an explicit file download does not write to Google Calendar');

 const second=await open('student-a','100000000000001001',a.context);
 await second.panel.getByRole('button',{name:'Read Inbox headers'}).click();
 const secondResults=second.panel.getByRole('region',{name:'Inbox results'});
 await secondResults.getByText('Review <b>notes</b>',{exact:true}).waitFor();
 const secondContent=await selectMessage(second);
 await secondContent.getByLabel('I consent to Oron reading this selected message now.').waitFor();
 await secondContent.getByLabel('I consent to Oron reading this selected message now.').check();
 await contentA.getByRole('button',{name:'Close message'}).click();
 const reopened=await selectMessage(a);
 await reopened.getByLabel('I consent to Oron reading this selected message now.').check();
 await reopened.getByRole('button',{name:'Read this message'}).click();
 await reopened.getByLabel('Message body').waitFor();
 await reopened.getByLabel('I consent to sending this selected message’s text to OpenAI for a summary now.').check();
 let selectionStartedResolve,selectionReleaseResolve;
 const selectionStarted=new Promise(resolve=>{selectionStartedResolve=resolve;}),selectionRelease=new Promise(resolve=>{selectionReleaseResolve=resolve;});
 delayedModel={started:()=>selectionStartedResolve(),response:selectionRelease};
 await reopened.getByRole('button',{name:'Summarize this message'}).click();await selectionStarted;
 await resultsA.getByRole('listitem').nth(1).getByRole('button',{name:'Select this message to read'}).click();
 const changedSelection=resultsA.getByRole('region',{name:'Selected Gmail message content'});
 await changedSelection.getByRole('button',{name:'Read this message'}).waitFor();
 selectionReleaseResolve(Response.json({id:'fixture-selection-summary',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'WRONG MESSAGE SUMMARY'}]}]}));delayedModel=undefined;await a.page.waitForTimeout(50);
 assert.equal(await changedSelection.getByLabel('Message body').count(),0,'changing the selected header clears the previous message');
 assert.equal(await changedSelection.getByLabel('Selected message summary').count(),0,'a summary that returns after selection changes is discarded');
 const pendingContent=await selectMessage(a);
 await pendingContent.getByLabel('I consent to Oron reading this selected message now.').waitFor();
 await pendingContent.getByLabel('I consent to Oron reading this selected message now.').check();
 await pendingContent.getByRole('button',{name:'Read this message'}).click();
 await pendingContent.getByLabel('Message body').waitFor();
 await pendingContent.getByLabel('I consent to sending this selected message’s text to OpenAI for a summary now.').check();
 let startedResolve,releaseResolve;const started=new Promise(resolve=>{startedResolve=resolve;}),release=new Promise(resolve=>{releaseResolve=resolve;});
 delayedModel={started:()=>startedResolve(),response:release};
 await pendingContent.getByRole('button',{name:'Summarize this message'}).click();await started;
 await secondContent.getByRole('button',{name:'Read this message'}).click();
 await secondContent.getByLabel('Message body').waitFor();
 await secondContent.getByRole('button',{name:'Disconnect message access'}).click();
 await secondContent.getByRole('button',{name:'Confirm disconnect'}).click();
 await pendingContent.getByRole('button',{name:'Connect to read this message'}).waitFor();
 releaseResolve(Response.json({id:'fixture-late-summary',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'LATE SUMMARY'}]}]}));delayedModel=undefined;await a.page.waitForTimeout(50);
 assert.equal(await resultsA.getByLabel('Message body').count(),0,'message content is cleared after another tab revokes access');
 assert.equal(await resultsA.getByLabel('Selected message summary').count(),0,'a summary that returns after another tab revokes access is discarded');
 await a.panel.getByRole('button',{name:'Read Inbox headers'}).click();
 await a.panel.getByRole('button',{name:'Connect Gmail search access'}).click();
 await a.page.getByRole('link',{name:'Approve synthetic Google account'}).click();
 await a.panel.getByRole('button',{name:'Confirm Gmail search access'}).click();
 await a.panel.getByLabel('Gmail search query').fill('Review');
 await a.panel.getByRole('button',{name:'Search Inbox',exact:true}).click();
 const searchResults=a.panel.getByRole('region',{name:'Gmail search results'});
 await searchResults.getByRole('button',{name:'Select this message to read'}).first().click();
 const commitmentDate=new Date(Date.now()+7*24*60*60*1000).toISOString().slice(0,10),commitmentText='Maya asked me to share the seminar slides by '+commitmentDate+'.';
 let changedCommitmentBody=false;
 f.atContentRead((url,sub)=>{
  if(!url.pathname.endsWith('/m20'))return;
  const body=changedCommitmentBody?'Maya changed the seminar request.':commitmentText;
  return Response.json({id:'m20',labelIds:['INBOX'],internalDate:String(Date.UTC(2026,10,25,8,20)),payload:{mimeType:'text/plain',filename:'',headers:[{name:'Subject',value:'Seminar 20'},{name:'From',value:sub+'@example.test'}],body:{size:Buffer.byteLength(body),data:Buffer.from(body).toString('base64url')}}});
 });
 await searchResults.getByLabel('I consent to Oron reading this selected message now.').check();
 await searchResults.getByRole('button',{name:'Read this message'}).click();
 const commitmentContent=searchResults.getByRole('region',{name:'Selected Gmail message content'});
 await commitmentContent.getByLabel('Message body').getByText(commitmentText).waitFor();
 const modelCount=modelRequests.length,insertCount=f.inserts.length;
 assert.equal(await commitmentContent.getByRole('button',{name:'Approve and save private commitment'}).count(),0,'reading a selected message never creates a commitment');
 await commitmentContent.getByRole('button',{name:'Draft private commitment'}).click();
 let draft=commitmentContent.getByRole('region',{name:'Edit private commitment from selected message'});await draft.waitFor();
 await draft.getByText('100000000000001001@example.test',{exact:false}).waitFor();assert.equal(await draft.getByLabel('Literal person name').inputValue(),'Maya','only the literal body mention is proposed as a person');
 assert.equal(await draft.getByLabel('Deadline time',{exact:true}).inputValue(),'');assert.equal(await draft.getByRole('button',{name:'Review private commitment'}).isDisabled(),true,'missing time blocks review');
 const draftCall=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='draftBodyCommitment');
 assert.ok(draftCall);assert.deepEqual(Object.keys(draftCall.body).sort(),['commitmentProof','operation','timeZone']);assert.equal(typeof draftCall.body.commitmentProof,'string');
 const foreign=await f.request('student-b',contentApi,'POST',{operation:'draftBodyCommitment',commitmentProof:draftCall.body.commitmentProof,timeZone:'Europe/London'});assert.equal(foreign.status,409,'a selected-body proof is private to its student');
 await draft.getByLabel('Deadline time',{exact:true}).fill('16:00');await draft.getByLabel('Deadline time zone',{exact:true}).fill('Europe/London');changedCommitmentBody=true;await draft.getByRole('button',{name:'Review private commitment'}).click();
 await commitmentContent.getByRole('alert').waitFor();await commitmentContent.getByLabel('I consent to Oron reading this selected message now.').waitFor();
 assert.equal(await commitmentContent.getByLabel('Message body').count(),0,'a changed source drops the temporary body and commitment draft');
 changedCommitmentBody=false;await commitmentContent.getByLabel('I consent to Oron reading this selected message now.').check();await commitmentContent.getByRole('button',{name:'Read this message'}).click();
 await commitmentContent.getByLabel('Message body').getByText(commitmentText).waitFor();await commitmentContent.getByRole('button',{name:'Draft private commitment'}).click();
 draft=commitmentContent.getByRole('region',{name:'Edit private commitment from selected message'});await draft.waitFor();await draft.getByLabel('Deadline time',{exact:true}).fill('16:00');await draft.getByLabel('Deadline time zone',{exact:true}).fill('Europe/London');await draft.getByRole('button',{name:'Review private commitment'}).click();
 const commitmentReview=commitmentContent.getByRole('region',{name:'Review private commitment from selected message'});await commitmentReview.waitFor();
 assert.equal(await commitmentReview.getByRole('button',{name:'Approve and save private commitment'}).count(),1);
 const reviewCall=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='reviewBodyCommitment');
 assert.ok(reviewCall);assert.deepEqual(Object.keys(reviewCall.body.fields).sort(),['date','followUp','person','personState','task','time','timeZone']);assert.equal(reviewCall.body.fields.person,'Maya');assert.equal(reviewCall.body.fields.personState,'named');
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,0,'draft and review remain non-persistent');
 dropCommitmentConfirmReply=true;
 await commitmentReview.getByRole('button',{name:'Approve and save private commitment'}).click();
 await commitmentContent.getByRole('button',{name:'Retry same approved save'}).waitFor();
 const firstConfirm=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='confirmBodyCommitment');
 assert.ok(firstConfirm,'the first explicit approval reaches the signed route before its reply is lost');
 await commitmentContent.getByRole('button',{name:'Retry same approved save'}).click();
 await commitmentContent.getByRole('region',{name:'Saved private commitment'}).getByText(new RegExp('share the seminar slides.*'+commitmentDate+'.*16:00 Europe/London','i')).waitFor();
 const retryConfirm=requests.findLast(call=>call.actor==='student-a'&&call.path===contentApi&&call.body?.operation==='confirmBodyCommitment');
 assert.deepEqual(retryConfirm.body,firstConfirm.body,'retry keeps the exact approved token rather than drafting another commitment');
 const savedCommitments=(await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments;
 assert.equal(savedCommitments.length,1);assert.equal((await (await f.request('student-b','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,0);
 assert.equal(modelRequests.length,modelCount,'drafting a private commitment does not call a model');assert.equal(f.inserts.length,insertCount,'drafting a private commitment does not write to Google Calendar');
 assert.deepEqual(errors,[]);
});
