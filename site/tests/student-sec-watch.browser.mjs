import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {env} from 'cloudflare:workers';
import react from '@vitejs/plugin-react';
import {build} from 'vite';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
const issuers={AAPL:'0000320193',MSFT:'0000789019'};
const browse=issuer=>'https://www.sec.gov/edgar/browse/?CIK='+issuers[issuer]+'&owner=exclude';
const accession=(issuer,id)=>issuers[issuer]+'-26-'+String(id).padStart(6,'0');
function indexLink(issuer,id){
 const number=accession(issuer,id);
 return 'https://www.sec.gov/Archives/edgar/data/'+Number(issuers[issuer])+'/'+number.replaceAll('-','')+'/'+number+'-index.htm';
}
const watches='/api/student-workspace/watches';

test('two student workspaces review exact SEC issuers, baseline old filings silently and route new filings only to the chosen private destination',async t=>{
 const f=await studentTelegramFixture();t.after(f.close);
 const {tickStudentWatches}=await import('../lib/oron/student-public-watch.ts');
 let now=Date.parse('2026-11-26T11:00:00Z');
 t.mock.method(Date,'now',()=>now);
 const both=['student-a','student-b'];
 const enable=(key,actors)=>{env[key]=JSON.stringify(actors);};
 enable('STUDENT_PUBLIC_WATCH_PARTICIPANTS',['student-a']);
 enable('STUDENT_SEC_FILINGS_PARTICIPANTS',both);
 await f.link('student-a',101);
 const transport=globalThis.fetch,reads=[];
 const filings={AAPL:[1],MSFT:[1]};
 globalThis.fetch=async(input,init)=>{
  const url=String(input);
  if(url.startsWith('https://api.telegram.org/'))return transport(input,init);
  const issuer=Object.keys(issuers).find(key=>url==='https://data.sec.gov/submissions/CIK'+issuers[key]+'.json');
  assert.ok(issuer,'Unexpected external request');
  reads.push(issuer);
  const ids=filings[issuer];
  return Response.json({cik:Number(issuers[issuer]),tickers:[issuer],filings:{recent:{
   form:ids.map(id=>id===1?'10-K':'8-K/A'),filingDate:ids.map(()=> '2026-07-31'),
   acceptanceDateTime:ids.map(()=> '2026-07-30T18:03:31Z'),accessionNumber:ids.map(id=>accession(issuer,id)),
  }}});
 };

 const entry='/student-sec-watch.js';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-sec-watch',resolveId(id){if(id===entry)return '\0student-sec-watch';},
  load(id){if(id==='\0student-sec-watch')return "import React from 'react';import {createRoot} from 'react-dom/client';import StudentJournal from '/app/student-journal.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentJournal,JSON.parse(document.body.dataset.props)));";}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const errors=[];
 async function open(actor){
  const ctx=await browser.newContext({timezoneId:'America/Los_Angeles'}),page=await ctx.newPage();
  page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(String(e)));
  await page.route('https://student.example.test/',async r=>{
   const {branch,props}=await f.landing(actor);assert.equal(branch,'StudentShell');
   await r.fulfill({contentType:'text/html',body:`<!doctype html><body data-props='${JSON.stringify(props)}'><div id="root"></div><script type="module" src="${entry}"></script></body>`});
  });
  await page.route('**'+entry,r=>r.fulfill({contentType:'application/javascript',body:script}));
  await page.route('**/api/**',async route=>{
   const req=route.request(),res=await f.request(actor,new URL(req.url()).pathname,req.method(),req.postData()?req.postDataJSON():undefined);
   await route.fulfill({status:res.status,contentType:'application/json',body:await res.text()}).catch(()=>{});
  });
  await page.goto('https://student.example.test/');await page.getByRole('heading',{name:'Your student workspace'}).waitFor();return page;
 }

 const [a,b]=await Promise.all([open('student-a'),open('student-b')]);
 const menu=p=>p.getByLabel('Watch source');
 const review=p=>p.getByRole('region',{name:'Review filing watch'});
 const watchCard=(p,issuer)=>p.getByRole('article',{name:browse(issuer),exact:true});
 const refresh=p=>p.getByRole('button',{name:'Refresh watch status'}).click();
 const openReview=p=>p.getByRole('button',{name:'Review filing watch'}).click();
 const tick=()=>tickStudentWatches('private-owner',now);
 assert.equal(await menu(b).count(),0);await b.getByRole('heading',{name:'Company filings'}).waitFor();
 enable('STUDENT_PUBLIC_WATCH_PARTICIPANTS',both);enable('STUDENT_SEC_FILINGS_PARTICIPANTS',['student-a']);
 await b.reload();await menu(b).waitFor();assert.equal(await menu(b).locator('option[value="sec-filings"]').count(),0);
 assert.equal(await b.getByRole('heading',{name:'Company filings'}).count(),0);
 assert.equal((await f.request('student-b',watches,'POST',{operation:'review',source:'sec-filings',url:'MSFT',hours:1,telegram:false})).status,404);
 enable('STUDENT_SEC_FILINGS_PARTICIPANTS',both);await b.reload();
 async function choose(page,issuer){
  await menu(page).selectOption('sec-filings');await page.getByLabel('Filing issuer').selectOption(issuer);
  await page.getByLabel('Check frequency',{exact:true}).selectOption('1');
 }
 await choose(a,'AAPL');await choose(b,'MSFT');
 assert.equal(await b.getByRole('checkbox',{name:/Alert my verified/}).count(),0);
 await a.getByRole('checkbox',{name:/Alert my verified/}).check();
 assert.equal(reads.length,0);delete env.SEC_CONTACT_EMAIL;
 await openReview(a);await a.getByRole('alert').filter({hasText:/SEC|contact/i}).waitFor();assert.equal(await review(a).count(),0);
 assert.equal((await (await f.request('student-a',watches)).json()).watches.length,0);
 env.SEC_CONTACT_EMAIL='fixture@example.invalid';
 await openReview(a);await review(a).getByText('Apple (AAPL) SEC filings',{exact:true}).waitFor();
 await review(a).getByText(/Every 1 hour.*private chat ending in 101/).waitFor();
 await review(a).getByText(/8-K/).waitFor();
 await openReview(b);await review(b).getByText('Microsoft (MSFT) SEC filings',{exact:true}).waitFor();
 await review(b).getByText(/Every 1 hour.*Workspace only/).waitFor();
 await tick();
 assert.equal(f.sends.length,0);
 assert.equal((await (await f.request('student-a',watches)).json()).watches.length,0);
 await review(a).getByRole('button',{name:'Confirm watch'}).click();
 await review(b).getByRole('button',{name:'Confirm watch'}).click();
 await watchCard(a,'AAPL').getByText('Awaiting first check').waitFor();
 await watchCard(b,'MSFT').getByText('Awaiting first check').waitFor();
 await tick();await refresh(a);await refresh(b);
 await watchCard(a,'AAPL').getByText(/Baseline saved/i).waitFor();await watchCard(b,'MSFT').getByText(/Baseline saved/i).waitFor();
 assert.equal(f.sends.length,0);
 now+=3600_000;filings.AAPL.unshift(2);filings.MSFT.unshift(2);await tick();await refresh(a);await refresh(b);
 for(const [page,issuer,other] of [[a,'AAPL','MSFT'],[b,'MSFT','AAPL']]){
  const list=watchCard(page,issuer).getByRole('list',{name:'Verified SEC filings'});
  const newFiling=list.getByRole('link',{name:issuer+' Form 8-K/A'});
  await newFiling.waitFor();assert.equal(await newFiling.getAttribute('href'),indexLink(issuer,2));
  const row=list.getByRole('listitem').filter({hasText:issuer+' Form 8-K/A'});
  assert.match(await row.innerText(),/Filed 31 Jul 2026/);assert.doesNotMatch(await row.innerText(),/UTC|Accepted|[0-9]{2}:[0-9]{2}/);
  assert.equal(await row.locator('time').getAttribute('datetime'),'2026-07-31');assert.equal(await watchCard(page,other).count(),0);
 }
 assert.deepEqual(f.sends.map(item=>item.chatId),['101']);assert.match(f.sends[0].text,/AAPL/);assert.ok(f.sends[0].text.includes(indexLink('AAPL',2)));
 now+=3600_000;await tick();assert.equal(f.sends.length,1);
 enable('STUDENT_SEC_FILINGS_PARTICIPANTS',['student-b']);const appleReads=reads.filter(id=>id==='AAPL').length;
 now+=3600_000;filings.AAPL.unshift(3);await tick();assert.equal(reads.filter(id=>id==='AAPL').length,appleReads);assert.equal(f.sends.length,1);
 await a.reload();await menu(a).waitFor();assert.equal(await menu(a).locator('option[value="sec-filings"]').count(),0);
 await watchCard(a,'AAPL').getByText(/SEC watch access|operator contact changed/i).waitFor();
 assert.equal(await watchCard(a,'AAPL').getByRole('list',{name:'Verified SEC filings'}).count(),0);
 assert.deepEqual(errors,[]);
});
