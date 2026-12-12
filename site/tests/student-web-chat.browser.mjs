import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { studentFixture } from './student-workspace-fixture.ts';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require(join(process.env.HOME, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
}

test('students can clarify and approve a private task in Chromium and recover a lost response', async t => {
  const f = studentFixture();
  t.after(f.close);
  f.allowGoals(['student-a', 'student-b']);
  const external = [];
  t.mock.method(globalThis, 'fetch', async target => {
    external.push(String(target));
    throw new Error('This deterministic reminder should not contact a provider');
  });

  const entry = '/private-chat.js';
  const bundle = await build({
    configFile: false, appType: 'custom', resolve: { alias: { '@': process.cwd() } },
    plugins: [react(), {
      name: 'student-web-chat-fixture',
      resolveId(id) { if (id === entry) return '\0student-web-chat'; },
      load(id) {
        if (id === '\0student-web-chat') {
          return "import React from 'react'; import {createRoot} from 'react-dom/client'; import Chat from '/app/student-web-chat.tsx'; createRoot(document.querySelector('main')).render(React.createElement(Chat));";
        }
      },
    }],
    build: { write: false, minify: false, rollupOptions: { input: entry } },
  });
  const script = (Array.isArray(bundle) ? bundle[0] : bundle).output.find(chunk => chunk.isEntry).code;
  const browser = await playwright.chromium.launch({ headless: true });
  t.after(() => browser.close());

  let dropApprovalResponse = true;
  async function open(actor) {
    const context = await browser.newContext({ timezoneId: 'Europe/London' });
    const page = await context.newPage();
    await page.route('https://fixture.example/', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><main></main><script type="module" src="' + entry + '"></script>',
    }));
    await page.route('**' + entry, route => route.fulfill({ contentType: 'application/javascript', body: script }));
    await page.route('**/api/student-workspace/chat', async route => {
      const request = route.request();
      const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
      const response = await f.request(actor, new URL(request.url()).pathname, request.method(), body);
      if (actor === 'student-a' && dropApprovalResponse && body?.operation === 'confirm') {
        assert.equal(response.status, 200);
        dropApprovalResponse = false;
        await route.abort('failed');
        return;
      }
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    });
    await page.goto('https://fixture.example/');
    return page;
  }

  const [a, b] = await Promise.all([open('student-a'), open('student-b')]);
  const composer = a.getByLabel('Message', { exact: true });
  const send = a.getByRole('button', { name: 'Send message' });
  const savedCount = () => f.sqlite.prepare("SELECT count(*) AS n FROM records WHERE kind='student-study-goal'").get().n;
  await composer.fill('I promised them I would bring the KOALA slides by Friday afternoon');
  await send.click();
  await a.getByRole('heading', { name: 'Review a task' }).waitFor();
  assert.equal(await a.getByLabel('Task', { exact: true }).inputValue(), 'bring the KOALA slides');
  assert.equal(await a.getByLabel('Time', { exact: true }).inputValue(), '');
  assert.equal(savedCount(), 0);
  assert.equal(await b.getByText(/KOALA/).count(), 0);

  await composer.fill('tomorrow at 16:00');
  await send.click();
  await a.getByText(/updated the draft deadline/i).waitFor();
  assert.equal(await a.getByLabel('Time', { exact: true }).inputValue(), '16:00');
  const reviewTask = a.getByRole('button', { name: 'Review exact task' });
  assert.equal(await reviewTask.isEnabled(), false, 'an unresolved person cannot be silently dropped');
  await a.getByLabel('Person', { exact: true }).fill('Maya Example');
  await reviewTask.click();
  const save = a.getByRole('button', { name: 'Save task', exact: true });
  await save.waitFor();
  assert.equal(savedCount(), 0);
  await save.click();
  await a.getByRole('alert').waitFor();
  assert.equal(savedCount(), 1, 'approval reached the signed endpoint before its response was lost');
  await save.click();
  await a.getByText(/Saved “bring the KOALA slides”/).waitFor();
  assert.equal(savedCount(), 1, 'retry uses the original receipt');

  await Promise.all([a.reload(), b.reload()]);
  await a.getByText(/Saved “bring the KOALA slides”/).waitFor();
  await b.getByLabel('Message', { exact: true }).waitFor();
  assert.equal(await b.getByText(/KOALA/).count(), 0);
  assert.deepEqual(external, []);
});
