import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {api,googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
test('two private browsers choose, review, read and disconnect their own Google fixture accounts',{timeout:60_000},async t=>{
 const entry='/google-calendar-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},
  plugins:[react(),{name:'student-google-browser',resolveId(id){if(id===entry)return '\0student-google-browser';},
   load(id){if(id==='\0student-google-browser')return `import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.getElementById('root')).render(React.createElement(StudentJournal,{googleCalendar:true}));`;}}],
  build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 let f,origin;
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    assert.equal((await f.landing(actor)).props.googleCalendar,true);
    res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>');return;
   }
   if(url.pathname===entry){res.writeHead(200,{'Content-Type':'application/javascript'}).end(js);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=Buffer.concat(chunks).toString(),response=await f.request(actor,url.pathname+url.search,req.method,body?JSON.parse(body):undefined);
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(await response.text());
  }catch{res.writeHead(500).end('Fixture route failed');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 origin='http://localhost:'+server.address().port;f=googleFixture(origin);t.after(f.close);
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor,sub){
  const context=await browser.newContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await context.addCookies([{name:'fixture',value:actor,url:origin,sameSite:'Lax',httpOnly:true}]);
  await page.route('https://accounts.google.com/**',r=>{
   const url=new URL(r.request().url());assert.equal(url.pathname,'/o/oauth2/v2/auth');assert.equal(url.searchParams.get('redirect_uri'),origin+api+'/callback');
   return r.fulfill({contentType:'text/html',body:'<a href="'+origin+f.approvalPath(url,sub).replaceAll('&','&amp;')+'">Approve synthetic Google account</a>'});
  });
  await page.goto(origin);const panel=page.getByRole('region',{name:'Student Google Calendar'});
  await panel.getByRole('button',{name:'Choose a Google account'}).click();
  await page.getByRole('link',{name:'Approve synthetic Google account'}).click();
  await panel.getByText(new RegExp('verified the account ending in '+sub.slice(-6))).waitFor({timeout:6500});
  return {page,panel};
 }
 const one=await open('student-a','100000000000001001'),two=await open('student-b','100000000000002002');
 assert.equal(f.calls.some(c=>c.path.endsWith('/events')),false);
 for(const student of [one,two])await student.panel.getByRole('button',{name:'Confirm read-only connection'}).click();
 await one.panel.getByLabel('Calendar time zone').fill('Asia/Tokyo');await one.panel.getByRole('button',{name:'Read tomorrow'}).click();
 await one.panel.getByText(/Seminar 100000000000001001/).waitFor();await one.panel.getByText(/first 50 entries/).waitFor();
 assert.equal(await two.panel.getByText(/Seminar/).count(),0);
 await two.panel.getByRole('button',{name:'Read today'}).click();await two.panel.getByText(/Seminar 100000000000002002/).waitFor();
 const secondTab=await one.page.context().newPage();await secondTab.goto(origin);
 const sameAccount=secondTab.getByRole('region',{name:'Student Google Calendar'});
 await sameAccount.getByRole('button',{name:'Read today'}).click();await sameAccount.getByText(/Seminar 100000000000001001/).waitFor();
 await one.panel.getByRole('button',{name:'Disconnect from this workspace'}).click();
 await one.panel.getByRole('button',{name:'Keep connection'}).click();await one.panel.getByRole('button',{name:'Disconnect from this workspace'}).click();
 await one.panel.getByRole('button',{name:'Confirm disconnect'}).click();await one.panel.getByRole('button',{name:'Choose a Google account'}).waitFor();
 await sameAccount.getByRole('button',{name:'Choose a Google account'}).waitFor();
 assert.equal(await sameAccount.getByText(/Seminar/).count(),0);assert.equal(await one.panel.getByText(/Seminar/).count(),0);assert.equal((await f.status('student-b')).phase,'connected');
 assert.equal((await f.request('student-a',api)).status,200);assert.deepEqual(errors,[]);
});
