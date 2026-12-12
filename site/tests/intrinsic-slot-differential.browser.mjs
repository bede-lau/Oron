import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

const root=fileURLToPath(new URL('../',import.meta.url));
const original='1eb09e7b82331b08319d2fbc787e7e03089243b3';
const families={
  'alert-dialog':['AlertDialogHeader'],
  alert:['AlertTitle','AlertDescription','AlertAction'],
  command:['CommandShortcut','CommandFooter'],
  empty:['Empty','EmptyHeader','EmptyTitle','EmptyDescription','EmptyContent'],
  'input-group':['InputGroup'],
};
const entry='virtual:intrinsic-slot-fixture';
const baselineAutocomplete='virtual:baseline-autocomplete';
const require=createRequire(import.meta.url);
const imports=Object.entries(families).flatMap(([file,names],index)=>[
  `import { ${names.map(name=>name+' as before'+name).join(', ')} } from 'virtual:baseline-${index}';`,
  `import { ${names.map(name=>name+' as after'+name).join(', ')} } from '/components/ui/${file}.tsx';`,
]);
const names=Object.values(families).flat();
const fixture=`
import React, {useEffect} from 'react';
import {renderToString} from 'react-dom/server.browser';
import {hydrateRoot} from 'react-dom/client';
${imports.join('\n')}

async function probe(components,id){
 const target=document.getElementById(id), names=Object.keys(components), observed=[], errors=[];
 let html;
 const hydrated=new Promise(resolve=>{
  function Fixture(){
   useEffect(resolve,[]);
   return names.map(name=>React.createElement('section',{key:name},['default','overrides'].map(mode=>{
    const key=name+' '+mode;
    const props={key,'data-case':key,'aria-label':key,style:{color:'rgb(32, 16, 8)'},
     onClick:()=>observed.push(['click',key]),ref:node=>{if(node)observed.push(['ref',key,node.localName]);}};
    if(mode==='overrides'){
     props.className='px-1 rounded-none text-sm';
     props['data-slot']='custom-slot';
     props.role='region';
    }
    return React.createElement(components[name],props,React.createElement('span',null,key));
   })));
  }
  const view=React.createElement(Fixture);
  html=renderToString(view);
  target.innerHTML=html;
  hydrateRoot(target,view,{onRecoverableError:error=>errors.push(error.message)});
 });
 await hydrated;
 for(const element of target.querySelectorAll('[data-case]'))element.click();
 // Both source versions are in one test bundle. Rollup disambiguates duplicate local names.
 const componentNames=names.map(name=>components[name].name.replace(/\\$\\d+$/,''));
 return {html,hydrated:target.innerHTML,observed,errors,componentNames};
}
window.intrinsicSlotParity=Promise.all([
 probe({${names.map(name=>name+':before'+name).join(', ')}},'original'),
 probe({${names.map(name=>name+':after'+name).join(', ')}},'candidate'),
]);
`;

test('native slots preserve SSR, Chromium hydration, element names, refs and events',{timeout:30_000},async t=>{
  let playwright;
  try{playwright=require('playwright');}
  catch{playwright=require(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));}
  const modules=new Map([[entry,fixture]]);
  for(const [index,name] of Object.keys(families).entries()){
    const source=execFileSync('git',['show',original+':site/components/ui/'+name+'.tsx'],{cwd:root,encoding:'utf8'});
    modules.set('virtual:baseline-'+index,name==='command'?source.replace('"@/components/ui/autocomplete"',JSON.stringify(baselineAutocomplete)):source);
  }
  modules.set(baselineAutocomplete,execFileSync('git',['show',original+':site/components/ui/autocomplete.tsx'],{cwd:root,encoding:'utf8'}));
  const buildResult=await build({
    root,configFile:false,logLevel:'error',base:'./',resolve:{alias:{'@':root}},
    plugins:[{name:'intrinsic-slot-parity',
      resolveId(id){if(modules.has(id))return '\0'+id+'.tsx';},
      load(id){if(id.startsWith('\0')&&id.endsWith('.tsx'))return modules.get(id.slice(1,-4));},
    }],
    build:{write:false,minify:false,rollupOptions:{input:entry}},
  });
  const chunks=(Array.isArray(buildResult)?buildResult[0]:buildResult).output.filter(chunk=>chunk.type==='chunk');
  const files=new Map(chunks.map(chunk=>['/'+chunk.fileName,chunk.code]));
  const url='/'+chunks.find(chunk=>chunk.isEntry).fileName;
  const server=createServer((request,response)=>{
    if(request.url==='/'){
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      response.end('<!doctype html><div id="original"></div><div id="candidate"></div><script type="module" src="'+url+'"></script>');
    }else if(files.has(request.url)){
      response.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8'}).end(files.get(request.url));
    }else response.writeHead(404).end();
  });
  await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
  t.after(()=>server.close());
  const browser=await playwright.chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage(), pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  await page.goto(origin);
  await page.waitForFunction(()=>window.intrinsicSlotParity!==undefined);
  const [before,after]=await page.evaluate(()=>window.intrinsicSlotParity);
  assert.deepEqual(pageErrors,[]);
  assert.deepEqual(before.errors,[]);
  assert.deepEqual(before.componentNames,names);
  assert.equal(before.observed.filter(([label])=>label==='ref').length,names.length*2);
  assert.equal(before.observed.filter(([label])=>label==='click').length,names.length*2);
  assert.deepEqual(after,before);
  console.log(names.length*2+' exact Chromium cases for the selected native slot exports');
});
