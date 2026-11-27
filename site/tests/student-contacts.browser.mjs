import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {googleFixture} from './student-google-calendar-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const path='/api/student-workspace/contacts';
const subs={'student-a':'100000000000011111','student-b':'100000000000022222'};
const scope='https://www.googleapis.com/auth/contacts.readonly';
const person=(id,name,emails=[])=>({person:{resourceName:'people/'+id,names:[{displayName:name,metadata:{source:{type:'CONTACT'}}}],emailAddresses:emails.map(value=>({value,metadata:{source:{type:'CONTACT'}}}))}});
const gate=()=>({ready:Promise.withResolvers(),release:Promise.withResolvers(),done:Promise.withResolvers()});

test('two signed workspaces confirm separate Contacts connections, compare exact duplicate names, cancel stale reads and disconnect across tabs', {timeout:120_000},async t=>{
 const entry='/student-contacts-fixture.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-contacts-fixture',resolveId(id){if(id===entry)return '\0contacts-ui';},
  load(id){if(id==='\0contacts-ui')return "import React from 'react';import {createRoot} from 'react-dom/client';import Journal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(Journal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const js=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 let f,origin,hold;
 const server=createServer(async(req,res)=>{
  try{
   const actor=req.headers.cookie?.match(/(?:^|; )fixture=(student-[ab])(?:;|$)/)?.[1],url=new URL(req.url,origin);
   if(!actor){res.writeHead(401).end();return;}
   if(url.pathname==='/'){
    const {props}=await f.landing(actor);
    res.writeHead(200,{'content-type':'text/html'}).end(`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`);return;
   }
   if(url.pathname===entry){res.writeHead(200,{'content-type':'application/javascript'}).end(js);return;}
   if(!url.pathname.startsWith('/api/')){res.writeHead(404).end();return;}
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const raw=Buffer.concat(chunks).toString(),body=raw?JSON.parse(raw):undefined;
   const response=await f.request(actor,url.pathname+url.search,req.method,body),payload=await response.text();
   const wait=actor==='student-a'&&body?.operation==='search'&&hold;
   if(wait){hold=undefined;wait.ready.resolve();await wait.release.promise;}
   res.writeHead(response.status,Object.fromEntries(response.headers)).end(payload);if(wait)wait.done.resolve();
  }catch{res.writeHead(500).end('Fixture route failed');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 origin='http://localhost:'+server.address().port;f=googleFixture(origin);t.after(f.close);f.enableContacts();
 const searches=[];
 f.peopleResponse((url,sub)=>{
  const query=url.searchParams.get('query'),emails=url.searchParams.get('readMask').includes('emailAddresses');
  searches.push({sub,query,emails});
  if(!query)return Response.json({});
  if(query==='李')return Response.json({results:[person('single','李')]});
  if(query==='Unknown')return Response.json({});
  if(query==='Provider failure')return new Response(null,{status:503});
  if(sub===subs['student-a'])return Response.json({results:[
   person('a1','Sam Lee',emails?['sam.lab@example.invalid']:[]),person('a2','SAM LEE',emails?['sam.office@example.invalid']:[]),
   ...Array.from({length:8},(_,i)=>person('other'+i,'Sam Lee '+i)),
  ]});
  return Response.json({results:[person('b1','Sam Lee',emails?['sam.other@example.invalid']:[])]});
 });

 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function session(actor){
  const context=await browser.newContext();
  await context.addCookies([{name:'fixture',value:actor,url:origin,sameSite:'Lax',httpOnly:true}]);
  await context.route('https://accounts.google.com/**',async r=>{
   const auth=new URL(r.request().url());assert.deepEqual(auth.searchParams.get('scope').split(' ').sort(),['openid',scope].sort());
   assert.equal(auth.searchParams.get('redirect_uri'),origin+path+'/callback');
   const callback=origin+f.approvalPath(auth,subs[actor]);
   await r.fulfill({contentType:'text/html',body:'<a href="'+callback.replaceAll('&','&amp;')+'">Approve fixture account</a>'});
  });
  async function tab(){
   const page=await context.newPage();page.setDefaultTimeout(9000);page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin);await page.getByRole('heading',{name:'Your student workspace'}).waitFor();
   return {page,panel:page.getByRole('region',{name:'Your Google Contacts'}),tab};
  }
  return tab();
 }
 f.config.STUDENT_CONTACTS_PARTICIPANTS=JSON.stringify(['student-a']);
 const [a,b]=await Promise.all([session('student-a'),session('student-b')]);
 assert.equal(await b.panel.count(),0);await b.page.getByRole('region',{name:'Student Google Calendar'}).waitFor();
 assert.equal((await f.request('student-b',path)).status,404);
 f.config.STUDENT_CONTACTS_PARTICIPANTS=JSON.stringify(['student-a','student-b']);await b.page.reload();
 async function connect({page,panel},actor){
  await panel.getByRole('button',{name:'Choose a Google account for Contacts'}).click();
  await page.getByRole('link',{name:'Approve fixture account'}).click();
  await panel.getByText(new RegExp('account ending in '+subs[actor].slice(-6))).waitFor();
  assert.equal(await panel.getByLabel('Exact saved name').count(),0);
  await panel.getByRole('button',{name:'Confirm read-only Contacts connection'}).click();
  await panel.getByLabel('Exact saved name').waitFor();
 }
 await Promise.all([connect(a,'student-a'),connect(b,'student-b')]);assert.equal(searches.length,0);
 const input=p=>p.panel.getByLabel('Exact saved name');
 const emails=p=>p.panel.getByLabel('Include saved email addresses');
 const found=p=>p.panel.getByRole('region',{name:'Contact search results'});
 const submit=p=>p.panel.getByRole('button',{name:'Search saved contacts',exact:true}).click();
 assert.equal(await emails(a).isChecked(),false);
 await Promise.all([input(a).fill('Sam Lee'),input(b).fill('Sam Lee')]);await emails(b).check();assert.equal(searches.length,0);
 await Promise.all([submit(a),submit(b)]);
 await found(a).getByText(/More than one saved contact has this name/).waitFor();
 assert.equal(await found(a).getByRole('listitem').count(),2);assert.equal(await found(a).getByText(/@/).count(),0);
 assert.match(await found(a).innerText(),/10-record limit/);
 assert.equal(await found(a).locator('time[datetime]').count(),1);
 assert.match(await found(a).innerText(),new RegExp(subs['student-a'].slice(-6)));
 await found(b).getByText('sam.other@example.invalid',{exact:true}).waitFor();
 assert.equal(await found(b).getByRole('listitem').count(),1);
 await emails(a).check();assert.equal(await found(a).count(),0);await submit(a);
 await found(a).getByText('sam.office@example.invalid',{exact:true}).waitFor();
 assert.ok(searches.some(x=>x.sub===subs['student-a']&&x.query==='Sam Lee'&&!x.emails));
 assert.equal(searches.filter(x=>!x.query&&x.emails).length,0);
 assert.equal(await found(a).getByText('sam.other@example.invalid').count(),0);

 const delayed=gate();hold=delayed;await submit(a);await delayed.ready.promise;
 await input(a).fill('Unknown');assert.equal(await found(a).count(),0);await submit(a);
 await found(a).getByText(/No exact name match/).waitFor();
 delayed.release.resolve();await delayed.done.promise;
 assert.equal(await found(a).getByText('sam.lab@example.invalid').count(),0);
 await input(a).fill('李');await submit(a);await found(a).getByRole('listitem').getByText('李',{exact:true}).waitFor();
 await input(a).fill('Provider failure');await submit(a);
 await a.panel.getByRole('alert').waitFor();assert.equal(await found(a).count(),0);

 const another=await a.tab();await input(another).waitFor();
 await input(another).fill('Sam Lee');await submit(another);await found(another).getByText(/2 exact matches/).waitFor();
 const late=gate();hold=late;
 await input(a).fill('Sam Lee');await submit(a);await late.ready.promise;
 await another.panel.getByRole('button',{name:'Disconnect Contacts',exact:true}).click();
 assert.equal(await found(another).count(),0);
 await another.panel.getByRole('button',{name:'Confirm disconnect',exact:true}).click();
 await Promise.all([a,another].map(p=>p.panel.getByRole('button',{name:'Choose a Google account for Contacts'}).waitFor()));
 late.release.resolve();await late.done.promise;
 assert.equal(await found(a).count(),0);assert.equal(await input(a).count(),0);
 assert.equal(await a.panel.getByRole('link',{name:'Manage app permissions in Google Account'}).getAttribute('href'),'https://myaccount.google.com/connections');
 await input(b).fill('Sam Lee');await submit(b);await found(b).getByText('sam.other@example.invalid').waitFor();
 assert.deepEqual(errors,[]);
});
