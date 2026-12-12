import assert from 'node:assert/strict';
import test from 'node:test';
import {playwright} from './historical-ui-browser-fixture.mjs';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {studentFixture} from './student-workspace-fixture.ts';

const path='/api/student-workspace/memory';

test('two signed students explicitly select private notes for an editable, unsaved recap and invalidate stale or cancelled drafts',{timeout:60_000},async t=>{
 const f=studentFixture();t.after(f.close);
 const request=async(actor,method='GET',body)=>{
  const response=await f.request(actor,path,method,body);
  return {status:response.status,data:await response.json()};
 };
 async function save(actor,title,text){
  const review=await request(actor,'POST',{operation:'review',title,text});assert.equal(review.status,200);
  const saved=await request(actor,'POST',{operation:'confirm',nonce:review.data.nonce});assert.equal(saved.status,200);return saved.data.id;
 }
 async function update(actor,id,title,text){
  const current=(await request(actor)).data.memories.find(item=>item.id===id);assert.ok(current);
  const review=await request(actor,'POST',{operation:'review',id,version:current.version,title,text});assert.equal(review.status,200);
  const saved=await request(actor,'POST',{operation:'confirm',nonce:review.data.nonce});assert.equal(saved.status,200);
 }
 const a1=await save('student-a','Study preference','I learn best with short worked examples.');
 await save('student-a','Current module','I am reviewing orbital mechanics this week.');
 await save('student-b','Private notebook','My separate cobalt notebook is for botany.');
 const entry='/memory-recap-ui.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'memory-recap-fixture',resolveId(id){if(id===entry)return '\0memory-recap';},
  load(id){if(id==='\0memory-recap')return "import React from 'react';import {createRoot} from 'react-dom/client';import Panel from '/app/student-memory.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Panel,{scope:window.__studentScope}));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(chunk=>chunk.isEntry).code;
 const browser=await playwright.webkit.launch({headless:true});t.after(()=>browser.close());
 const errors=[],calls=[];let holdRecap,holdCheck;
 async function open(actor,context,withoutRefreshFallback=false){
  context??=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  // Keep WebKit's real ClipboardItem and its deferred Blob, without touching the system clipboard.
  await page.addInitScript(()=>{
   let text='',pending=Promise.resolve();
   Object.defineProperty(navigator,'clipboard',{value:{
    write([item]){
     const write=item.getType('text/plain').then(blob=>blob.text()).then(value=>{text=value;});
     pending=write.catch(()=>{});
     return write;
    },
    async writeText(value){text=value;},
    async readText(){await pending;return text;},
   }});
  });
  if(withoutRefreshFallback)await page.addInitScript(()=>{
   const addWindow=window.addEventListener.bind(window),addDocument=document.addEventListener.bind(document);
   window.addEventListener=(type,...args)=>{if(type!=='focus')addWindow(type,...args);};
   document.addEventListener=(type,...args)=>{if(type!=='visibilitychange')addDocument(type,...args);};
  });
  await page.route('https://student.example.test/',async route=>{
   const landing=await f.landing(actor);assert.equal(landing.branch,'StudentShell');
   await route.fulfill({contentType:'text/html',body:'<!doctype html><script>window.__studentScope='+JSON.stringify(landing.props.scope)+'</script><div id="root"></div><script type="module" src="'+entry+'"></script>'});
  });
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:js}));
  await page.route('**'+path+'*',async route=>{
   const req=route.request(),url=new URL(req.url()),body=req.postData()?req.postDataJSON():undefined;
   const response=await f.request(actor,url.pathname,req.method(),body),payload=await response.text();
   calls.push({actor,method:req.method(),body,status:response.status});
   const pending=actor==='student-a'&&body?.operation==='recap'&&holdRecap?holdRecap:actor==='student-a'&&body?.operation==='checkRecap'&&holdCheck?holdCheck:undefined;
   if(pending){holdRecap=undefined;pending.ready.resolve();await pending.release.promise;}
   await route.fulfill({status:response.status,contentType:'application/json',body:payload}).catch(()=>{});pending?.done?.resolve();
  });
  await page.goto('https://student.example.test/');return {context,page};
 }
 const {context:aContext,page:a}=await open('student-a');
 const {page:b}=await open('student-b',aContext,true);
 const section=p=>p.getByRole('region',{name:'Personal recap sources'});
 const notes=p=>section(p).getByRole('checkbox');
 const noteBox=(p,title)=>section(p).locator('li').filter({hasText:title}).getByRole('checkbox');
 const create=p=>section(p).getByRole('button',{name:'Create recap draft'});
 await section(a).getByText('Study preference',{exact:true}).waitFor();await section(b).getByText('Private notebook',{exact:true}).waitFor();
 assert.equal(await notes(a).count(),2);assert.equal(await notes(b).count(),1);
 assert.equal(await a.getByText('My separate cobalt notebook is for botany.',{exact:true}).count(),0);
 assert.equal(await b.getByText('I learn best with short worked examples.',{exact:true}).count(),0);
 assert.equal(await notes(a).nth(0).isChecked(),false);assert.equal(await notes(a).nth(1).isChecked(),false);assert.equal(await create(a).isDisabled(),true);
 const preference=noteBox(a,'Study preference');await preference.focus();await preference.press('Space');assert.equal(await preference.isChecked(),true);
 await create(a).press('Enter');
 const draft=a.getByRole('region',{name:'Personal recap draft'});await draft.waitFor();
 assert.match(await draft.getByLabel('Edit your recap draft').inputValue(),/Study preference|short worked examples/);
 assert.equal(await draft.getByText('Current module',{exact:true}).count(),0);
 assert.deepEqual(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='recap').at(-1).body.sources,[{id:a1,version:(await request('student-a')).data.memories.find(m=>m.id===a1).version}]);
 await draft.getByLabel('Edit your recap draft').fill('My edited, private recap.');
 await draft.getByRole('button',{name:'Copy recap'}).press('Enter');await draft.getByRole('status').filter({hasText:'Copied to clipboard'}).waitFor();
 assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),'My edited, private recap.');
 const before=JSON.stringify((await request('student-a')).data.memories);assert.match(before,/short worked examples/);assert.doesNotMatch(before,/edited, private recap/);
 await draft.getByRole('button',{name:'Discard draft'}).click();assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);

 // A response that arrives after explicit cancellation must never repopulate the draft.
 const delayed={ready:Promise.withResolvers(),release:Promise.withResolvers()};holdRecap=delayed;
 await create(a).click();await delayed.ready.promise;await section(a).getByRole('button',{name:'Cancel draft'}).click();delayed.release.resolve();
 await a.waitForTimeout(150);assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);

 // A source update between selection and generation is rejected by exact version, then the list refreshes.
 await update('student-a',a1,'Study preference','I now prefer diagrams with a tutor.');await create(a).click();
 await section(a).getByRole('alert').filter({hasText:/changed|current version/i}).waitFor({timeout:1500}).catch(()=>{});
 assert.equal(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='recap').at(-1)?.status,409,JSON.stringify({calls:calls.filter(x=>x.actor==='student-a').map(x=>({method:x.method,body:x.body,status:x.status})),text:await a.locator('body').innerText()}));
 await section(a).getByText('I now prefer diagrams with a tutor.',{exact:true}).waitFor();assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);
 assert.match(await section(a).getByRole('alert').innerText(),/changed|current version/i);
 assert.equal(await preference.isChecked(),false);

 // A generated recap is cleared when a later revision is observed on tab refocus.
 await preference.check();await create(a).click();await a.getByRole('region',{name:'Personal recap draft'}).waitFor();
 await update('student-a',a1,'Study preference','I now prefer one worked example followed by a diagram.');
 await a.evaluate(()=>navigator.clipboard.writeText('Private clipboard remains unchanged.'));
 await a.getByRole('region',{name:'Personal recap draft'}).getByRole('button',{name:'Copy recap'}).click();
 assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),'Private clipboard remains unchanged.','a stale recap must not overwrite the clipboard before its exact source pins are checked');
 assert.equal(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='checkRecap').at(-1)?.status,409,'copy must check the rendered recap pins and reject an external revision');
 await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await section(a).getByText('I now prefer one worked example followed by a diagram.',{exact:true}).waitFor();
 assert.equal(await a.getByRole('region',{name:'Personal recap draft'}).count(),0);
 assert.equal(await preference.isChecked(),false);

 // Another page in the same signed browser context invalidates the draft through
 // the scope-bound broadcast, even with the receiving page's refresh fallbacks disabled.
 const {page:aSilent}=await open('student-a',aContext,true),{page:aSecond}=await open('student-a',aContext);
 await section(aSilent).getByText('Study preference',{exact:true}).waitFor();await section(aSecond).getByText('Study preference',{exact:true}).waitFor();
 const currentPreference=noteBox(aSilent,'Study preference');await currentPreference.check();await create(aSilent).click();await aSilent.getByRole('region',{name:'Personal recap draft'}).waitFor();
 const bNote=noteBox(b,'Private notebook');await bNote.check();await create(b).click();await b.getByRole('region',{name:'Personal recap draft'}).waitFor();
 const secondItem=aSecond.getByRole('article',{name:'Study preference'});await secondItem.getByRole('button',{name:'Edit memory'}).click();
 await aSecond.getByLabel('What to remember').fill('I now prefer a diagram after one worked example.');
 await aSecond.getByRole('button',{name:'Review memory'}).click();
 await aSecond.getByRole('region',{name:'Memory review'}).getByRole('button',{name:'Confirm memory'}).click();
 await section(aSilent).getByText('I now prefer a diagram after one worked example.',{exact:true}).waitFor();
 assert.equal(await aSilent.getByRole('region',{name:'Personal recap draft'}).count(),0,'a same-scope broadcast clears the other page without focus or visibility refresh');
 assert.equal(await b.getByRole('region',{name:'Personal recap draft'}).count(),1,'another student never receives this scope-bound invalidation');

 // An edited current source can still be checked and copied, then a cancelled
 // currentness read must not release text to the clipboard.
 const editedPreference=noteBox(aSilent,'Study preference');await editedPreference.check();await create(aSilent).click();
 const currentDraft=aSilent.getByRole('region',{name:'Personal recap draft'});await currentDraft.waitFor();
 await aSilent.evaluate(()=>navigator.clipboard.writeText('Current copy sentinel.'));
 await currentDraft.getByRole('button',{name:'Copy recap'}).click();await currentDraft.getByRole('status').filter({hasText:'Copied to clipboard'}).waitFor();
 assert.match(await aSilent.evaluate(()=>navigator.clipboard.readText()),/I now prefer a diagram after one worked example\./);
 assert.equal(calls.filter(x=>x.actor==='student-a'&&x.body?.operation==='checkRecap').at(-1)?.status,200,'a recap with current exact pins may copy');
 await currentDraft.getByRole('button',{name:'Discard draft'}).click();
 await editedPreference.check();await create(aSilent).click();await currentDraft.waitFor();
 const heldCheck={ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};holdCheck=heldCheck;
 await aSilent.evaluate(()=>navigator.clipboard.writeText('Cancelled check sentinel.'));
 await currentDraft.getByRole('button',{name:'Copy recap'}).click();await heldCheck.ready.promise;
 await currentDraft.getByRole('button',{name:'Discard draft'}).click();heldCheck.release.resolve();await heldCheck.done.promise;
 assert.equal(await aSilent.evaluate(()=>navigator.clipboard.readText()),'Cancelled check sentinel.','discarding while currentness is held must not release recap text');
 assert.equal(await aSilent.getByRole('region',{name:'Personal recap draft'}).count(),0);

 // A held recap response cannot restore a forgotten source after the same broadcast.
 const freshPreference=noteBox(aSilent,'Study preference');await freshPreference.check();const held={ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()};holdRecap=held;
 await create(aSilent).click();await held.ready.promise;
 await aSecond.getByRole('article',{name:'Study preference'}).getByRole('button',{name:'Forget memory'}).click();
 await aSecond.getByRole('region',{name:'Memory review'}).getByRole('button',{name:'Confirm forget'}).click();
 await noteBox(aSilent,'Study preference').waitFor({state:'detached'});
 assert.equal(await aSilent.getByRole('region',{name:'Personal recap draft'}).count(),0,'the broadcast clears the in-flight draft before its old response is released');
 held.release.resolve();await held.done.promise;
 assert.equal(await aSilent.getByRole('region',{name:'Personal recap draft'}).count(),0,'a late recap response stays discarded after a confirmed forget');

 // Revoking the signed fixture account makes the panel forget its loaded private notes.
 f.allow([]);await a.waitForTimeout(550);await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await a.getByRole('alert').filter({hasText:/unavailable/i}).waitFor();
 assert.equal(await section(a).count(),0);assert.equal(await a.getByText('I now prefer one worked example followed by a diagram.',{exact:true}).count(),0);
 assert.ok(await b.getByText('My separate cobalt notebook is for botany.',{exact:true}).count()>=1);
 assert.deepEqual(errors,[]);
});
