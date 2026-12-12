import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }
const entry = '/source-browser-parity.js', address = 'https://source-browser.fixture.test';
const bundle = build({
  root: process.cwd(), configFile: false, appType: 'custom',
  resolve: { alias: { '@': process.cwd() } },
  plugins: [react(), {
    name: 'source-browser-parity',
    resolveId(id) { if (id === entry) return '\0source-browser-parity'; },
    load(id) {
      if (id !== '\0source-browser-parity') return;
      return `
        import React from 'react'; import {createRoot} from 'react-dom/client';
        import SourceBrowser from '/app/oron-source-browser.tsx'; import '/app/globals.css';
        const h = React.createElement, rows = JSON.parse(document.getElementById('fixture-sources').textContent);
        createRoot(document.getElementById('root')).render(h(React.Fragment, null,
          h('button', {id:'before'}, 'Before picker'),
          h('section', {className:'source-browser'}, h('h2', null, 'Browse your library'), h(SourceBrowser, {sources:rows})),
          h('button', {id:'after'}, 'After picker'),
          h('div', {style:{height:500}}),
          ...rows.map(row => h('article', {key:row.id,id:'source-'+row.id,tabIndex:-1,style:{height:40}}, 'Article '+row.title)),
          h('div', {style:{height:450}})));
      `;
    },
  }],
  build: { write: false, rollupOptions: { input: entry } },
});
const many = Array.from({ length: 132 }, (_, i) => ({
  id:'many-'+i, provider:'drive', title:'Reference '+String(i+1).padStart(3,'0'), status:'ready',
}));
const short = [
  {id:'note-1',provider:'note',title:'Weather Notes',status:'not_synced'},
  {id:'github-1',provider:'github',title:'Issue tracker',status:'ready'},
  {id:'note-2',provider:'note',title:'Hiking Notes',status:'ready'},
  {id:'notion-1',provider:'notion',title:'Work notes',status:'connected'},
  {id:'gmail-1',provider:'gmail',title:'Inbox',status:'ready'},
  {id:'unknown-1',provider:'custom-provider',title:'Mystery feed',status:'ready'},
];
async function open(t, { direction='ltr', mobile=false, sources=short }={}) {
  const {output} = Array.isArray(await bundle) ? (await bundle)[0] : await bundle;
  const script = output.find(item => item.type==='chunk' && item.isEntry);
  const styles = output.find(item => item.type==='asset' && item.fileName.endsWith('.css'));
  assert.ok(script && styles, 'build the real component together with global CSS');
  const browser = await playwright.chromium.launch({headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1120,height:800},isMobile:mobile,hasTouch:mobile});
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, address);
    if (url.pathname===entry) return route.fulfill({contentType:'application/javascript',body:script.code});
    if (url.pathname==='/style.css') return route.fulfill({contentType:'text/css',body:styles.source});
    if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html dir="'+direction+'" data-theme="light" data-accent="aurora"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root" style="width:min(560px,calc(100% - 32px));margin:auto"></div><script id="fixture-sources" type="application/json">'+JSON.stringify(sources)+'</script><script type="module" src="'+entry+'"></script></html>',
    });
    return route.fulfill({status:404,body:''});
  });
  await page.goto(address+'/');
  const input = page.getByRole('combobox',{name:'Find a connected source'});
  await input.waitFor();
  assert.equal(await input.getAttribute('aria-expanded'),'true');
  assert.equal(await input.getAttribute('aria-controls'),await page.getByRole('listbox').getAttribute('id'));
  assert.equal(await input.getAttribute('placeholder'),'Find a source…');
  assert.equal(await page.getByRole('status').count(),1);
  return {page,input,errors};
}
async function status(page,text) {
  await page.getByRole('status').filter({hasText:text}).waitFor();
}
async function focused(page,id) {
  await page.waitForFunction(wanted=>document.activeElement?.id===wanted,id);
}
async function measures(locator) {
  return locator.evaluate(node=>{
    const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
    return {width:rect.width,height:rect.height,display:style.display,border:style.borderTopWidth,padding:style.padding,lineHeight:style.lineHeight};
  });
}
test('Sources browse by level, announce results and select the corresponding article', {timeout:60_000}, async t=>{
  const {page,input,errors}=await open(t);
  await status(page,'Top level, 5 items');
  const root=page.getByRole('listbox',{name:'Top level'});
  const rootOption=label=>root.getByRole('option',{name:new RegExp('^'+label+'\\s*,')});
  for(const label of ['Notebook','GitHub','Notion','Gmail','custom-provider'])await rootOption(label).waitFor();
  assert.match(await root.ariaSnapshot(),/Notebook\s*, 2 items, submenu/);
  assert.match(await page.locator('#'+await input.getAttribute('aria-describedby')).innerText(),/Right Arrow key to open.*Left Arrow key to go back/);
  console.log(JSON.stringify({surface:'desktop root',input:await measures(input),list:await measures(root),first:await measures(rootOption('Notebook'))}));
  await input.click();
  await input.fill('Weather');
  await status(page,'No results found.');
  assert.equal(await page.getByRole('option').count(),0);
  await input.fill('  NOTE  ');
  await rootOption('Notebook').waitFor();
  await status(page,'1 result');
  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'),await rootOption('Notebook').getAttribute('id'));
  await input.press('ArrowRight');
  const list=page.getByRole('listbox',{name:'Notebook'});
  await list.waitFor();
  await status(page,'Notebook, level 2, 2 items');
  assert.equal(await input.inputValue(),'');
  assert.equal(await page.getByRole('navigation',{name:'Breadcrumb'}).locator('[aria-current="page"]').innerText(),'Notebook');
  assert.equal(await list.getByRole('option').count(),2);
  console.log(JSON.stringify({surface:'desktop list',input:await measures(input),list:await measures(list),first:await measures(list.getByRole('option').first())}));
  await input.fill('not synced');
  await status(page,'No results found.');
  await input.fill('  WEATHER  ');
  const weather=list.getByRole('option',{name:/Weather Notes.*not synced/});
  await weather.waitFor();
  await status(page,'1 result');
  await weather.click();
  await focused(page,'source-note-1');
  assert.equal(await weather.getAttribute('aria-selected'),'true');
  assert.equal(await input.inputValue(),'');
  await input.focus();
  await input.press('Backspace');
  await root.waitFor();
  await status(page,'Top level, 5 items');
  await input.click();
  await list.waitFor();
  await input.press('Backspace');
  await root.waitFor();
  await input.fill('GITHUB');
  await rootOption('GitHub').waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  const github=page.getByRole('listbox',{name:'GitHub'});
  await github.waitFor();
  const githubLeafId=await github.getByRole('option',{name:/Issue tracker/}).getAttribute('id');
  for(let i=0;i<2&&await input.getAttribute('aria-activedescendant')!==githubLeafId;i++)await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'),githubLeafId);
  await github.getByRole('option',{name:/Issue tracker/}).click();
  await focused(page,'source-github-1');
  await page.getByRole('button',{name:'Back'}).click();
  await root.waitFor();
  await rootOption('custom-provider').click();
  await page.getByRole('listbox',{name:'custom-provider'}).waitFor();
  await page.getByRole('option',{name:/Mystery feed/}).click();
  await focused(page,'source-unknown-1');
  assert.deepEqual(errors,[]);
});
test('Sources preserve RTL keys, touch layout and the bounded large list', {timeout:60_000}, async t=>{
  const {page,input,errors}=await open(t,{direction:'rtl',mobile:true,sources:many});
  const root=page.getByRole('listbox',{name:'Top level'});
  assert.match(await page.locator('#'+await input.getAttribute('aria-describedby')).innerText(),/Left Arrow key to open.*Right Arrow key to go back/);
  await input.focus();
  await input.press('ArrowDown');
  await input.press('ArrowLeft');
  const drive=page.getByRole('listbox',{name:'Google Docs'});
  await drive.waitFor();
  await status(page,'Google Docs, level 2, 132 items');
  assert.equal(await drive.getByRole('option').count(),132);
  assert.equal(await drive.getAttribute('data-virtualized'),null);
  assert.equal(await drive.getByRole('option').last().getAttribute('aria-posinset'),'132');
  assert.equal(await drive.getByRole('option').last().getAttribute('aria-setsize'),'132');
  const viewport=page.locator('[data-slot="scroll-area-viewport"]');
  const bounded=await viewport.evaluate(node=>({height:node.clientHeight,extent:node.scrollHeight}));
  assert.equal(bounded.height,220);
  assert.ok(bounded.extent>4*bounded.height);
  console.log(JSON.stringify({surface:'RTL phone list',input:await measures(input),list:await measures(drive),first:await measures(drive.getByRole('option').first()),height:bounded.height,domOptions:132}));
  await input.press('ArrowRight');
  await root.waitFor();
  await root.getByRole('option',{name:/^Google Docs\s*, 132 items, submenu/}).tap();
  await drive.waitFor();
  await drive.getByRole('option',{name:/Reference 120/}).tap();
  await focused(page,'source-many-119');
  const target=await page.locator('#source-many-119').evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return {midpoint:rect.top+rect.height/2,viewport:window.innerHeight};
  });
  assert.ok(Math.abs(target.midpoint-target.viewport/2)<2,'selected source scrolls to the viewport center');
  assert.deepEqual(errors,[]);
});

test('Enter selects the exact highlighted source and preserves composition and reopening', {timeout:60_000}, async t=>{
  const {page,input,errors}=await open(t);
  const root=page.getByRole('listbox',{name:'Top level'});
  const notebook=page.getByRole('listbox',{name:'Notebook'});
  const github=page.getByRole('listbox',{name:'GitHub'});
  await page.evaluate(()=>{
    window.pickerFocusedArticles=[];
    document.addEventListener('focusin',event=>{
      if(event.target instanceof HTMLElement&&event.target.matches('article[id^="source-"]')){
        window.pickerFocusedArticles.push(event.target.id);
      }
    });
  });

  await root.getByRole('option',{name:/^Notebook\s*,/}).click();
  await notebook.getByRole('option',{name:/Weather Notes/}).click();
  await focused(page,'source-note-1');
  await input.focus();
  await input.press('Backspace');
  await root.waitFor();
  await input.click();
  await notebook.waitFor();
  await input.press('Backspace');
  await root.waitFor();
  await input.fill('GITHUB');
  await root.getByRole('option',{name:/^GitHub\s*,/}).waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  await github.waitFor();

  const issue=github.getByRole('option',{name:/Issue tracker/});
  const highlight=async option=>{
    const id=await option.getAttribute('id');
    for(let i=0;i<3&&await input.getAttribute('aria-activedescendant')!==id;i++)await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'),id);
  };
  await highlight(issue);
  await input.press('Enter');
  console.log(JSON.stringify({case:'leaf Enter',selected:await issue.getAttribute('aria-selected'),active:await page.evaluate(()=>document.activeElement?.id)}));
  await focused(page,'source-github-1');
  assert.equal(await issue.getAttribute('aria-selected'),'true');
  assert.deepEqual(await page.evaluate(()=>window.pickerFocusedArticles),['source-note-1','source-github-1']);

  await input.click();
  await github.waitFor();
  await highlight(issue);
  const compositionEvents=await input.evaluate(node=>{
    return [{isComposing:true},{keyCode:229}].map(hint=>{
      const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...hint});
      return {composing:event.isComposing,keyCode:event.keyCode,nativeDefault:node.dispatchEvent(event)};
    });
  });
  assert.deepEqual(compositionEvents,[
    {composing:true,keyCode:0,nativeDefault:true},
    {composing:false,keyCode:229,nativeDefault:true},
  ]);
  await input.press('Shift+Enter');
  assert.equal(await issue.getAttribute('aria-selected'),'true');
  assert.deepEqual(await page.evaluate(()=>window.pickerFocusedArticles),['source-note-1','source-github-1']);

  await input.press('Enter');
  assert.equal(await issue.getAttribute('aria-selected'),'true');
  await focused(page,await input.getAttribute('id'));
  assert.deepEqual(await page.evaluate(()=>window.pickerFocusedArticles),['source-note-1','source-github-1']);
  assert.deepEqual(errors,[]);
});

test('first ordinary search keystrokes survive opening the picker from a closed input', {timeout:60_000}, async t=>{
  const {page,input,errors}=await open(t);
  const root=page.getByRole('listbox',{name:'Top level'});
  await input.focus();
  assert.equal(await input.getAttribute('data-popup-open'),null);
  await input.press('G');
  console.log(JSON.stringify({case:'first key from closed picker',value:await input.inputValue()}));
  assert.equal(await input.inputValue(),'G');
  await input.pressSequentially('itHub');
  assert.equal(await input.inputValue(),'GitHub');
  await root.getByRole('option',{name:/^GitHub\s*,/}).waitFor();
  await status(page,'1 result');
  assert.equal(await root.getByRole('option').count(),1);

  await input.fill('');
  assert.equal(await input.inputValue(),'');
  await status(page,'Top level, 5 items');
  assert.equal(await root.getByRole('option').count(),5);
  assert.deepEqual(errors,[]);
});

test('a first fill searches the visible provider list after returning from a selected source', {timeout:60_000}, async t=>{
  const {page,input,errors}=await open(t);
  const root=page.getByRole('listbox',{name:'Top level'});
  const notebook=page.getByRole('listbox',{name:'Notebook'});
  await root.getByRole('option',{name:/^Notebook\s*,/}).click();
  await notebook.getByRole('option',{name:/Weather Notes/}).click();
  await focused(page,'source-note-1');

  await input.focus();
  await input.press('Backspace');
  await root.waitFor();
  assert.equal(await input.getAttribute('data-popup-open'),null);
  const query='  Notion  ';
  await input.fill(query);
  console.log(JSON.stringify({case:'first fill from closed picker',value:await input.inputValue(),level:await page.getByRole('listbox').getAttribute('aria-label')}));
  assert.equal(await input.inputValue(),query);
  await root.getByRole('option',{name:/^Notion\s*,/}).waitFor();
  await status(page,'1 result');
  assert.equal(await root.getByRole('option').count(),1);

  await input.fill('');
  await root.getByRole('option',{name:/^GitHub\s*,/}).waitFor();
  await status(page,'Top level, 5 items');
  assert.equal(await root.getByRole('option').count(),5);
  assert.deepEqual(errors,[]);
});
