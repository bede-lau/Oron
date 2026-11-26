import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {groceryFixture} from './grocery-basket-fixture.ts';
const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}


test('Chromium reviews owner chat handoffs and exposes each exact ride, basket or telephone destination only after approval',async t=>{
 const f=await groceryFixture();t.after(f.close);
 const room=f.room,serverCalls=f.requests;
 const entry='/ride.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'ride-browser',resolveId(id){if(id===entry)return '\0ride';},load(id){if(id==='\0ride')return `import React from 'react';import {createRoot} from 'react-dom/client';
import {ReviewedCallLink} from '/components/oron/reviewed-call-link.tsx';import {readReply} from '/app/oron-shared.tsx';import {ExactSources} from '/components/oron/exact-agent-cards/sources.tsx';const r=createRoot(document.querySelector('main'));document.querySelector('form').onsubmit=async e=>{e.preventDefault();
const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:e.target.elements.message.value,conversationId:${JSON.stringify(room.id)},requestId:crypto.randomUUID()})});
const data=await res.json();document.querySelector('output').textContent=data.reply.summary;const reply=readReply(data.reply);r.render(React.createElement(React.Fragment,null,React.createElement(ExactSources,{sources:reply.sources}),reply.callHandoff&&React.createElement(ReviewedCallLink,reply.callHandoff)));};`;}}
 ],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(i=>i.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const ctx=await browser.newContext(),page=await ctx.newPage(),outbound=[];
 const basketClicks=[];
 await ctx.route('https://hodmedods.co.uk/**',async r=>{basketClicks.push({url:r.request().url(),headers:r.request().headers()});await r.fulfill({contentType:'text/html',body:'<title>Intercepted cart link</title>'});});
 await ctx.route('https://m.uber.com/**',async r=>{outbound.push({url:r.request().url(),referer:r.request().headers().referer});await r.fulfill({contentType:'text/html',body:'<title>Intercepted rider handoff</title>'});});
 await page.route('https://fixture.example/',r=>r.fulfill({contentType:'text/html',body:'<form><label>Message<input name="message"></label><button>Send</button></form><output></output><main></main><script type="module" src="/ride.js"></script>'}));
 await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/chat',async r=>{const res=await f.request('private-owner','/api/chat','POST',r.request().postDataJSON());await r.fulfill({status:res.status,contentType:'application/json',body:await res.text()});});
 await page.goto('https://fixture.example/');
 async function send(text){await page.getByLabel('Message').fill(text);await page.getByRole('button',{name:'Send'}).click();}
 await page.evaluate(()=>{
  window.callClicks=[];
  document.addEventListener('click',event=>{const a=event.target.closest('a[href^="tel:"]');if(a){event.preventDefault();window.callClicks.push({href:a.getAttribute('href'),trusted:event.isTrusted});}});
 });
 await send('Call +44 7700 900123');
 await page.getByText(/Review the call destination/).waitFor();assert.equal(await page.locator('a[href^="tel:"]').count(),0);
 await send('Prepare call link');const dial=page.getByRole('link',{name:'Open calling app for +447700900123'});await dial.waitFor();
 assert.deepEqual(serverCalls,[]);assert.deepEqual(await page.evaluate(()=>window.callClicks),[]);
 assert.equal(await dial.getAttribute('href'),'tel:+447700900123');await dial.click();
 assert.deepEqual(await page.evaluate(()=>window.callClicks),[{href:'tel:+447700900123',trusted:true}]);assert.deepEqual(serverCalls,[]);
 await send('Get an Uber from London Euston station to London Paddington station');
 await page.getByText(/Review your Uber handoff/).waitFor();assert.equal(await page.getByRole('link').count(),0);
 await send('Prepare Uber link');const link=page.getByRole('link',{name:'Open Uber with the reviewed route'});await link.waitFor();
 assert.equal(outbound.length,0);assert.equal(await link.getAttribute('rel'),'noreferrer noopener');
 const popup=ctx.waitForEvent('page');await link.click();const handed=await popup;await handed.waitForLoadState();
 assert.equal(outbound.length,1);assert.equal(outbound[0].referer,undefined);const target=new URL(outbound[0].url);
 assert.equal(target.origin+target.pathname,'https://m.uber.com/looking');assert.equal(JSON.parse(target.searchParams.get('drop[0]')).addressLine1,'London Paddington station');
 assert.equal(JSON.parse(target.searchParams.get('pickup')).addressLine1,'London Euston station');assert.deepEqual(serverCalls,[]);
 await send('Build a grocery basket with 2 x 500g jumbo oats and 1kg split yellow peas');
 await page.getByText(/Review these grocery packs/).waitFor();assert.equal(await page.getByRole('link').count(),0);
 await send('Prepare basket link');const basket=page.getByRole('link',{name:'Open reviewed Hodmedod’s basket'});await basket.waitFor();
 assert.equal(basketClicks.length,0);assert.equal(await basket.getAttribute('rel'),'noreferrer noopener');
 const next=ctx.waitForEvent('page');await basket.click();await (await next).waitForLoadState();
 assert.equal(basketClicks.length,1);const clicked=basketClicks[0];assert.equal(clicked.url,'https://hodmedods.co.uk/buy/20904720433206:2,11497076677:1?continue_to=%2Fcart');
 assert.equal(clicked.headers.referer,undefined);assert.equal(clicked.headers.cookie,undefined);
 assert.deepEqual(serverCalls,['/api/2026-10/graphql.json','/api/2026-10/graphql.json','/.well-known/ucp']);

});
