import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';

const require=createRequire(import.meta.url);
let playwright;
try{playwright=require('playwright');}
catch{playwright=require(join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}

test('student reviews one exact public WordPress.com blog URL and sees its verified identity and coverage',{timeout:60_000},async t=>{
 const entry='/student-wordpress-watch-ui.js',customUrl='https://mirafieldnotes.wordpress.com/feed/',canonicalUrl='https://mirafieldnotes.wordpress.com/';
 const blog={siteId:771234,title:'Mira’s Field Notes'},coverage='Latest 20 publicly published posts from this verified WordPress.com blog. Edits do not trigger alerts.';
 const calls=[],errors=[];let saved=[];
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-wordpress-watch-ui-fixture',resolveId(id){if(id===entry)return '\0student-wordpress-watch-ui';},
  load(id){if(id==='\0student-wordpress-watch-ui')return `import React from 'react';import {createRoot} from 'react-dom/client';import StudentWatches from '/app/student-public-watches.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentWatches));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(x=>x.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const context=await browser.newContext(),page=await context.newPage();t.after(()=>context.close());page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/student-workspace/watches',async route=>{
  const req=route.request(),payload=req.postData()?req.postDataJSON():undefined;let data;
  calls.push({method:req.method(),payload});
  if(req.method()==='GET')data={watches:saved};
  else if(payload.operation==='review')data={source:'wordpress-posts',url:canonicalUrl,blog,coverage,token:'synthetic-review',hours:6,channel:null,chatSuffix:null};
  else if(payload.operation==='confirm'){
   saved=[{id:'watch-mira',version:'v1',source:'wordpress-posts',url:canonicalUrl,blog,hours:6,telegram:false,status:'active',outcome:'Baseline saved',checkedAt:Date.now(),changedAt:null,alert:'',nextAt:null,pending:null,alertAt:null,alertZone:null,failureAt:null,consecutiveFailures:0,news:[]}];
   data={ok:true};
  }else throw new Error('Unexpected watch operation '+payload.operation);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.goto('http://localhost/');
 const panel=page.getByRole('region',{name:'Public page watches'});await panel.waitFor();
 const source=panel.getByLabel('Watch source');await source.selectOption('wordpress-posts');
 const url=panel.getByLabel('Public WordPress.com blog homepage or feed URL');
 assert.equal(await url.inputValue(),'https://terrytao.wordpress.com/','Tao remains available as the prefilled blog');
 await url.fill(customUrl);
 assert.equal(calls.filter(x=>x.method==='POST').length,0,'entering a blog URL does not fetch or review it automatically');
 await panel.getByRole('button',{name:'Review blog watch'}).click();
 const review=page.getByRole('region',{name:'Review blog watch'});await review.waitFor();
 const reviewCall=calls.find(x=>x.method==='POST'&&x.payload.operation==='review');assert.ok(reviewCall);
 assert.equal(reviewCall.payload.source,'wordpress-posts');assert.equal(reviewCall.payload.url,customUrl,'the exact user-entered URL is sent for server verification');
 assert.equal(await review.getByText(blog.title,{exact:false}).count(),1);
 assert.equal(await review.getByRole('link',{name:canonicalUrl}).getAttribute('href'),canonicalUrl);
 assert.match(await review.innerText(),/Only this verified blog is monitored/);
 assert.match(await review.innerText(),/Latest 20 publicly published posts from this verified WordPress\.com blog/);
 await review.getByRole('button',{name:'Confirm watch'}).click();
 const row=page.getByRole('article',{name:blog.title});await row.waitFor();
 assert.equal(await row.getByRole('link',{name:blog.title}).getAttribute('href'),canonicalUrl);
 assert.match(await row.innerText(),/Only public posts from this WordPress\.com blog are monitored/);
 assert.equal(calls.filter(x=>x.method==='POST'&&x.payload.operation==='review').length,1);
 assert.equal(calls.filter(x=>x.method==='POST'&&x.payload.operation==='confirm').length,1);
 assert.deepEqual(errors,[]);
});

test('historical Tao watch keeps the canonical link for legacy and verified rows',{timeout:60_000},async t=>{
 const entry='/student-tao-labels-fixture.js',canonical='https://terrytao.wordpress.com/';
 const name='What’s new by Terence Tao',verifiedTitle='Synthetic verified blog title';
 const bundle=await build({root:process.cwd(),configFile:false,appType:'custom',resolve:{alias:{'@':process.cwd()}},plugins:[react(),{
  name:'student-tao-labels-fixture',resolveId(id){if(id===entry)return '\0student-tao-labels-fixture';},
  load(id){if(id==='\0student-tao-labels-fixture')return `import React from 'react';import {createRoot} from 'react-dom/client';import StudentWatches from '/app/student-public-watches.tsx';createRoot(document.querySelector('#root')).render(React.createElement(StudentWatches));`;}
 }],build:{write:false,minify:false,rollupOptions:{input:entry}}});
 const script=(Array.isArray(bundle)?bundle[0]:bundle).output.find(part=>part.isEntry).code;
 const browser=await playwright.chromium.launch({headless:true});t.after(()=>browser.close());
 const page=await browser.newPage();page.setDefaultTimeout(4000);
 const other='https://synthetic-notes.wordpress.com/';
 const row=(id,url,blog)=>({id,version:'v1',source:'wordpress-posts',url,blog,hours:6,telegram:false,status:'active',outcome:'Baseline saved',news:[]});
 await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><div id="root"></div><script type="module" src="'+entry+'"></script>'}));
 await page.route('**'+entry,route=>route.fulfill({contentType:'application/javascript',body:script}));
 await page.route('**/api/student-workspace/watches',route=>route.fulfill({json:{watches:[
  row('legacy',canonical),row('verified',other,{siteId:771234,title:verifiedTitle}),
 ]}}));
 await page.goto('http://localhost/');
 const panel=page.getByRole('region',{name:'Public page watches'});await panel.waitFor();
 await panel.getByRole('article',{name:verifiedTitle,exact:true}).waitFor();
 assert.equal(await panel.getByRole('article',{name:canonical,exact:true}).count(),1);
 assert.equal(await panel.getByRole('article',{name:canonical,exact:true}).getByRole('link',{name,exact:true}).getAttribute('href'),canonical);
 assert.equal(await panel.getByRole('article',{name:verifiedTitle,exact:true}).getByRole('link',{name:verifiedTitle,exact:true}).getAttribute('href'),other);
});
