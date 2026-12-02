import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {calendarCaptureFixture,capturePath} from './student-calendar-capture-fixture.ts';

const require=createRequire(import.meta.url);let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
test('signed student checks a public Eventbrite snapshot only on click and keeps the existing calendar review and download paths',{timeout:60_000},async t=>{
 const f=calendarCaptureFixture();t.after(f.close);
 const listingUrl='https://www.eventbrite.co.uk/e/rosetta-fair-tickets-123456',missingUrl='https://www.eventbrite.co.uk/e/missing-event-tickets-999999',lumaAlias='https://lu.ma/rosetta-night',lumaUrl='https://luma.com/rosetta-night';
 const listing={'@context':'https://schema.org','@type':'Festival',name:'Rosetta fair',startDate:'2027-05-01T13:00:00Z',endDate:'2027-05-01T16:00:00Z',url:listingUrl,location:{'@type':'Place',name:'North Hall'}};
 const lumaListing={'@context':'https://schema.org','@type':'Event',eventStatus:'EventScheduled',name:'Rosetta night',startDate:'2027-05-01T13:00:00Z',endDate:'2027-05-01T16:00:00Z',url:lumaUrl,location:{'@type':'Place',name:'South Hall'}};
 const sourceRequests=[],apiRequests=[],publicReads=[],googleRequests=[],errors=[];let holdListing=false,holdGate,holdReady,origin,stage='mount',eventView={phase:'empty',version:'event-version-empty'};
 const priorFetch=globalThis.fetch;globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.hostname==='www.eventbrite.co.uk'){
   sourceRequests.push(url.href);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   if(url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
   if(url.href===listingUrl&&holdListing){holdListing=false;holdReady();await holdGate;}
   if(url.href===listingUrl)return new Response('<script type="application/ld+json">'+JSON.stringify(listing)+'</script>',{headers:{'content-type':'text/html'}});
   return new Response('<html><title>Event listing unavailable</title></html>',{headers:{'content-type':'text/html'}});
  }
  if(url.hostname==='luma.com'){
   sourceRequests.push(url.href);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   if(url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
   if(url.href===lumaUrl)return new Response('<script type="application/ld+json">'+JSON.stringify(lumaListing)+'</script><script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{initialData:{data:{event:{visibility:'public'}}}}}})+'</script>',{headers:{'content-type':'text/html'}});
   return new Response('<html><title>Event listing unavailable</title></html>',{headers:{'content-type':'text/html'}});
  }
  return priorFetch(input,init);
 };
 const entry='/public-event-capture-browser.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'public-event-capture-browser',resolveId(id){if(id===entry)return '\0public-event-capture-browser';},
  load(id){if(id==='\0public-event-capture-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import Capture from '/app/student-calendar-capture.tsx';import GoogleCalendar from '/app/student-google-calendar.tsx';createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(GoogleCalendar,{canCreate:true}),React.createElement(Capture,{googleEvent:true})));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    assert.equal((await f.landing(actor)).props.calendarCapture,true);
    res.writeHead(200,{'content-type':'text/html'}).end('<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'content-type':'application/javascript'}).end(script);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const raw=Buffer.concat(chunks),contentType=String(req.headers['content-type']??'');let body;
   if(raw.length&&contentType.startsWith('multipart/form-data'))body=await new Response(raw,{headers:{'content-type':contentType}}).formData();
   else if(raw.length)body=JSON.parse(raw.toString());
   if(url.pathname===capturePath){apiRequests.push({actor,method:req.method,body});const response=await f.request(actor,capturePath,req.method,body),responseText=await response.text();if(body?.operation==='readPublicEvent'&&response.ok)publicReads.push(JSON.parse(responseText));res.writeHead(response.status,Object.fromEntries(response.headers)).end(responseText);return;}
   if(url.pathname==='/api/student-workspace/google-calendar'){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({phase:'connected',version:'read-version-a',account:'123456'}));return;}
   if(url.pathname==='/api/student-workspace/google-event'){
    if(req.method==='GET'){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(eventView));return;}
    googleRequests.push(body);
    if(body.operation==='review-capture')eventView={phase:'review',version:'event-version-capture',source:'capture',fields:{title:'Rosetta fair',location:'North Hall',start:'2027-05-01T13:00:00.000Z',end:'2027-05-01T16:00:00.000Z',zone:'UTC',allDay:false}};
    else if(body.operation==='discard')eventView={phase:'empty',version:'event-version-empty'};
    else {res.writeHead(500).end('Unexpected event write');return;}
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(eventView));return;
   }
   res.writeHead(200,{'content-type':'application/json'}).end('{}');
  }catch(e){res.writeHead(500).end(String(e));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());origin='http://localhost:'+server.address().port;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
 await context.addCookies([{name:'fixture',value:'student-a',url:origin,sameSite:'Lax',httpOnly:true}]);await page.goto(origin);
 const capture=page.getByRole('region',{name:'Public Eventbrite event link'}),review=page.getByRole('region',{name:'Review event file'}),calendar=page.getByRole('region',{name:'Create a Google Calendar event'});
 await page.getByRole('radio',{name:'Public event link'}).check();
 const link=page.getByLabel('Public Eventbrite event URL'),zone=page.getByLabel('Time zone for display'),check=page.getByRole('button',{name:'Check public Eventbrite listing'});
 assert.equal(await zone.inputValue(),'UTC');assert.equal(await check.isDisabled(),true);assert.equal(apiRequests.filter(x=>x.body?.operation==='readPublicEvent').length,0);assert.equal(sourceRequests.length,0);
 assert.match(await capture.innerText(),/snapshot/);assert.match(await capture.innerText(),/ticket or checkout pages/);assert.match(await capture.innerText(),/guess the venue time zone/);
 await link.fill(listingUrl);assert.equal(apiRequests.filter(x=>x.body?.operation==='readPublicEvent').length,0);assert.equal(sourceRequests.length,0);
 // Let a real signed snapshot finish after switching modes. The old response must not reopen its preview.
 let release;const gate=new Promise(resolve=>{release=resolve;});t.after(()=>release?.());let arrived;const ready=new Promise(resolve=>{arrived=resolve;});holdGate=gate;holdReady=arrived;holdListing=true;stage='mode-switch-race';
 await check.click();await Promise.race([ready,page.waitForTimeout(5000).then(async()=>{throw new Error('Timed out waiting for Eventbrite snapshot: '+JSON.stringify({stage,apiRequests,sourceRequests,errors,body:await page.locator('body').innerText()}));})]);await page.getByRole('radio',{name:'Choose file'}).check();release();await page.waitForLoadState('networkidle');stage='missing-listing';
 assert.equal(await review.count(),0);await page.getByLabel('Event attachment').waitFor();
 await page.getByRole('radio',{name:'Public event link'}).check();await link.fill(missingUrl);await check.click();
 await page.getByRole('alert').filter({hasText:'Could not read that public listing'}).waitFor();assert.equal(await link.inputValue(),missingUrl);assert.equal(await review.count(),0);
 const failed=apiRequests.findLast(x=>x.body?.operation==='readPublicEvent');assert.deepEqual(failed.body,{operation:'readPublicEvent',url:missingUrl,consent:true,timeZone:'UTC'});
 await link.fill(listingUrl);assert.equal(apiRequests.filter(x=>x.body?.operation==='readPublicEvent').length,2);
 await check.click();await review.getByText('Rosetta fair',{exact:true}).waitFor();
 const success=apiRequests.findLast(x=>x.body?.operation==='readPublicEvent');assert.deepEqual(success.body,{operation:'readPublicEvent',url:listingUrl,consent:true,timeZone:'UTC'});
 assert.equal(sourceRequests.filter(x=>x===listingUrl).length,2,'one read for the stale mode-switch request and one for the current review');
 assert.match(await review.innerText(),/Public Eventbrite snapshot checked/);
 const publicLink=review.getByRole('link',{name:'Open public Eventbrite listing'});assert.equal(await publicLink.getAttribute('href'),listingUrl);assert.equal(await publicLink.getAttribute('rel'),'noopener noreferrer');
 await review.getByText('North Hall',{exact:true}).waitFor();assert.equal(await review.getByRole('button',{name:'Approve and download .ics'}).count(),1);assert.equal(await review.getByRole('button',{name:'Review for Google Calendar'}).count(),1);
 await review.getByRole('button',{name:'Review for Google Calendar'}).click();await calendar.getByText('Rosetta fair',{exact:true}).waitFor();assert.equal(googleRequests.filter(x=>x.operation==='review-capture').length,1);assert.equal(googleRequests.some(x=>['authorize','create'].includes(x.operation)),false);
 const download=page.waitForEvent('download');await review.getByRole('button',{name:'Approve and download .ics'}).click();assert.equal((await download).suggestedFilename(),'oron-event.ics');
 // A legacy lu.ma link is classified without fetching the alias. Reading stays behind the user's explicit button click.
 const lumaPage=await context.newPage();lumaPage.setDefaultTimeout(7000);lumaPage.on('pageerror',e=>errors.push(e.message));await lumaPage.goto(origin);
 await lumaPage.getByRole('radio',{name:'Public event link'}).check();
 const initialLink=lumaPage.getByLabel('Public Eventbrite event URL'),initialCheck=lumaPage.getByRole('button',{name:'Check public Eventbrite listing'});
 assert.equal(await initialCheck.isDisabled(),true);await initialLink.fill(lumaAlias);
 const lumaCapture=lumaPage.getByRole('region',{name:'Public Luma event link'}),lumaLink=lumaPage.getByLabel('Public Luma event URL'),lumaCheck=lumaPage.getByRole('button',{name:'Check public Luma listing'});
 assert.equal(await lumaLink.inputValue(),lumaAlias);assert.equal(await lumaCheck.isDisabled(),false);
 assert.equal(apiRequests.filter(x=>x.body?.operation==='readPublicEvent').length,3);assert.equal(sourceRequests.some(x=>x.startsWith('https://luma.com/')),false);
 await lumaCapture.getByLabel('Time zone for display').fill('Europe/London');
 assert.equal(sourceRequests.some(x=>x.includes('lu.ma')),false);assert.equal(sourceRequests.some(x=>x.startsWith('https://luma.com/')),false);
 await lumaCheck.click();await lumaPage.getByRole('region',{name:'Review event file'}).getByText('Rosetta night',{exact:true}).waitFor();
 const lumaReview=lumaPage.getByRole('region',{name:'Review event file'}),lumaSuccess=apiRequests.findLast(x=>x.body?.operation==='readPublicEvent');
 assert.deepEqual(lumaSuccess.body,{operation:'readPublicEvent',url:lumaAlias,consent:true,timeZone:'Europe/London'});
 assert.equal(sourceRequests.some(x=>x.includes('lu.ma')),false,'the legacy alias is canonicalized before fetching');
 assert.equal(sourceRequests.filter(x=>x===lumaUrl).length,1,'one canonical public listing read');
 assert.equal(publicReads.length,3);const lumaRead=publicReads.at(-1);
 assert.equal(lumaRead.source.name,'Public Luma listing');assert.equal(lumaRead.source.url,lumaUrl);assert.equal(typeof lumaRead.source.checkedAt,'number');
 await lumaReview.getByText('South Hall',{exact:true}).waitFor();assert.match(await lumaReview.innerText(),/Europe\/London/);
 assert.match(await lumaReview.innerText(),/May 1, 2027/);
 const lumaSourceText=await lumaReview.getByRole('region',{name:'Public source snapshot'}).innerText();
 assert.equal(lumaSourceText.replace(/\n+/g,'\n'),'Public Luma snapshot checked '+await page.evaluate(timestamp=>new Date(timestamp).toLocaleString(),lumaRead.source.checkedAt)+'\nOpen public Luma listing');
 const lumaPublicLink=lumaReview.getByRole('link',{name:'Open public Luma listing'});assert.equal(await lumaPublicLink.getAttribute('href'),lumaUrl);assert.equal(await lumaPublicLink.getAttribute('rel'),'noopener noreferrer');
 const lumaDownload=lumaPage.waitForEvent('download');await lumaReview.getByRole('button',{name:'Approve and download .ics'}).click();assert.equal((await lumaDownload).suggestedFilename(),'oron-event.ics');
 assert.deepEqual(errors,[]);
});
