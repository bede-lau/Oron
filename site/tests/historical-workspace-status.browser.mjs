import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright');
} catch {
  const requireAgentRuntime = createRequire(new URL('../../agent-runtime-service/package.json', import.meta.url));
  try {
    playwright = requireAgentRuntime('playwright');
  } catch {
    playwright = require(join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
  }
}

const origin = 'https://workspace-history.example.test';
const scriptPath = '/fixture.js';
const dayPath = '/api/student-workspace/day';

function componentEntry(filename, props = {}) {
  return [
    `import Component from ${JSON.stringify('/app/' + filename)};`,
    `createRoot(document.getElementById('root')).render(React.createElement(Component, ${JSON.stringify(props)}));`,
  ].join('\n');
}

async function mount(t, source, apiPath, respond, timeZone = 'Europe/London') {
  const entry = 'virtual:workspace-history';
  const virtual = '\0' + entry;
  const result = await build({
    root: process.cwd(),
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    resolve: { alias: { '@': process.cwd() } },
    plugins: [react(), {
      name: 'workspace-history-fixture',
      resolveId(id) {
        if (id === entry) return virtual;
      },
      load(id) {
        if (id !== virtual) return;
        return [
          "import React from 'react';",
          "import { createRoot } from 'react-dom/client';",
          source,
        ].join('\n');
      },
    }],
    build: {
      write: false,
      minify: false,
      rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
    },
  });
  const { code } = (Array.isArray(result) ? result[0] : result).output.find(part => part.isEntry);
  const browser = await playwright.chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: timeZone });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === '/') return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><div id="root"></div><script type="module" src="' + scriptPath + '"></script>',
      });
      if (url.pathname === scriptPath) return route.fulfill({ contentType: 'application/javascript', body: code });
      if (url.pathname === apiPath) return respond(route, request, url);
      if (apiPath === dayPath && url.pathname === '/api/student-workspace/daily-agenda') {
        assert.equal(request.method(), 'GET');
        return route.fulfill({ json: {
          enabled: false, version: null, day: null, time: null, timeZone: null,
          chatSuffix: null, nextAt: null, latest: null,
        } });
      }
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 404 });
    }
    unexpected.push(request.method() + ' ' + url.href);
    return route.abort();
  });
  await page.goto(origin);
  return { page, unexpected };
}

function dayBrief(url, reminders = []) {
  return {
    date: '2026-11-27',
    timeZone: url.searchParams.get('zone'),
    message: 'Fixture day brief',
    items: [],
    reminders,
    commitments: [],
  };
}

test('the first private day brief reads exactly once in the browser time zone', async t => {
  const zones = [];
  const browserZone = 'America/Los_Angeles';
  const { page, unexpected } = await mount(t, componentEntry('student-day.tsx', { telegram: false }),
    dayPath, (route, request, url) => {
      assert.equal(request.method(), 'GET');
      zones.push(url.searchParams.get('zone'));
      return route.fulfill({ json: dayBrief(url) });
    }, browserZone);
  await page.getByText('Fixture day brief', { exact: true }).waitFor();
  assert.deepEqual(unexpected, []);
  assert.equal(await page.getByLabel('Brief time zone').inputValue(), browserZone);
  assert.deepEqual(zones, [browserZone]);
});

test('a workspace-only reminder reschedule keeps its delivery choice', async t => {
  const reminder = {
    id: 'synthetic-reminder', version: 'fixture-v1', title: 'Read the library book',
    at: Date.parse('2026-12-01T12:00:00Z'), workspaceOnly: true, telegram: false,
  };
  const posts = [];
  const { page, unexpected } = await mount(t, componentEntry('student-day.tsx', { telegram: true }),
    dayPath, (route, request, url) => {
      if (request.method() === 'GET') return route.fulfill({ json: dayBrief(url, [reminder]) });
      assert.equal(request.method(), 'POST');
      posts.push(request.postDataJSON());
      return route.fulfill({ json: { stage: 'review', version: 'next-review', message: 'Synthetic reschedule prepared' } });
    }, 'America/Los_Angeles');
  await page.getByRole('button', { name: 'Reschedule ' + reminder.title, exact: true }).click();
  const telegramChoice = page.getByRole('checkbox', { name: 'Send this reminder to my linked Telegram chat' });
  const visibleChoices = await telegramChoice.count();
  await page.getByLabel('One-time reminder or commitment').fill('Move reminder to tomorrow at 4pm');
  await page.getByRole('button', { name: 'Review reminder', exact: true }).click();
  await page.getByText('Synthetic reschedule prepared', { exact: true }).waitFor();
  assert.deepEqual(unexpected, []);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].target.id, reminder.id);
  assert.equal(visibleChoices, 0, 'the original workspace-only reminder has no Telegram delivery option');
  assert.equal(posts[0].notifyTelegram, false);
});

test('a revoked venue watch does not display an active baseline claim', async t => {
  const { page, unexpected } = await mount(t, componentEntry('student-public-watches.tsx'), '/api/student-workspace/watches',
    (route, request) => {
      assert.equal(request.method(), 'GET');
      return route.fulfill({ json: { watches: [{
        id: 'fixture-revoked', version: 'fixture-v1', source: 'vortex-concerts', status: 'revoked',
        url: 'https://www.vortexjazz.co.uk/events/', phrase: 'piano', hours: 6, telegram: false,
        verifiedAt: Date.parse('2026-10-15T12:00:00Z'), outcome: 'This watch is no longer active.', news: [],
      }] } });
    });
  const row = page.locator('#student-watch-fixture-revoked');
  await row.waitFor();
  assert.deepEqual(unexpected, []);
  assert.equal(await row.getAttribute('aria-label'), 'Revoked Vortex Jazz Club watch');
  assert.equal(await row.getByText('No new matching listing recorded since the baseline.', { exact: true }).count(), 0);
});

const goalsEntry = `
  import { Goals } from '/app/oron-goals.tsx';
  import { ConfirmProvider } from '/app/oron-ui.tsx';
  function Panel() {
    const [active, setActive] = React.useState(true);
    return React.createElement(ConfirmProvider, null,
      React.createElement('button', { onClick: () => setActive(false) }, 'Open another view'),
      React.createElement('button', { onClick: () => setActive(true) }, 'Return to Goals'),
      React.createElement(Goals, {
        active, timeZone: 'Europe/London', deliveryReady: true, triggerReady: true,
        onError: message => { throw Error(message); },
      }),
    );
  }
  createRoot(document.getElementById('root')).render(React.createElement(Panel));
`;

test('returning to the still-mounted Goals panel displays freshly read state', async t => {
  const requests = [];
  const { page, unexpected } = await mount(t, goalsEntry, '/api/goals', (route, request) => {
    requests.push(request.method());
    const status = requests.length === 1 ? 'active' : 'paused';
    const goal = {
      id: 'fixture-goal', version: status, title: 'Synthetic refresh goal', nextStep: 'Read one page',
      tone: 'gentle', status, timeZone: 'Europe/London', schedule: { type: 'weekly', time: '09:00', weekday: 1 },
      lastResponse: null, nextCheckAt: null, jobStatus: status, lastDelivery: 'sent',
    };
    return route.fulfill({ json: { goals: [goal], schedulerReceipt: null } });
  });
  const row = page.locator('.goal-list li').first();
  await row.getByText(/active · weekly/).waitFor();
  assert.deepEqual(requests, ['GET'], 'initial mount reads exactly once');
  await page.getByRole('button', { name: 'Open another view', exact: true }).click();
  await page.getByRole('button', { name: 'Return to Goals', exact: true }).click();
  const refreshed = await row.getByText(/paused · weekly/).waitFor({ timeout: 2500 }).then(() => true, () => false);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(requests, ['GET', 'GET'], 'returning to the mounted panel performs one fresh read');
  assert.equal(refreshed, true);
});
