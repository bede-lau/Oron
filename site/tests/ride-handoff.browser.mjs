import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {studentFixture} from './student-workspace-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const {db}=await import('../lib/oron/store.ts'),{conversationStore}=await import('../lib/oron/conversations.ts');

test('Chromium receives the owner chat review and opens the exact Uber link only after a click',async t=>{
 const f=studentFixture();t.after(f.close);
 const serverCalls=[];t.mock.method(globalThis,'fetch',async url=>{serverCalls.push(String(url));throw Error('Unexpected outbound provider call');});
 const room=await conversationStore(db()).create('private-owner');
 const entry='/ride.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'ride-browser',resolveId(id){if(id===entry)return '\0ride';},load(id){if(id==='\0ride')return `import React from 'react';import {createRoot} from 'react-dom/client';
import {ExactSources} from '/components/oron/exact-agent-cards/sources.tsx';const r=createRoot(document.querySelector('main'));document.querySelector('form').onsubmit=async e=>{e.preventDefault();
const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:e.target.elements.message.value,conversationId:${JSON.stringify(room.id)},requestId:crypto.randomUUID()})});
const data=await res.json();document.querySelector('output').textContent=data.reply.summary;r.render(React.createElement(ExactSources,{sources:data.reply.sources}));};`;}}
 ],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(i=>i.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const ctx=await browser.newContext(),page=await ctx.newPage(),outbound=[];
 await ctx.route('https://m.uber.com/**',async r=>{outbound.push({url:r.request().url(),referer:r.request().headers().referer});await r.fulfill({contentType:'text/html',body:'<title>Intercepted rider handoff</title>'});});
 await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<form><label>Message<input name="message"></label><button>Send</button></form><output></output><main></main><script type="module" src="/ride.js"></script>'}));
 await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/chat',async r=>{const res=await f.request('private-owner','/api/chat','POST',r.request().postDataJSON());await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});});
 await page.goto('https://fixture.example/');
 async function send(text){await page.getByLabel('Message').fill(text);await page.getByRole('button',{name:'Send'}).click();}
 await send('Get an Uber from London Euston station to London Paddington station');
 await page.getByText(/Review your Uber handoff/).waitFor();assert.equal(await page.getByRole('link').count(),0);
 await send('Prepare Uber link');const link=page.getByRole('link',{name:'Open Uber with the reviewed route'});await link.waitFor();
 assert.equal(outbound.length,0);assert.equal(await link.getAttribute('rel'),'noreferrer noopener');
 const popup=ctx.waitForEvent('page');await link.click();const handed=await popup;await handed.waitForLoadState();
 assert.equal(outbound.length,1);assert.equal(outbound[0].referer,undefined);const target=new URL(outbound[0].url);
 assert.equal(target.origin+target.pathname,'https://m.uber.com/looking');assert.equal(JSON.parse(target.searchParams.get('drop[0]')).addressLine1,'London Paddington station');
 assert.equal(JSON.parse(target.searchParams.get('pickup')).addressLine1,'London Euston station');assert.deepEqual(serverCalls,[]);
});
