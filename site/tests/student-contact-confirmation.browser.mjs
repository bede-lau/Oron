import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/contacts';
const person=(id,name,emails=[])=>({person:{resourceName:'people/'+id,names:[{displayName:name,metadata:{source:{type:'CONTACT'}}}],emailAddresses:emails.map(value=>({value,metadata:{source:{type:'CONTACT'}}}))}});

test('two signed students explicitly verify one distinguishable saved contact and copy only local frozen detail',{timeout:60_000},async t=>{
 const f=googleFixture();t.after(f.close);f.enableContacts();
 async function connectContacts(actor,sub){
  const started=await f.request(actor,path,'POST',{operation:'start'});assert.equal(started.status,200);
  const auth=new URL((await started.json()).url),callback=await f.request(actor,f.approvalPath(auth,sub));assert.equal(callback.status,303);
  const review=await (await f.request(actor,path)).json(),confirmed=await f.request(actor,path,'POST',{operation:'confirm',version:review.version});assert.equal(confirmed.status,200);
  return await (await f.request(actor,path)).json();
 }
 const versions={a:(await connectContacts('student-a','fixture-contact-a')).version,b:(await connectContacts('student-b','fixture-contact-b')).version};
 f.peopleResponse((url,sub)=>{
  const query=url.searchParams.get('query'),emails=url.searchParams.get('readMask')?.includes('emailAddresses');
  if(!query)return Response.json({});
  if(query==='Sam Lee')return Response.json({results:[person('sam-a','Sam Lee',emails?['same@example.invalid']:[]),person('sam-b','SAM LEE',emails?['same@example.invalid']:[])]});
  if(query==='Maya Chen')return Response.json({results:[person(sub==='fixture-contact-a'?'maya-a':'maya-b','Maya Chen',emails?[sub==='fixture-contact-a'?'maya@example.invalid':'peer@example.invalid']:[])]});
  return Response.json({});
 });
 let heldGet;
 f.peopleGetResponse(async(url,sub)=>{if(heldGet){const held=heldGet;heldGet=undefined;held.ready.resolve();await held.release.promise;}return Response.json({resourceName:url.pathname.slice('/v1/'.length),names:[{displayName:'Maya Chen',metadata:{source:{type:'CONTACT'}}}],emailAddresses:[{value:sub==='fixture-contact-a'?'maya@example.invalid':'peer@example.invalid',metadata:{source:{type:'CONTACT'}}}],metadata:{sources:[{type:'CONTACT',id:'fixture-contact'}]}});});

 const entry='/student-contact-confirmation.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-contact-confirmation',resolveId(id){if(id===entry)return '\0student-contact-confirmation';},
  load(id){if(id==='\0student-contact-confirmation')return "import React from 'react';import {createRoot} from 'react-dom/client';import Contacts from '/app/student-contacts.tsx';createRoot(document.querySelector('main')).render(React.createElement(Contacts));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(row=>row.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const calls=[],errors=[];let staleConfirm=true;
 async function open(actor){
  const context=await browser.newContext(),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.__contactCopies=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__contactCopies.push(value);}}});});
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main><script type="module" src="'+entry+'"></script>'}));
  await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**'+path+'*',async route=>{
   const body=route.request().postData()?route.request().postDataJSON():undefined;calls.push({actor,body});
   if(actor==='student-a'&&body?.operation==='confirmMatch'&&staleConfirm){staleConfirm=false;await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'This contact detail changed. Search again.'})});return;}
   const response=await f.request(actor,path,route.request().method(),body);await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  await page.goto('http://localhost/');return {context,page,panel:page.getByRole('region',{name:'Your Google Contacts'})};
 }
 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);t.after(()=>Promise.all([a.context.close(),b.context.close()]));
 const input=view=>view.panel.getByLabel('Exact saved name'),emails=view=>view.panel.getByLabel('Include saved email addresses'),submit=view=>view.panel.getByRole('button',{name:'Search saved contacts'}),results=view=>view.panel.getByRole('region',{name:'Contact search results'}),detail=view=>view.panel.getByRole('region',{name:'Verified contact detail'});
 await Promise.all([input(a).waitFor(),input(b).waitFor()]);assert.deepEqual(f.peopleGetCalls,[],'mounting never verifies a contact');
 await input(a).fill('Sam Lee');await submit(a).click();await results(a).getByText(/More than one saved contact/).waitFor();assert.equal(await results(a).getByRole('button',{name:'Verify this contact'}).count(),0,'hidden duplicate evidence cannot be selected');
 await emails(a).check();await submit(a).click();await results(a).getByText('same@example.invalid',{exact:true}).first().waitFor();assert.equal(await results(a).getByRole('button',{name:'Verify this contact'}).count(),0,'indistinguishable disclosed duplicates remain unselectable');
 await input(a).fill('Maya Chen');await submit(a).click();const choice=results(a).getByRole('button',{name:/Verify Maya Chen with maya@example\.invalid/});await choice.waitFor();assert.deepEqual(await a.page.evaluate(()=>window.__contactCopies),[],'searching and selecting never copies data');
 await choice.click();await a.panel.getByRole('alert').filter({hasText:/contact detail changed/i}).waitFor();assert.equal(await results(a).count(),0);assert.equal(await detail(a).count(),0,'a stale proof clears private candidates and detail');
 await submit(a).click();const freshChoice=results(a).getByRole('button',{name:/Verify Maya Chen with maya@example\.invalid/});await freshChoice.waitFor();
 const held={ready:Promise.withResolvers(),release:Promise.withResolvers()};heldGet=held;await freshChoice.click();await held.ready.promise;await a.panel.getByRole('status').filter({hasText:'Checking the saved contact'}).waitFor();held.release.resolve();
 await detail(a).getByText('maya@example.invalid',{exact:true}).waitFor();assert.match(await detail(a).innerText(),/verified this exact saved detail/i);
 await detail(a).getByRole('button',{name:'Copy name'}).click();await a.panel.getByRole('status').filter({hasText:'Copied name.'}).waitFor();await detail(a).getByRole('button',{name:'Copy email maya@example.invalid'}).click();await a.panel.getByRole('status').filter({hasText:'Copied email.'}).waitFor();assert.deepEqual(await a.page.evaluate(()=>window.__contactCopies),['Maya Chen','maya@example.invalid']);
 assert.equal(f.peopleGetCalls.length,1,'only the explicit successful verification reads the exact contact');
 const confirms=calls.filter(call=>call.actor==='student-a'&&call.body?.operation==='confirmMatch');assert.equal(confirms.length,2);for(const call of confirms)assert.deepEqual(Object.keys(call.body).sort(),['operation','selection','version']);assert.equal(confirms.at(-1).body.version,versions.a);
 assert.equal(await detail(b).count(),0);assert.equal(await b.page.getByText('maya@example.invalid',{exact:true}).count(),0,'another signed student cannot see the confirmed detail');
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM records').get().n,0,'search, verification and local copy create no workspace record');
 assert.equal(f.mailCalls.length,0,'Contacts confirmation does not call Gmail');assert.deepEqual(errors,[]);
});
