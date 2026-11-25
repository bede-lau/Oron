import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {groupPlanFixture} from './group-plan-fixture.ts';

const require = createRequire(import.meta.url);
let browserLibrary;
try { browserLibrary = require('playwright'); }
catch { browserLibrary = require(join(process.env.HOME, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')); }

test('students use independent Chromium sessions to propose, agree, download a personal calendar file and withdraw', {timeout:75_000}, async t => {
  const fixture = groupPlanFixture();
  t.after(fixture.close);
  const initial = await (await fixture.request('sam', '', {title:'Chemistry revision team'})).json();
  const invited = await (await fixture.request('sam', initial.id, {operation:'invite',participant:'mira',revision:initial.revision})).json();
  assert.equal(invited.access, 'owner');
  const entry = '/group-plan-entry.js';
  const bundle = await build({
    root:process.cwd(), configFile:false, appType:'custom', resolve:{alias:{'@':process.cwd()}},
    plugins:[react(), {
      name:'group-plan-board-fixture',
      resolveId(id) { if (id === entry) return '\0group-plan-entry'; },
      load(id) {
        if (id !== '\0group-plan-entry') return;
        return `import React from 'react';
          import {createRoot} from 'react-dom/client';
          import {GroupBoard} from '/app/group-coordination/group-board.tsx';
          const initial = await (await fetch('/api/group-coordination/${initial.id}')).json();
          createRoot(document.getElementById('root')).render(React.createElement(GroupBoard,{initial,actor:document.body.dataset.actor}));`;
      },
    }], build:{write:false, minify:false, rollupOptions:{input:entry}},
  });
  const output = Array.isArray(bundle) ? bundle[0].output : bundle.output;
  const script = output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code;
  const browser = await browserLibrary.chromium.launch({headless:true});
  t.after(() => browser.close());
  const errors = [];
  async function open(actor) {
    const context = await browser.newContext({acceptDownloads:true});
    const page = await context.newPage();
    if(actor==='sam')await page.clock.install();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/group-test', async route => {
      const html = `<!doctype html><html><head></head><body data-actor="${actor}"><div id="root"></div><script type="module" src="${entry}"></script></body></html>`;
      await route.fulfill({contentType:'text/html',body:html});
    });
    await page.route('**'+entry, route => route.fulfill({contentType:'application/javascript',body:script}));
    await page.route('**/api/group-coordination/*', async route => {
      const request = route.request();
      const response = await fixture.request(actor, initial.id, request.method() === 'POST' ? request.postDataJSON() : undefined);
      await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    await page.goto('http://group.example.test/group-test');
    await page.getByRole('heading', {name:'Chemistry revision team'}).waitFor();
    return page;
  }
  const sam = await open('sam');
  const mira = await open('mira');
  const click = (page, name) => page.getByRole('button', {name,exact:true}).click();
  const refresh = page => click(page, 'Refresh group');
  await click(mira, 'Join group');
  await mira.getByText('Group availability', {exact:true}).waitFor();
  const notices=page=>page.getByRole('region',{name:'My plan notices'});
  await mira.getByLabel('Show plan updates on this board').click();
  await notices(mira).getByText('No new plan notices.').waitFor();
  await refresh(sam);
  await sam.getByLabel('Show plan updates on this board').click();
  await notices(sam).getByText('No new plan notices.').waitFor();
  const day = new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
  const share = async page => {
    await page.getByLabel('Start (UTC)', {exact:true}).fill(day+'T16:00');
    await page.getByLabel('End (UTC)', {exact:true}).fill(day+'T18:00');
    await click(page, 'Share my availability');
    await page.getByRole('button',{name:'Withdraw my availability'}).waitFor();
  };
  await share(sam);
  await refresh(mira);
  await share(mira);
  await mira.getByLabel('Plan title').fill('Library redox practice');
  await mira.getByLabel('Plan start (UTC)').fill(day+'T16:30');
  await mira.getByLabel('Plan end (UTC)').fill(day+'T17:15');
  await click(mira, 'Propose a plan');
  await mira.getByText('0 of 2 members accepted.').waitFor();
  await refresh(sam);
  await notices(sam).getByText(/A member proposed a plan/).waitFor();
  assert.match(await notices(sam).innerText(),/16:30/);
  await mira.getByText('Change proposed time',{exact:true}).click();
  await mira.getByLabel('New start (UTC)').fill(day+'T16:40');
  await click(mira,'Propose changed time');
  await mira.getByText(new RegExp('16:40 to .+17:15 UTC')).first().waitFor();
  await sam.clock.fastForward(31000);
  await notices(sam).getByText(/The proposer changed the time/).waitFor({timeout:5000});
  assert.match(await notices(sam).innerText(),/16:40/);
  assert.doesNotMatch(await notices(sam).innerText(),/16:30/);
  await click(mira, 'Accept this plan');
  await mira.getByText('1 of 2 members accepted.').waitFor();
  await refresh(sam);
  await click(sam, 'Accept this plan');
  await sam.getByText('Everyone accepted.').waitFor();
  const download = sam.waitForEvent('download');
  await click(sam, 'Download for my calendar');
  const file = await download;
  assert.equal(file.suggestedFilename(), 'oron-group-plan.ics');
  assert.match(await readFile(await file.path(), 'utf8'), /SUMMARY:Library redox practice/);
  await refresh(mira);
  await notices(mira).getByText(/Everyone agreed to the plan/).waitFor();
  await click(mira, 'Withdraw my acceptance');
  await mira.getByText('1 of 2 members accepted.').waitFor();
  await click(sam, 'Download for my calendar');
  await sam.getByRole('alert').filter({hasText:'Refresh'}).waitFor();
  await refresh(sam);
  await sam.getByText('1 of 2 members accepted.').waitFor();
  await notices(sam).getByText(/A member withdrew their acceptance/).waitFor();
  await sam.getByRole('button',{name:'Download for my calendar'}).waitFor({state:'detached'});
  await click(sam, 'Withdraw my availability');
  await sam.getByText('Share an overlapping time to propose a plan.').waitFor();
  await refresh(mira);
  await mira.getByText('Share an overlapping time to propose a plan.').waitFor();
  await notices(mira).getByText('The proposed plan was withdrawn.').waitFor();
  await click(mira,'Clear my notices');
  await notices(mira).getByText('No new plan notices.').waitFor();
  await refresh(sam);
  await click(sam,'Revoke access for mira');
  await mira.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await mira.getByRole('alert').filter({hasText:'no longer available'}).waitFor();
  await notices(mira).waitFor({state:'detached'});
  assert.deepEqual(errors, []);
});
