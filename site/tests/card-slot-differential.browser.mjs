// Run from site with node --test tests/card-slot-differential.browser.mjs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

const require=createRequire(import.meta.url);
const root=fileURLToPath(new URL('../',import.meta.url));
const original='74cf8b2a9716b2858804da827ffeae0750c52d9a';
const expected=['Card','CardAction','CardContent','CardDescription','CardFooter','CardFrame','CardFrameAction','CardFrameDescription','CardFrameFooter','CardFrameHeader','CardFrameTitle','CardHeader','CardPanel','CardTitle'];
const browserEntry='virtual:card-slot-browser';
const baselineModule='virtual:baseline-card-slots';
const componentPath='components/ui/card.tsx';

const fixture=`
import React, {useEffect} from 'react';
import {hydrateRoot} from 'react-dom/client';
import {renderToString} from 'react-dom/server.browser';
import * as baseline from '${baselineModule}';
import * as candidate from '/${componentPath}';

function createCase(name, Component, variant, log) {
 const item=name+' '+variant;
 const props={
  key:variant,
  'data-case':item,
  'aria-label':item,
  className:'px-1 rounded-none text-sm',
  style:{color:'rgb(32, 16, 8)'},
  onClick:()=>log.push(['component click',item]),
  ref:node=>{if(node)log.push(['component ref',item,node.localName]);},
 };
 if(variant==='render element'){
  props.render=React.createElement('article',{
   'data-slot':'custom-slot',className:'pt-9',style:{backgroundColor:'rgb(11, 22, 33)'},
   onClick:()=>log.push(['element click',item]),
   ref:node=>{if(node)log.push(['element ref',item,node.localName]);},
  });
 }else if(variant==='render callback'){
  props.render=(merged,state)=>React.createElement('aside',{
   ...merged,'data-render-state':JSON.stringify(state),'data-custom':'callback',
  });
 }
 return React.createElement(Component,props,React.createElement('span',null,item));
}

function probe(components,id){
 const target=document.getElementById(id), log=[], errors=[];
 let initialHtml;
 const names=Object.keys(components).sort();
 const done=new Promise(resolve=>{
  function Fixture(){
   useEffect(resolve,[]);
   return names.map(name=>React.createElement('section',{key:name},
    ['default','render element','render callback'].map(variant=>createCase(name,components[name],variant,log))));
  }
  const view=React.createElement(Fixture);
  initialHtml=renderToString(view);
  target.innerHTML=initialHtml;
  hydrateRoot(target,view,{onRecoverableError:error=>errors.push(error.message)});
 });
 return done.then(()=>{
  for(const element of target.querySelectorAll('[data-case]'))element.click();
  return {initialHtml,hydratedHtml:target.innerHTML,errors,log,names,sameAlias:components.CardContent===components.CardPanel};
 });
}
window.cardParity=Promise.all([probe(baseline,'original'),probe(candidate,'candidate')]);
`;

test('Card slots preserve rendered markup, hydration, handlers, refs and named exports',{timeout:30_000},async t=>{
 let playwright;
 try{playwright=require('playwright');}
 catch{playwright=require(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
 const pinnedSource=execFileSync('git',['show',original+':site/'+componentPath],{cwd:root,encoding:'utf8'});
 const modules=new Map([[browserEntry,fixture],[baselineModule,pinnedSource]]);
 const bundle=await build({
  root,configFile:false,logLevel:'error',base:'./',resolve:{alias:{'@':root}},
  plugins:[{
   name:'card-slot-differential',
   resolveId(id){if(modules.has(id))return '\0'+id+'.tsx';},
   load(id){if(id.startsWith('\0')&&id.endsWith('.tsx'))return modules.get(id.slice(1,-4));},
  }],
  build:{write:false,minify:false,rollupOptions:{input:browserEntry}},
 });
 const chunks=(Array.isArray(bundle)?bundle[0]:bundle).output.filter(chunk=>chunk.type==='chunk');
 const files=new Map(chunks.map(chunk=>['/'+chunk.fileName,chunk.code]));
 const entry=chunks.find(chunk=>chunk.isEntry).fileName;
 const server=createServer((request,response)=>{
  if(request.url==='/'){
   response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
   response.end('<!doctype html><div id="original"></div><div id="candidate"></div><script type="module" src="/'+entry+'"></script>');
  }else if(files.has(request.url)){
   response.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8'}).end(files.get(request.url));
  }else response.writeHead(404).end();
 });
 await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
 t.after(()=>server.close());
 const browser=await playwright.chromium.launch({headless:true});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const pageErrors=[];
 page.on('pageerror',error=>pageErrors.push(error.message));
 const origin='http://127.0.0.1:'+server.address().port;
 await page.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
 await page.goto(origin);
 await page.waitForFunction(()=>window.cardParity!==undefined);
 const [before,after]=await page.evaluate(()=>window.cardParity);
 assert.deepEqual(pageErrors,[]);
 assert.deepEqual(before.errors,[]);
 assert.deepEqual(before.names,expected);
 assert.equal(before.sameAlias,true);
 assert.equal(before.log.filter(([label])=>label==='component click').length,expected.length*3);
 assert.equal(before.log.filter(([label])=>label==='element click').length,expected.length);
 assert.equal(before.log.filter(([label])=>label==='component ref').length,expected.length*3);
 assert.equal(before.log.filter(([label])=>label==='element ref').length,expected.length);
 assert.deepEqual(after,before);
 console.log((expected.length*3)+' exact Chromium cases across all Card exports');
});
