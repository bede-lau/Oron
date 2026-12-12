import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'vite';
import { playwright } from './historical-ui-browser-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = '207ab0db74280fa97d62db186243e2be1005f0bf';
const files = ['attachment', 'message', 'avatar', 'field', 'radio-group', 'collapsible', 'alert-dialog'];
const fixture = `
import React, {useEffect} from 'react';
import {renderToString} from 'react-dom/server.browser';
import {hydrateRoot} from 'react-dom/client';
${files.map((name, i) => "import * as ui" + i + " from '/components/ui/" + name + ".tsx';").join('\n')}
const {
  MessageAvatar, MessageContent, MessageHeader, MessageFooter,
  AttachmentContent, AttachmentTitle, AttachmentDescription,
  Avatar, AvatarImage, AvatarFallback, Field, FieldLabel, RadioGroup, Radio,
  Collapsible, CollapsibleTrigger, CollapsiblePanel, CollapsibleContent,
  AlertDialog, AlertDialogPopup, AlertDialogTitle, AlertDialogDescription,
} = Object.assign({}, ${files.map((_, i) => 'ui'+i).join(', ')});

window.probe = async override => {
  const log = [], errors = [], target = document.querySelector('main');
  const props = name => ({
    'data-case': name, 'aria-label': name, style: {color: 'rgb(1, 2, 3)'},
    ...(override ? {className:'rounded-none text-lg px-3', 'data-slot':'custom-'+name} : {}),
    ref: node => { if(node)log.push(['ref',name,node.localName]); },
    onClick: () => log.push(['click',name]),
  });
  let ready;
  const mounted = new Promise(resolve => { ready = resolve; });
  function Fixture(){
    useEffect(ready, []);
    return <>
      <MessageAvatar {...props('message-avatar')}>A</MessageAvatar>
      <MessageContent {...props('message-content')}>Body</MessageContent>
      <MessageHeader {...props('message-header')}>From</MessageHeader>
      <MessageFooter {...props('message-footer')}>Details</MessageFooter>
      <AttachmentContent {...props('attachment-content')}>Document</AttachmentContent>
      <AttachmentTitle {...props('attachment-title')}>Title</AttachmentTitle>
      <AttachmentDescription {...props('attachment-description')}>Description</AttachmentDescription>
      <Avatar {...props('avatar')}>
        <AvatarImage {...props('avatar-image')} keepMounted alt="Image"/>
        <AvatarFallback {...props('avatar-fallback')}>AB</AvatarFallback>
      </Avatar>
      <Field {...props('field')}><FieldLabel {...props('field-label')}>Name</FieldLabel></Field>
      <RadioGroup {...props('radio-group')} defaultValue="first" onValueChange={value=>log.push(['change',value])}>
        <Radio value="first"/><Radio value="second" id="second"/>
      </RadioGroup>
      <Collapsible defaultOpen>
        <CollapsibleTrigger>Options</CollapsibleTrigger>
        <CollapsiblePanel {...props('collapsible-panel')} keepMounted>Options panel</CollapsiblePanel>
      </Collapsible>
      <AlertDialog defaultOpen><AlertDialogPopup bottomStickOnMobile={override}>
        <AlertDialogTitle {...props('alert-dialog-title')}>Confirm</AlertDialogTitle>
        <AlertDialogDescription {...props('alert-dialog-description')}>Test</AlertDialogDescription>
      </AlertDialogPopup></AlertDialog>
    </>;
  }
  const view = <Fixture/>, html = renderToString(view);
  target.innerHTML = html;
  hydrateRoot(target,view,{onRecoverableError:error=>errors.push(error.message)});
  await mounted;
  const settle = () => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  await settle();
  const elements = [...document.querySelectorAll('[data-case]')];
  const slots = [...document.querySelectorAll('[data-slot]')].map(el => [el.localName,el.dataset.slot,el.className]);
  const hydrated = elements.map(el=>el.outerHTML);
  for(const el of elements) el.click();
  document.getElementById('second').click();
  document.querySelector('[data-slot="collapsible-trigger"]').click();
  await settle();
  return {html,hydrated,slots,errors,log,alias:CollapsibleContent===CollapsiblePanel,
    expanded:document.querySelector('[data-slot="collapsible-trigger"]').getAttribute('aria-expanded')};
};
`;

async function compareTree(t, browser, original) {
  const replaced = new Set();
  const bundle = await build({
    root,configFile:false,logLevel:'error',resolve:{alias:{'@':root}},
    plugins:[{
      name:'slot-contract',
      resolveId(id){if(id==='fixture')return '\0fixture.tsx';},
      load(id){
        if(id==='\0fixture.tsx')return fixture;
        if(!original || !id.startsWith(root+'components/ui/'))return;
        const path=id.slice(root.length);
        if(![...files.map(name=>name+'.tsx'),'render-slot.ts'].includes(path.split('/').at(-1)))return;
        replaced.add(path.split('/').at(-1));
        return execFileSync('git',['show',baseline+':site/'+path],{cwd:root,encoding:'utf8'});
      },
    }],
    build:{write:false,minify:false,rollupOptions:{input:'fixture'}},
  });
  if(original)assert.deepEqual(replaced,new Set([...files.map(name=>name+'.tsx'),'render-slot.ts']));
  const chunks=(Array.isArray(bundle)?bundle[0]:bundle).output.filter(c=>c.type==='chunk');
  const assets=new Map(chunks.map(chunk=>['/'+chunk.fileName,chunk.code]));
  const server=createServer((req,res)=>{
    if(req.url==='/')res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><main></main><script type="module" src="/'+chunks.find(c=>c.isEntry).fileName+'"></script>');
    else if(assets.has(req.url))res.writeHead(200,{'Content-Type':'application/javascript'}).end(assets.get(req.url));
    else res.writeHead(404).end();
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const cases=[];
  for(const override of [false,true]){
    const page=await browser.newPage(), errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    await page.goto(origin);
    assert.deepEqual(errors,[]);
    const current=await page.evaluate(value=>window.probe(value),override);
    assert.deepEqual(errors,[]);
    assert.deepEqual(current.errors,[]);
    assert.equal(current.alias,true);
    assert.equal(current.expanded,'false');
    assert.ok(current.log.some(([kind,value])=>kind==='change'&&value==='second'));
    assert.ok(current.slots.some(([,slot])=>slot==='alert-dialog-backdrop'));
    assert.ok(current.slots.some(([,slot])=>slot==='alert-dialog-viewport'));
    const expected = new Set([
      'message-avatar','message-content','message-header','message-footer',
      'attachment-content','attachment-title','attachment-description',
      'avatar','avatar-image','avatar-fallback','field','field-label','radio-group',
      'collapsible-panel','alert-dialog-title','alert-dialog-description',
    ]);
    for(const kind of ['click','ref']){
      assert.deepEqual(new Set(current.log.filter(([action])=>action===kind).map(([,name])=>name)),expected);
    }
    await page.close();
    cases.push(current);
  }
  return cases;
}

test('WebKit preserves v401 primitive and native slots through hydration and interaction',{timeout:60000},async t=>{
  const browser=await playwright.webkit.launch({headless:true});
  t.after(()=>browser.close());
  const before=await compareTree(t,browser,true);
  const after=await compareTree(t,browser,false);
  assert.deepEqual(after,before);
});
