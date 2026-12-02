import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {eventApi,googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const actor='student-a',peer='student-b',sub='100000000000001011';
test('a signed student reviews, moves, cancels, and verifies a private Google Calendar event without replay',{timeout:60_000},async t=>{
 const entry='/student-google-event-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-google-event-browser',resolveId(id){if(id===entry)return '\0student-google-event-browser';},
  load(id){if(id==='\0student-google-event-browser')return "import React from 'react';import {createRoot} from 'react-dom/client';import Event from '/app/student-google-event.tsx';const props=window.__eventProps;createRoot(document.getElementById('root')).render(React.createElement(Event,props));";},
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 let f,origin;const calls=[],errors=[];
 const server=createServer(async(req,res)=>{
  try{
   const who=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!who){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    const read=await f.status(who);res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><div id="root"></div><script>window.__eventProps='+JSON.stringify({readVersion:read.version,account:sub.slice(-6)})+'</script><script type="module" src="'+entry+'"></script>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'Content-Type':'application/javascript'}).end(script);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const raw=Buffer.concat(chunks).toString(),body=raw?JSON.parse(raw):undefined;
   calls.push({actor:who,method:req.method,path:url.pathname,body});const response=await f.request(who,url.pathname+url.search,req.method,body);
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(await response.text());
  }catch(error){res.writeHead(500,{'Content-Type':'text/plain'}).end(String(error));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());origin='http://localhost:'+server.address().port;
 f=googleFixture(origin);t.after(f.close);f.enableWrites();
 const read=await f.connect(actor,sub),year=new Date().getUTCFullYear()+1;
 const fields={title:'Private seminar',location:'Room 4',zone:'Europe/London',start:year+'-06-15T14:00',end:year+'-06-15T15:00'};
 const event=async body=>{const response=await f.request(actor,eventApi,'POST',body);return {status:response.status,data:await response.json()};};
 let reviewed=await event({operation:'review',readVersion:read.version,version:null,fields});assert.equal(reviewed.status,200);
 let authorized=await event({operation:'authorize',version:reviewed.data.version});assert.equal((await f.request(actor,f.approvalPath(new URL(authorized.data.url),sub))).status,303);
 let ready=await (await f.request(actor,eventApi)).json();assert.equal(ready.phase,'ready');const created=await event({operation:'create',version:ready.version});assert.equal(created.data.phase,'verified');
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 async function pageFor(who){const context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(8_000);page.on('pageerror',error=>errors.push(error.message));await context.addCookies([{name:'fixture',value:who,url:origin,httpOnly:true,sameSite:'Lax'}]);await page.route('https://accounts.google.com/**',route=>{const url=new URL(route.request().url());return route.fulfill({contentType:'text/html',body:'<a href="'+origin+f.approvalPath(url,sub)+'">Approve synthetic Google account</a>'});});await page.goto(origin);return {context,page};}
 const a=await pageFor(actor),b=await pageFor(peer),panel=a.page.getByRole('region',{name:'Create a Google Calendar event'});
 await panel.getByRole('button',{name:'Move this event'}).click();await a.page.waitForFunction(()=>document.activeElement?.textContent==='Move this event');
 const move=panel.getByRole('form',{name:'Move Google Calendar event'});await move.getByLabel('New local start').fill(year+'-06-16T16:00');await move.getByLabel('New local end').fill(year+'-06-16T17:00');await move.getByRole('button',{name:'Review event move'}).click();
 const moveReceipt=panel.getByRole('region',{name:'Google Calendar event move'});await moveReceipt.getByText(/Existing time/).waitFor();await moveReceipt.getByText(year+'-06-16 16:00 to '+year+'-06-16 17:00 · Europe/London',{exact:true}).waitFor();
 const reviewCall=calls.findLast(call=>call.body?.operation==='reviewMove');assert.deepEqual(reviewCall.body,{operation:'reviewMove',readVersion:read.version,version:created.data.version,start:year+'-06-16T16:00',end:year+'-06-16T17:00',zone:'Europe/London'});assert.equal(f.moves.length,0);
 await panel.getByRole('button',{name:'Authorize this move with Google'}).click();await a.page.getByRole('link',{name:'Approve synthetic Google account'}).click();await panel.getByRole('button',{name:'Confirm event move'}).waitFor();
 await panel.getByRole('button',{name:'Confirm event move'}).click();await panel.getByRole('status').filter({hasText:'Moved and verified'}).waitFor();assert.equal(f.moves.length,1);
 const moveCall=calls.findLast(call=>call.body?.operation==='move');assert.deepEqual(moveCall.body,{operation:'move',version:moveCall.body.version});assert.equal(await b.page.getByRole('button',{name:'Move this event'}).count(),0);
 await panel.getByRole('button',{name:'Move this event'}).click();const retry=panel.getByRole('form',{name:'Move Google Calendar event'});await retry.getByLabel('New local start').fill(year+'-06-17T16:00');await retry.getByLabel('New local end').fill(year+'-06-17T17:00');await retry.getByRole('button',{name:'Review event move'}).click();await panel.getByRole('button',{name:'Authorize this move with Google'}).click();await a.page.getByRole('link',{name:'Approve synthetic Google account'}).click();await panel.getByRole('button',{name:'Confirm event move'}).waitFor();
 f.refuseMove(true);await panel.getByRole('button',{name:'Confirm event move'}).click();await panel.getByRole('status').filter({hasText:'may have changed'}).waitFor();assert.equal(await panel.getByRole('button',{name:'Confirm event move'}).count(),0);await panel.getByRole('button',{name:'Discard move review and restore event'}).click();await panel.getByRole('status').filter({hasText:'Moved and verified'}).waitFor();await panel.getByRole('region',{name:'Google Calendar event move'}).getByText(year+'-06-16 16:00 to '+year+'-06-16 17:00 · Europe/London',{exact:true}).waitFor();
 assert.equal(f.moves.length,1);
 // Cancellation is a separate review. Discarding it before authorization does not delete the event.
 await panel.getByRole('button',{name:'Review event cancellation'}).click();await panel.getByRole('button',{name:'Authorize this cancellation with Google'}).waitFor();
 const cancelReview=calls.findLast(call=>call.body?.operation==='reviewCancel');assert.deepEqual(cancelReview.body,{operation:'reviewCancel',readVersion:read.version,version:cancelReview.body.version});assert.equal(f.deletes.length,0);
 await panel.getByRole('button',{name:'Discard cancellation review and restore event'}).click();await panel.getByRole('status').filter({hasText:'Moved and verified'}).waitFor();assert.equal(f.deletes.length,0);
 await panel.getByRole('button',{name:'Review event cancellation'}).click();await panel.getByRole('button',{name:'Authorize this cancellation with Google'}).click();await a.page.getByRole('link',{name:'Approve synthetic Google account'}).click();await panel.getByRole('button',{name:'Confirm event cancellation'}).waitFor();
 await panel.getByRole('button',{name:'Confirm event cancellation'}).click();await panel.getByRole('status').filter({hasText:'Cancelled and verified'}).waitFor();assert.equal(f.deletes.length,1);
 const cancelCall=calls.findLast(call=>call.body?.operation==='cancel');assert.deepEqual(cancelCall.body,{operation:'cancel',version:cancelCall.body.version});assert.equal(await panel.getByRole('button',{name:'Review event cancellation'}).count(),0);assert.deepEqual(errors,[]);
});
