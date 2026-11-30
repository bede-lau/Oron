import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/journal';
const delay=()=>({ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()});

test('two private journals keep authored next steps with the goal and link the latest dated step only inside an enabled weekly overview',async t=>{
 const f=studentFixture();t.after(f.close);
 const today='2026-11-27',yesterday='2026-11-26';
 t.mock.method(Date,'now',()=>Date.parse(today+'T12:00:00Z'));
 const entry='/next-step-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'next-step-fixture',resolveId(id){if(id===entry)return '\0next-step';},
  load(id){if(id==='\0next-step')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';const root=createRoot(document.querySelector('#root'));window.__journalUnmount=()=>root.unmount();root.render(React.createElement(Journal));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[],creates=[],deletes=[],downloads=[];let lose=false,holdRead,holdExport,holdExportActor=null,failExportActor=null;
 async function open(actor){
  const ctx=await browser.newContext(),page=await ctx.newPage();page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('download',()=>downloads.push(actor));
  await page.route('https://student.example.test/',async r=>{
   assert.equal((await f.landing(actor)).branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**/api/**',async r=>{
   const req=r.request(),url=new URL(req.url()),body=req.postData()?req.postDataJSON():undefined;
   if(actor===failExportActor&&url.pathname===path&&req.method()==='GET'){failExportActor=null;await r.fulfill({status:503,json:{error:'Fixture export read unavailable.'}});return;}
   const res=await f.request(actor,url.pathname,req.method(),body),payload=await res.text();
   if(url.pathname.startsWith(path+'/')&&req.method()==='DELETE')deletes.push({actor,path:url.pathname,body});
   if(url.pathname===path&&req.method()==='POST'&&actor==='student-a'){
    creates.push(body.requestId);
    if(lose&&res.ok){lose=false;await r.fulfill({status:504,json:{error:'Fixture lost the save acknowledgement.'}});return;}
   }
   let wait;
   if(actor==='student-a'&&url.pathname===path&&req.method()==='GET'&&holdRead){wait=holdRead;holdRead=undefined;}
   else if(actor===holdExportActor&&url.pathname===path&&req.method()==='GET'&&holdExport){wait=holdExport;holdExport=undefined;holdExportActor=null;}
   if(wait){wait.ready.resolve();await wait.release.promise;}
   await r.fulfill({status:res.status,contentType:'application/json',body:payload}).catch(()=>{});if(wait)wait.done.resolve();
  });
  await page.goto('https://student.example.test/');
  return page;
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const byName=(p,name)=>p.getByRole('button',{name,exact:true});
 const saved=p=>p.getByRole('region',{name:'Saved journal entries'});
 const overview=p=>p.getByRole('region',{name:'Seven-day overview'});
 const history=p=>p.getByRole('region',{name:'Goal reflection history'});
 const goal=p=>p.getByLabel('Growth goal (optional)');
 const step=p=>p.getByLabel('My next small step (optional)');
 const note=p=>p.getByLabel('Reflection',{exact:true});
 const prompt=p=>p.getByLabel('Reflection question (optional)');
 const entryRow=(p,label)=>saved(p).getByRole('listitem').filter({has:p.getByText(label,{exact:true})});
 const save=p=>byName(p,'Save entry').click();
 const get=async actor=>(await (await f.request(actor,path)).json()).entries;
 const idea='Keep sketching',original='Draw a leaf',revised='Draw a tree',older='Sharpen a pencil',latestNote='I tried a quick sketch.',latestPrompt='What helped me sketch today?';
 await Promise.all([a,b].map(p=>byName(p,'Enable journal').click()));
 assert.equal(await step(a).count(),0);
 await goal(a).fill(idea);await step(a).fill(original);await prompt(a).fill(latestPrompt);await note(a).fill(latestNote);
 lose=true;await save(a);await a.getByRole('alert').filter({hasText:/lost the save acknowledgement/}).waitFor();
 assert.equal((await get('student-a')).length,1);assert.equal(await step(a).inputValue(),original);
 await save(a);await saved(a).getByText(original,{exact:true}).waitFor();
 assert.equal(creates.length,2);assert.equal(creates[0],creates[1]);assert.equal((await get('student-a')).length,1);
 assert.equal(await overview(a).count(),0);
 await goal(b).fill(idea);await step(b).fill('My separate blue notebook');await note(b).fill('Different journal.');await save(b);
 await saved(b).getByText('My separate blue notebook',{exact:true}).waitFor();
 failExportActor='student-b';await byName(b,'Export entries as JSON').click();
 await b.getByRole('alert').filter({hasText:'I couldn’t refresh your journal. Nothing was exported.'}).waitFor();
 assert.equal(downloads.filter(actor=>actor==='student-b').length,0,'a failed fresh read must not download a stale export');
 const peerDownload=b.waitForEvent('download');await byName(b,'Export entries as JSON').click();
 const peerStream=await (await peerDownload).createReadStream(),peerChunks=[];for await(const part of peerStream)peerChunks.push(part);
 const peerExport=JSON.parse(Buffer.concat(peerChunks).toString());assert.equal(peerExport.length,1);assert.equal(peerExport[0].note,'Different journal.');
 await a.getByLabel('Date',{exact:true}).fill(yesterday);await goal(a).fill(idea);await step(a).fill(older);
 await note(a).fill('An earlier idea.');await save(a);await saved(a).getByText(older,{exact:true}).waitFor();
 await byName(a,'Enable weekly overview').click();
 const detail=overview(a).getByRole('group').filter({has:a.getByText(new RegExp(idea+' · 2 entries'))});
 await detail.locator('summary').click();
 await detail.getByText(original,{exact:true}).waitFor();assert.equal(await detail.getByText(older,{exact:true}).count(),0);
 const toEntry=detail.getByRole('button',{name:'View entry for the next step in '+idea+' from '+today});
 await toEntry.click();assert.match(await a.evaluate(()=>document.activeElement.textContent),/I tried a quick sketch/);
 assert.equal(await overview(b).count(),0);assert.equal(await b.getByText(original,{exact:true}).count(),0);

 const stale=await open('student-a');
 async function edit(p){await entryRow(p,'I tried a quick sketch.').getByRole('button',{name:/Edit/}).click();}
 await edit(stale);
 // A user can move to the goal field before the browser paints the Edit action.
 const activeAfterPaint=await entryRow(a,'I tried a quick sketch.').getByRole('button',{name:/Edit/}).evaluate(button=>{
  button.click();
  document.querySelector('#oron-journal-growth').focus();
  return new Promise(resolve=>requestAnimationFrame(()=>resolve(document.activeElement.id)));
 });
 assert.equal(activeAfterPaint,'oron-journal-growth');
 assert.equal(await step(a).inputValue(),original);
 await goal(a).fill('A different goal');
 await a.waitForFunction(()=>document.querySelector('#oron-journal-next-step')?.value==='');
 await save(a);await entryRow(a,'I tried a quick sketch.').getByText(/Growth goal · A different goal/).waitFor();
 const reassigned=(await get('student-a')).find(item=>item.date===today);
 assert.equal(reassigned.growthGoal,'A different goal');assert.equal(reassigned.nextStep,undefined);assert.equal(reassigned.note,'I tried a quick sketch.');
 await edit(a);await goal(a).fill(idea);await step(a).fill(revised);await save(a);await saved(a).getByText(revised,{exact:true}).waitFor();
 await step(stale).fill('Obsolete step');await save(stale);await stale.getByRole('alert').waitFor();
 assert.equal((await get('student-a')).find(e=>e.date===today).nextStep,revised);
 const oldView=delay();holdRead=oldView;
 await byName(stale,'Refresh journal').click();await oldView.ready.promise;
 await byName(stale,'Turn off weekly overview').click();
 await byName(stale,'Enable weekly overview').waitFor();assert.equal(await overview(stale).count(),0);
 oldView.release.resolve();await oldView.done.promise;
 await stale.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await overview(stale).count(),0);

 const download=a.waitForEvent('download');await byName(a,'Export entries as JSON').click();
 const stream=await (await download).createReadStream(),chunks=[];for await(const part of stream)chunks.push(part);
 const exported=JSON.parse(Buffer.concat(chunks).toString());assert.deepEqual(exported.map(e=>e.nextStep).sort(),[revised,older].sort());
 await edit(a);await step(a).fill('');await save(a);await byName(a,'Enable weekly overview').waitFor();
 await byName(a,'Enable weekly overview').click();
 const weekly=overview(a).getByRole('group').filter({has:a.getByText(new RegExp(idea+' · 2 entries'))});
 await weekly.locator('summary').click();await weekly.getByText(older,{exact:true}).waitFor();
 assert.equal(await weekly.getByText(revised,{exact:true}).count(),0);
 await history(a).getByLabel('Growth goal',{exact:true}).selectOption({label:idea});
 await history(a).getByText(latestNote,{exact:true}).waitFor();await history(a).getByText(older,{exact:true}).waitFor();
 const latestRow=entryRow(a,latestNote),deleteLatest=latestRow.getByRole('button',{name:'Remove entry from '+today});
 let cancelMessage='';a.once('dialog',async dialog=>{cancelMessage=dialog.message();await dialog.dismiss();});
 await deleteLatest.click();assert.equal(cancelMessage,'Remove this journal entry?');assert.equal(deletes.filter(item=>item.actor==='student-a').length,0,'cancelled confirmation sends no delete');
 assert.equal(await latestRow.count(),1);assert.equal(await history(a).getByText(latestNote,{exact:true}).count(),1);
 let confirmMessage='';a.once('dialog',async dialog=>{confirmMessage=dialog.message();await dialog.accept();});
 await deleteLatest.click();assert.equal(confirmMessage,'Remove this journal entry?');
 await latestRow.waitFor({state:'detached'});assert.equal(deletes.filter(item=>item.actor==='student-a').length,1);
 assert.equal(await history(a).getByLabel('Growth goal',{exact:true}).inputValue(),'','deletion clears selected evidence history');
 await history(a).getByLabel('Growth goal',{exact:true}).selectOption({label:idea});
 await history(a).getByText(older,{exact:true}).waitFor();assert.equal(await history(a).getByText(latestNote,{exact:true}).count(),0);
 await overview(a).getByText(new RegExp(idea+' · 1 entry')).waitFor();
 const currentDownload=a.waitForEvent('download');await byName(a,'Export entries as JSON').click();
 const currentStream=await (await currentDownload).createReadStream(),currentChunks=[];for await(const part of currentStream)currentChunks.push(part);
 const currentExport=JSON.parse(Buffer.concat(currentChunks).toString());assert.equal(currentExport.length,1);assert.equal(currentExport[0].date,yesterday);assert.equal(currentExport[0].note,'An earlier idea.');
 for(const removed of [latestNote,latestPrompt,original,revised])assert.equal(JSON.stringify(currentExport).includes(removed),false,'fresh export excludes removed entry content: '+removed);
 assert.equal(await saved(b).getByText('Different journal.',{exact:true}).count(),1);

 // The stale tab still has an editable copy. Export must fetch the signed current view before creating a file.
 assert.equal(await saved(stale).getByText(latestNote,{exact:true}).count(),1);
 const staleDownload=stale.waitForEvent('download');await byName(stale,'Export entries as JSON').click();
 const staleStream=await (await staleDownload).createReadStream(),staleChunks=[];for await(const part of staleStream)staleChunks.push(part);
 const staleExport=JSON.parse(Buffer.concat(staleChunks).toString());assert.equal(staleExport.length,1);assert.equal(JSON.stringify(staleExport).includes(latestNote),false);
 assert.equal(await saved(stale).getByText(latestNote,{exact:true}).count(),0,'fresh export read removes deleted entry from the stale tab');
 await stale.getByRole('heading',{name:'Add an entry'}).waitFor();assert.equal(await note(stale).inputValue(),'','the deleted entry editor is cleared');

 // A remote revision of the same ID updates the report/export without overwriting an unsaved edit.
 await entryRow(a,'An earlier idea.').getByRole('button',{name:/Edit/}).click();
 await note(a).fill('Unsaved local correction.');
 const remoteEntry=(await get('student-a')).find(item=>item.date===yesterday),remoteCorrection='Corrected note from another tab.';
 const remoteSave=await f.request('student-a',path+'/'+remoteEntry.id,'PATCH',{date:remoteEntry.date,mood:remoteEntry.mood,note:remoteCorrection,growthGoal:remoteEntry.growthGoal,nextStep:remoteEntry.nextStep,revision:remoteEntry.revision});
 assert.equal(remoteSave.status,200);
 const correctedDownload=a.waitForEvent('download');await byName(a,'Export entries as JSON').click();
 const correctedStream=await (await correctedDownload).createReadStream(),correctedChunks=[];for await(const part of correctedStream)correctedChunks.push(part);
 const correctedExport=JSON.parse(Buffer.concat(correctedChunks).toString());assert.equal(correctedExport[0].note,remoteCorrection);
 assert.equal(await note(a).inputValue(),'Unsaved local correction.','same-ID remote edits do not replace the student’s unsaved editor text');
 assert.equal(await saved(a).getByText(remoteCorrection,{exact:true}).count(),1);

 const lastRow=entryRow(a,remoteCorrection),deleteLast=lastRow.getByRole('button',{name:'Remove entry from '+yesterday});
 a.once('dialog',dialog=>void dialog.accept());await deleteLast.click();await lastRow.waitFor({state:'detached'});
 await history(a).getByText('Save an entry with a growth goal to start a history.').waitFor();
 assert.equal(await overview(a).getByRole('region',{name:'Growth reflections'}).count(),0,'removing the last matching entry removes that goal from the report');
 assert.equal(await saved(b).getByText('Different journal.',{exact:true}).count(),1,'the same goal remains private to the other student');
 await byName(a,'Pause journal').click();await byName(a,'Enable journal').waitFor();assert.equal(await overview(a).count(),0);assert.equal(await step(a).count(),0);
 assert.equal(await saved(a).getByRole('listitem').count(),0);assert.equal((await get('student-b'))[0].nextStep,'My separate blue notebook');
 const beforeUnmountDownload=downloads.filter(actor=>actor==='student-b').length,heldExport=delay();holdExportActor='student-b';holdExport=heldExport;
 await byName(b,'Export entries as JSON').click();await heldExport.ready.promise;await b.evaluate(()=>window.__journalUnmount());
 heldExport.release.resolve();await heldExport.done.promise;await b.waitForTimeout(50);
 assert.equal(downloads.filter(actor=>actor==='student-b').length,beforeUnmountDownload,'unmount during the fresh signed read must not create an export download');
 assert.deepEqual(errors,[]);
});
