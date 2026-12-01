import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('two independent Chromium sessions review, correct and reopen a private named commitment',async t=>{
 const f=studentFixture();t.after(f.close);f.allowGoals(['student-a','student-b']);
 const external=[],reviewVersions=[],commitmentConversions=[],pastedReviews=[];let failNextCommitmentConversion=false,failNextPastedReview=false;
 t.mock.method(globalThis,'fetch',async target=>{external.push(String(target));throw Error('Unexpected provider request');});
 let holdForgetReload=false;
 const forgetReloadStarted=Promise.withResolvers(),releaseForgetReload=Promise.withResolvers();
 const voiceLoads=[];let voiceText='I promised them I would bring the blue slides by Friday afternoon',failNextVoiceLoad=false,holdVoiceLoad=false;
 const voiceLoadStarted=Promise.withResolvers(),releaseVoiceLoad=Promise.withResolvers();
 const entry='/commitment.js',bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'commitment-ui',resolveId(id){if(id===entry)return '\0commitment';},load(id){if(id==='\0commitment')return "import React from 'react';import {createRoot} from 'react-dom/client';import Day from '/app/student-day.tsx';createRoot(document.querySelector('main')).render(React.createElement(Day,{telegram:document.body.dataset.telegram==='true'}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function open(actor,telegram=true){
  const ctx=await browser.newContext({timezoneId:'Europe/London'}),page=await ctx.newPage();
  await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body data-telegram="'+telegram+'"><main></main><script type="module" src="'+entry+'"></script></body>'}));
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/student-workspace/**',async r=>{
   const req=r.request(),url=new URL(req.url()),body=req.method()==='GET'?undefined:req.postDataJSON();
   if(body?.operation==='review-reminder-as-commitment'){
    commitmentConversions.push({actor,body});
    if(failNextCommitmentConversion){failNextCommitmentConversion=false;await r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'This reminder review changed. Refresh your workspace.'})});return;}
   }
   if(body?.operation==='review-pasted-commitment')pastedReviews.push({actor,body});
   if(body?.operation==='load-voice-commitment'){
    voiceLoads.push({actor,body});
    if(failNextVoiceLoad){failNextVoiceLoad=false;await r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'No voice commitment is ready.'})});return;}
    if(holdVoiceLoad){holdVoiceLoad=false;voiceLoadStarted.resolve();await releaseVoiceLoad.promise;}
    await r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({text:voiceText})});return;
   }
   const res=await f.request(actor,url.pathname+url.search,req.method(),body);
   if(body?.operation==='review-pasted-commitment'&&failNextPastedReview){failNextPastedReview=false;await r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Review connection was interrupted.'})});return;}
   if(actor==='student-a'&&body?.operation==='review-commitment'){const data=await res.clone().json();if(data.version)reviewVersions.push(data.version);}
   let responseBody=await res.text();
   if(actor==='student-a'&&req.method()==='GET'&&url.pathname==='/api/student-workspace/day'&&holdForgetReload){
    holdForgetReload=false;forgetReloadStarted.resolve();await releaseForgetReload.promise;
   }
   if(actor==='student-b'&&req.method()==='GET'&&url.pathname==='/api/student-workspace/day'){
    const snapshot=JSON.parse(responseBody),date=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
    snapshot.commitments=[...(snapshot.commitments??[]),{id:'legacy-fixture',version:'legacy-v1',status:'Unfinished',deadlineAt:Date.now()+5*86400000,overdue:false,fields:{task:'Legacy commitment',person:'',personState:'none',date,time:'12:00',timeZone:'Europe/London'}}];
    responseBody=JSON.stringify(snapshot);
   }
   await r.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:responseBody});
  });
  await page.goto('https://fixture.example/');return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 assert.equal(voiceLoads.length,0,'mounting the workspace does not retrieve voice text');
 const withoutTelegram=await open('student-a',false);assert.equal(await withoutTelegram.getByRole('button',{name:'Bring voice note into composer',exact:true}).count(),0);
 await b.getByRole('region',{name:'Unfinished commitments'}).getByText('Legacy commitment').waitFor();
 await b.getByRole('region',{name:'Unfinished commitments'}).getByText('Reminder at the deadline',{exact:true}).waitFor();
 await a.getByLabel('One-time reminder or commitment').fill('I promised them I would bring the slides by Friday afternoon');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('group',{name:'Commitment details'}).waitFor();assert.equal(await a.getByLabel('Task',{exact:true}).inputValue(),'bring the slides');
 assert.equal(await a.getByLabel('No follow-up reminder').isChecked(),true);
 assert.equal(await a.getByLabel('Person',{exact:true}).inputValue(),'unresolved');
 assert.equal(await a.getByRole('button',{name:'Review commitment',exact:true}).isEnabled(),false);
 await a.getByLabel('Person',{exact:true}).selectOption('named');await a.getByLabel('Literal person name').fill('Maya Example');
 await a.getByLabel('Deadline date').fill(new Date(Date.now()+3*86400000).toISOString().slice(0,10));
 await a.getByLabel('Deadline time',{exact:true}).fill('16:00');await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('button',{name:'Save private commitment'}).waitFor();await a.getByRole('status').filter({hasText:'No follow-up'}).waitFor();
 await a.getByLabel('Literal person name').fill('Ava Example');assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0);
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();await a.getByRole('status').filter({hasText:'Person: Ava Example'}).waitFor();
 assert.equal(reviewVersions.length,2);const stale=await f.request('student-a','/api/student-workspace/day','POST',{text:'confirm reminder',version:reviewVersions[0]});assert.equal(stale.status,409);assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),1);
 assert.equal(await a.getByRole('region',{name:'Active reminders'}).count(),0);
 await a.getByRole('button',{name:'Save private commitment'}).click();
 const saved=a.getByRole('region',{name:'Unfinished commitments'});await saved.getByText(/bring the slides.*Ava Example/i).waitFor();
 await saved.getByText(/Deadline: .* at 16:00 Europe\/London/).waitFor();await saved.getByText('No follow-up reminder',{exact:true}).waitFor();
 const snapshot=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const stored=snapshot.commitments.find(row=>row.fields.task==='bring the slides');assert.equal(stored.fields.followUp,null);assert.equal(snapshot.reminders.some(row=>row.id===stored.id),false);
 await a.reload();await saved.getByText(/bring the slides.*Ava Example/i).waitFor();
 await b.reload();await b.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await b.getByText(/Ava Example/).count(),0);
 await saved.getByRole('button',{name:'Edit commitment'}).press('Enter');
 const editor=saved.getByRole('group',{name:'Commitment details'});
 await editor.getByLabel('Task').and(a.locator(':focus')).waitFor();
 assert.equal(await editor.getByLabel('Literal person name').inputValue(),'Ava Example');
 const originalDate=await editor.getByLabel('Deadline date').inputValue();
 await editor.getByLabel('Literal person name').fill('Mina Example');
 await saved.getByRole('button',{name:'Review corrections'}).press('Enter');
 await saved.getByRole('heading',{name:'Save corrections'}).and(a.locator(':focus')).waitFor();
 await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await a.getByRole('status').filter({hasText:'Commitment updated.'}).waitFor();
 await saved.getByText(new RegExp('Mina Example.*Unfinished')).waitFor();
 await saved.getByText('Deadline: '+originalDate+' at 16:00 Europe/London').waitFor();assert.equal(await saved.getByText('No follow-up reminder',{exact:true}).count(),1);
 assert.equal(await a.getByText(/Ava Example/).count(),0);
 await saved.getByRole('button',{name:'Edit commitment'}).click();
 const secondEditor=saved.getByRole('group',{name:'Commitment details'}),followUpDate=new Date(Date.now()+86400000).toISOString().slice(0,10);
 await secondEditor.getByLabel('Set a separate follow-up').check();await secondEditor.getByLabel('Follow-up date',{exact:true}).fill(followUpDate);
 await secondEditor.getByLabel('Follow-up time',{exact:true}).fill('09:00');await secondEditor.getByLabel('Follow-up time zone',{exact:true}).fill('Europe/London');
 await saved.getByRole('button',{name:'Review corrections'}).click();await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await saved.getByText('Deadline: '+originalDate+' at 16:00 Europe/London').waitFor();
 await saved.getByText('Follow-up reminder: '+followUpDate+' at 09:00 Europe/London').waitFor();
 const withFollowUp=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const separated=withFollowUp.commitments.find(row=>row.fields.task==='bring the slides');assert.deepEqual(separated.fields.followUp,{date:followUpDate,time:'09:00',timeZone:'Europe/London'});assert.equal(withFollowUp.reminders.some(row=>row.id===separated.id),true);
 await saved.getByRole('button',{name:'Edit commitment'}).click();const removeFollowUp=saved.getByRole('group',{name:'Commitment details'});
 await removeFollowUp.getByLabel('No follow-up reminder').check();await saved.getByRole('button',{name:'Review corrections'}).click();await saved.getByRole('button',{name:'Confirm save corrections'}).click();
 await saved.getByText('No follow-up reminder',{exact:true}).waitFor();
 const withoutFollowUp=await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json();
 const separatedRemoved=withoutFollowUp.commitments.find(row=>row.fields.task==='bring the slides');assert.equal(separatedRemoved.fields.followUp,null);assert.equal(withoutFollowUp.reminders.some(row=>row.id===separatedRemoved.id),false);
 await saved.getByRole('button',{name:'Mark completed'}).click();
 await saved.getByRole('button',{name:'Confirm mark completed'}).click();
 await a.getByText('Completed and dismissed commitments (1)').click();
 await a.getByText(/Mina Example.*Completed/).waitFor();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();await a.getByRole('button',{name:'Back',exact:true}).click();
 await a.getByRole('button',{name:'Forget commitment',exact:true}).click();
 holdForgetReload=true;
 await a.getByRole('button',{name:'Confirm forget commitment'}).click();
 await forgetReloadStarted.promise;
 try{assert.equal(await a.getByRole('status').filter({hasText:'Commitment forgotten.'}).count(),0);}
 finally{releaseForgetReload.resolve();}
 await a.getByRole('status').filter({hasText:'Commitment forgotten.'}).waitFor();
 assert.equal(await a.getByText(/Mina Example/).count(),0);
 await a.reload();await a.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await a.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);
 await b.reload();await b.getByLabel('One-time reminder or commitment').waitFor();assert.equal(await b.getByText(/Ava Example|Mina Example|bring the slides/i).count(),0);

 const input=a.getByLabel('One-time reminder or commitment',{exact:true}),voiceButton=a.getByRole('button',{name:'Bring voice note into composer',exact:true});
 await input.fill('Capture a commitment: Finish the draft by tomorrow at 16:00');assert.equal(await voiceButton.isDisabled(),true);
 await input.fill('');assert.equal(await voiceButton.isEnabled(),true);
 failNextVoiceLoad=true;await voiceButton.click();await a.getByRole('alert').filter({hasText:'No voice commitment is ready'}).waitFor();assert.equal(await input.inputValue(),'');
 await voiceButton.click();await a.getByRole('status').filter({hasText:'Text transcribed from your Telegram voice note'}).waitFor();
 assert.equal(await input.inputValue(),voiceText);assert.equal(await input.evaluate(el=>el===document.activeElement),true);
 assert.deepEqual(voiceLoads.at(-1),{actor:'student-a',body:{operation:'load-voice-commitment'}});
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 const voiceFields=a.getByRole('group',{name:'Commitment details'});await voiceFields.waitFor();
 assert.equal(await voiceFields.getByLabel('Task',{exact:true}).inputValue(),'bring the blue slides');
 assert.equal(await voiceFields.getByLabel('Person',{exact:true}).inputValue(),'unresolved');
 assert.equal(await voiceFields.getByLabel('Deadline date').inputValue(),'');
 assert.equal(await voiceButton.isDisabled(),true,'review fields block another transcript load');
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,0,'transcription and field review do not save a task');
 await voiceFields.getByLabel('Person',{exact:true}).selectOption('named');await voiceFields.getByLabel('Literal person name').fill('Maya Example');
 await voiceFields.getByLabel('Deadline date').fill(new Date(Date.now()+3*86400000).toISOString().slice(0,10));
 await voiceFields.getByLabel('Deadline time',{exact:true}).fill('16:00');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('button',{name:'Save private commitment'}).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,0,'review does not save before the separate confirmation');
 await a.getByRole('button',{name:'Save private commitment'}).click();
 await a.getByRole('region',{name:'Unfinished commitments'}).getByText(/bring the blue slides.*Maya Example/i).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.filter(row=>row.fields.task==='bring the blue slides').length,1);
 assert.deepEqual((await (await f.request('student-b','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments,[]);
 assert.equal(await a.getByRole('status').filter({hasText:'Text transcribed from your Telegram voice note'}).count(),0,'save clears the voice-source note');
 assert.equal(await voiceButton.isEnabled(),true,'saved feedback leaves the composer ready for the next voice note');

 const reminder=await f.request('student-a','/api/student-workspace/day','POST',{text:'Remind me to review flashcards tomorrow at 10:00 Europe/London',timeZone:'Europe/London'});
 const reminderReview=await reminder.json();assert.equal(reminderReview.stage,'review');
 const reminderSaved=await f.request('student-a','/api/student-workspace/day','POST',{text:'confirm reminder',version:reminderReview.version});assert.equal((await reminderSaved.json()).stage,'saved');
 await a.reload();await a.getByRole('button',{name:'Reschedule Review flashcards'}).waitFor();
 await a.getByRole('button',{name:'Reschedule Review flashcards'}).click();
 assert.match(await input.inputValue(),/^Move reminder “review flashcards” to /);assert.equal(await voiceButton.isDisabled(),true,'selected reminder target blocks transcript import');
 await a.reload();await input.waitFor();

 voiceText='I promised Alex I would return the blue book by tomorrow at 17:00 Europe/London';holdVoiceLoad=true;await voiceButton.click();await voiceLoadStarted.promise;
 await input.fill('Capture a commitment: type something new');await input.fill('');releaseVoiceLoad.resolve();
 await a.getByRole('alert').filter({hasText:'Your draft changed while the voice text was loading'}).waitFor();
 assert.equal(await input.inputValue(),'','a late voice response cannot restore text after the user typed and cleared');
 assert.equal(await a.getByRole('status').filter({hasText:'Text transcribed from your Telegram voice note'}).count(),0);

 const phrase='Remind me to ask Maya about the group project tomorrow';
 const beforeCommitments=(await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments;
 const beforePeer=(await (await f.request('student-b','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments;
 await input.fill(phrase);
 const telegramChoice=a.getByLabel('Send this reminder to my linked Telegram chat');
 assert.equal(await telegramChoice.isEnabled(),true,'the ordinary reminder destination is selectable before review');
 await telegramChoice.check();assert.equal(await telegramChoice.isChecked(),true);
 await a.getByRole('button',{name:'Review reminder',exact:true}).click();
 let candidate=a.getByRole('region',{name:'Private commitment option'});await candidate.waitFor();
 assert.equal(await candidate.getByText('Maya',{exact:true}).count(),1);
 const dateParts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(Date.now());
 const year=Number(dateParts.find(part=>part.type==='year').value),month=Number(dateParts.find(part=>part.type==='month').value),day=Number(dateParts.find(part=>part.type==='day').value);
 const tomorrow=new Date(Date.UTC(year,month-1,day+1)).toISOString().slice(0,10);
 await candidate.getByText(tomorrow,{exact:true}).waitFor();
 await candidate.getByText('Choose a time before saving',{exact:true}).waitFor();
 assert.equal(await telegramChoice.isEnabled(),false,'the reviewed ordinary reminder destination is held with its exact pending review');
 assert.equal(await telegramChoice.isChecked(),true,'the ordinary Telegram delivery choice remains intact while the pending reminder review is shown');
 failNextCommitmentConversion=true;await candidate.getByRole('button',{name:'Review as a private commitment'}).click();
 await a.getByRole('alert').filter({hasText:'This reminder review changed'}).waitFor();
 assert.equal(await input.inputValue(),phrase,'a stale review restores only the exact full request');
 assert.equal(await a.getByRole('group',{name:'Commitment details'}).count(),0);
 assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0,'failed conversion does not imply a saved or editable commitment');
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforeCommitments.length);
 await a.getByRole('button',{name:'Review reminder',exact:true}).click();
 candidate=a.getByRole('region',{name:'Private commitment option'});await candidate.waitFor();
 await candidate.getByRole('button',{name:'Review as a private commitment'}).click();
 const converted=a.getByRole('group',{name:'Commitment details'});await converted.waitFor();
 await converted.getByLabel('Task').and(a.locator(':focus')).waitFor();
 assert.equal(await converted.getByLabel('Task',{exact:true}).inputValue(),'ask Maya about the group project');
 assert.equal(await converted.getByLabel('Person',{exact:true}).inputValue(),'named');
 assert.equal(await converted.getByLabel('Literal person name').inputValue(),'Maya');
 assert.equal(await converted.getByLabel('Deadline date').inputValue(),tomorrow);
 assert.equal(await converted.getByLabel('Deadline time',{exact:true}).inputValue(),'');
 assert.equal(await converted.getByLabel('Deadline time zone',{exact:true}).inputValue(),'Europe/London');
 assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0);
 assert.equal(await converted.getByLabel('No follow-up reminder').isChecked(),true,'a generic reminder is not silently carried over as a follow-up');
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforeCommitments.length,'conversion is still only an editable pending review');
 const reviewCount=reviewVersions.length;
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await converted.getByLabel('Deadline time',{exact:true}).and(a.locator(':focus')).waitFor();
 assert.equal(reviewVersions.length,reviewCount,'a missing required time cannot submit a review');
 assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0);
 await converted.getByLabel('Deadline time',{exact:true}).fill('16:00');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();
 await a.getByRole('button',{name:'Save private commitment',exact:true}).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforeCommitments.length,'field review still waits for a separate save confirmation');
 await a.getByRole('button',{name:'Save private commitment',exact:true}).click();
 await a.getByRole('region',{name:'Unfinished commitments'}).getByText(/ask Maya about the group project.*Maya/i).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforeCommitments.length+1);
 assert.deepEqual((await (await f.request('student-b','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments,beforePeer,'the saved commitment is private to the requesting student');
 assert.equal(commitmentConversions.length,2);
 for(const call of commitmentConversions){assert.equal(call.actor,'student-a');assert.deepEqual(Object.keys(call.body).sort(),['operation','version']);assert.equal(call.body.operation,'review-reminder-as-commitment');assert.ok(call.body.version);}
 const beforePasted=(await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments;
 const paste=a.getByRole('button',{name:'Paste a note to review privately'});
 await paste.click();const pasted=a.getByRole('form',{name:'Paste a private note'}),noteInput=pasted.getByLabel('Note to review privately');
 assert.equal(await noteInput.evaluate(element=>element===document.activeElement),true);
 await noteInput.fill('Maya — group project tomorrow');assert.equal(pastedReviews.length,0,'opening and editing a note does not extract or save it');
 await pasted.getByRole('button',{name:'Cancel pasted note'}).click();assert.equal(pastedReviews.length,0);
 assert.equal(await paste.evaluate(element=>element===document.activeElement),true,'cancelling returns focus to the paste entry point');
 assert.equal(await input.inputValue(),'','cancelling leaves the ordinary composer unchanged');
 await paste.click();await noteInput.fill('Maya — group project tomorrow');failNextPastedReview=true;await pasted.getByRole('button',{name:'Review this note as a private commitment'}).click();
 await a.getByRole('alert').filter({hasText:'Review connection was interrupted.'}).waitFor();
 assert.equal(await noteInput.inputValue(),'Maya — group project tomorrow','a lost acknowledgement keeps the exact editable note for recovery');assert.equal(await noteInput.isDisabled(),false);
 await pasted.getByRole('button',{name:'Review this note as a private commitment'}).click();
 const pastedFields=a.getByRole('group',{name:'Commitment details'});await pastedFields.waitFor();
 assert.deepEqual(pastedReviews,[
  {actor:'student-a',body:{operation:'review-pasted-commitment',text:'Maya — group project tomorrow',timeZone:'Europe/London',version:null}},
  {actor:'student-a',body:{operation:'review-pasted-commitment',text:'Maya — group project tomorrow',timeZone:'Europe/London',version:null}},
 ],'an interrupted response retries the same sealed draft instead of creating a different request');
 await pastedFields.getByText('Maya — group project tomorrow',{exact:true}).waitFor();assert.equal(await pastedFields.getByLabel('Person',{exact:true}).inputValue(),'none');
 assert.equal(await a.getByRole('button',{name:'Save private commitment'}).count(),0,'the explicit extraction still does not save');
 await pastedFields.getByLabel('Person',{exact:true}).selectOption('named');await pastedFields.getByLabel('Literal person name').fill('Maya');
 await pastedFields.getByLabel('Deadline date').fill(tomorrow);await pastedFields.getByLabel('Deadline time',{exact:true}).fill('16:00');
 await a.getByRole('button',{name:'Review commitment',exact:true}).click();await a.getByRole('button',{name:'Save private commitment',exact:true}).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforePasted.length,'field review remains non-persistent');
 await a.getByRole('button',{name:'Save private commitment',exact:true}).click();await a.getByRole('region',{name:'Unfinished commitments'}).getByText(/Maya — group project tomorrow.*Maya/i).waitFor();
 assert.equal((await (await f.request('student-a','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments.length,beforePasted.length+1);
 assert.doesNotMatch(JSON.stringify((await (await f.request('student-b','/api/student-workspace/day?day=today&zone=Europe%2FLondon')).json()).commitments),/Maya — group project/,'a pasted commitment remains private to its student');
 assert.deepEqual(external,[]);
});
