import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { playwright } from './historical-ui-browser-fixture.mjs';

const scriptPath = '/student-history-fixture.js';

async function mount(t, component, props, routeApi, namedExport) {
  const entry = 'virtual:student-historical-fixture';
  const virtual = '\0' + entry;
  const bundle = await build({
    root: process.cwd(), configFile: false, appType: 'custom',
    resolve: { alias: { '@': process.cwd() } },
    plugins: [react(), {
      name: 'student-historical-fixture',
      resolveId(id) { if (id === entry) return virtual; },
      load(id) {
        if (id === virtual) return [
          "import React from 'react';",
          "import { createRoot } from 'react-dom/client';",
          (namedExport ? 'import { ' + namedExport + ' as Component } from ' : 'import Component from ') + JSON.stringify(component) + ';',
          'createRoot(document.querySelector("main")).render(React.createElement(Component,' + props + '));',
        ].join('\n');
      },
    }],
    build: { write: false, minify: false, rollupOptions: { input: entry } },
  });
  const script = (Array.isArray(bundle) ? bundle[0] : bundle).output.find(item => item.isEntry).code;
  const browser = await playwright.webkit.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ timezoneId: 'Europe/London', locale: 'en-GB' });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  // WebKit's intercepted requests omit multipart file bytes. Receive the
  // actual body on loopback and block all requests outside this fixture.
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, origin);
      assert.equal(url.origin, origin);
      if (url.pathname === '/') {
        response.setHeader('Content-Type', 'text/html');
        return response.end('<main></main><script type="module" src="' + scriptPath + '"></script>');
      }
      if (url.pathname === scriptPath) {
        response.setHeader('Content-Type', 'application/javascript');
        return response.end(script);
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const result = await routeApi(url.pathname, {
        method: () => request.method, headers: () => request.headers,
        postDataBuffer: () => body, postDataJSON: () => JSON.parse(body), url: () => url.href,
      });
      assert.notEqual(result, undefined, request.method + ' ' + url.href);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(result));
    } catch (error) {
      unexpected.push(error.message);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(() => { server.close(); server.closeAllConnections(); });
  await page.route(url => url.origin !== origin, route => {
    unexpected.push(route.request().url());
    return route.abort();
  });
  return { page, unexpected, origin };
}

test('Assessment deadline review requires one nonempty string ID per confirmed row', { timeout: 60000 }, async t => {
  const deadlinePath = '/api/student-workspace/calendar-capture';
  const approveToken = 'fixture-review-token';
  const validIds = ['first-reminder', 'second-reminder'];
  const malformed = [
    { status: 'saved', ids: ['first-reminder', ''] },
    { status: 'saved', ids: ['first-reminder', 1] },
    { status: 'saved', ids: ['first-reminder', null] },
    { status: 'saved', ids: ['first-reminder', { id: 'second-reminder' }] },
    { status: 'saved', ids: ['first-reminder'] },
    { status: 'pending', ids: validIds },
  ];
  const rows = [
    { sheet: 'Fixture', row: 2, title: 'First assessment', due: '2039-06-03', token: 'row-two' },
    { sheet: 'Fixture', row: 3, title: 'Second assessment', due: '2039-06-04', token: 'row-three' },
  ];
  const expires = Date.now() + 60 * 60 * 1000;
  let nextReceipt;
  const confirmations = [];
  const { page, unexpected, origin } = await mount(
    t, '/app/student-assessment-deadlines.tsx',
    '{file:new File(["fixture"],"deadlines.xlsx"),onBack:()=>{},onComplete:()=>{}}',
    (path, request) => {
      if (path !== deadlinePath || request.method() !== 'POST') return;
      if (request.headers()['content-type']?.startsWith('multipart/form-data')) {
        return {
          kind: 'deadlines', source: { name: 'deadlines.xlsx', fingerprint: 'fixture' },
          token: 'fixture-inspection-token', expires, rows,
        };
      }
      const body = request.postDataJSON();
      if (body.operation === 'reviewDeadlines') return {
        kind: 'deadlineReview', token: approveToken, expires,
        rows: rows.map((row, index) => ({
          ...row, date: body.rows[index].date, time: body.rows[index].time,
          timeZone: body.rows[index].timeZone, dueAt: Date.parse(row.due + 'T12:00:00Z'),
        })),
      };
      if (body.operation === 'confirmDeadlines') {
        confirmations.push(body.token);
        return nextReceipt;
      }
    },
  );
  const button = name => page.getByRole('button', { name, exact: true });
  const saved = page.getByRole('region', { name: 'Saved deadline reminders' });
  const alert = page.getByRole('alert').filter({ hasText: 'Save confirmation is uncertain' });
  for (const receipt of malformed) {
    await page.goto(origin);
    await button('Inspect workbook deadlines').click();
    const choices = page.getByRole('region', { name: 'Assessment deadline workbook rows' }).getByRole('listitem');
    for (const [index, row] of rows.entries()) {
      await choices.nth(index).getByRole('checkbox', { name: new RegExp(row.title) }).check();
      await choices.nth(index).getByLabel('Reminder time').fill('12:00');
    }
    await page.getByLabel('Local time zone for these reminders').fill('Europe/London');
    await button('Review all selected reminders').click();
    nextReceipt = receipt;
    await button('Save all private reminders').click();
    await alert.or(saved).waitFor();
    assert.equal(await saved.count(), 0, 'The receipt cannot establish completion: ' + JSON.stringify(receipt));
    assert.equal(await alert.count(), 1);
    nextReceipt = { status: 'saved', ids: validIds };
    await button('Retry same approval').click();
    await saved.getByText('Saved all 2 private deadline reminders to your workspace.').waitFor();
  }
  assert.deepEqual(confirmations, Array(malformed.length * 2).fill(approveToken));
  assert.deepEqual(unexpected, []);
});

test('Only public topic watch timestamps are labeled as searches with cited matches', { timeout: 60000 }, async t => {
  const watchPath = '/api/student-workspace/watches';
  const observations = [Date.parse('2026-11-24T09:15:45Z'), Date.parse('2026-11-29T20:45:25Z'), null];
  const rows = observations.flatMap((verifiedAt, index) => [
    { id: 'topic-' + index, source: 'public-topic', query: 'Fixture topic ' + index, verifiedAt },
    { id: 'page-' + index, url: 'https://public.example.test/page-' + index, verifiedAt },
  ]).map(row => ({
    ...row, status: 'paused', version: 'fixture', hours: 6, telegram: false, outcome: 'Fixture observation',
  }));
  const { page, unexpected, origin } = await mount(t, '/app/student-public-watches.tsx', '{}', (path, request) => {
    if (path === watchPath && request.method() === 'GET') return { watches: rows, topicWatches: true };
  });
  await page.goto(origin);
  const cards = page.getByRole('article');
  await cards.last().waitFor();
  assert.equal(await cards.count(), rows.length);
  for (const [index, row] of rows.entries()) {
    const card = cards.nth(index);
    const time = card.locator('time');
    if (row.verifiedAt === null) {
      assert.equal(await time.count(), 0);
    } else {
      const label = row.source === 'public-topic' ? 'Last search with cited matches' : 'Last verified read';
      assert.match(await time.locator('..').innerText(), new RegExp('^' + label + ' '));
      assert.equal(await time.getAttribute('datetime'), new Date(row.verifiedAt).toISOString());
    }
  }
  assert.deepEqual(unexpected, []);
});

// Historical property for d1711945. The displayed minimum is pinned while validation checks the current clock.
test('Opening a next-check dialog pins its minimum across later renders', { timeout: 60000 }, async t => {
  const path = '/api/followups';
  const start = Date.parse('2031-01-05T10:10:00Z');
  const originalDue = start + 60 * 60_000;
  const schedules = [];
  const watches = [
    { id: 'primary', title: 'Primary fixture watch' },
    { id: 'secondary', title: 'Secondary fixture watch' },
  ].map(watch => ({ ...watch, kind: 'watch', status: 'active', dueAt: originalDue }));
  const { page, unexpected, origin } = await mount(
    t, '/app/oron-watches.tsx',
    '{state:{sources:[],brief:{triggerReady:true,deliveryReady:true}},onError:message=>document.body.dataset.fixtureError=message}',
    (url, request) => {
      if (url === path && request.method() === 'GET') return { followups: watches };
      if (url === path + '/secondary/stop') return { ...watches[1], status: 'stopped' };
      if (url === path + '/primary/schedule') { schedules.push(request.postDataJSON()); return watches[0]; }
    },
    'Watches',
  );
  const watch = label => page.getByRole('listitem').filter({ hasText: label });
  const minute = value => new Date(value).toISOString().slice(0, 16);
  for (const advance of [1, 12, 59]) {
    await page.clock.setFixedTime(new Date(start));
    await page.goto(origin);
    const primary = watch(watches[0].title);
    await primary.getByRole('button', { name: 'Change next check' }).click();
    const time = primary.getByLabel('Next check time');
    assert.equal(await time.getAttribute('min'), minute(start));
    assert.equal(await time.inputValue(), minute(originalDue));

    const now = start + advance * 60_000;
    await page.clock.setFixedTime(new Date(now));
    await watch(watches[1].title).getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByText('Watch paused.', { exact: true }).waitFor();
    assert.equal(await time.getAttribute('min'), minute(start), 'A later render must keep the original input minimum');
    await time.fill(minute(start));
    const save = primary.getByRole('button', { name: 'Save next check' });
    await save.click();
    await page.waitForFunction(() => document.body.dataset.fixtureError?.includes('valid future time'));

    const valid = now + 10 * 60_000;
    await time.fill(minute(valid));
    await save.click();
    await time.waitFor({ state: 'detached' });
    assert.deepEqual(schedules.at(-1), { dueAt: valid, expectedDueAt: originalDue });
  }
  assert.equal(schedules.length, 3);
  assert.deepEqual(unexpected, []);
});

// Historical property for 53e7bd4a. Editing should retire each exact accepted paste review.
test('Editing a pasted Calendar review discards the matching server token', { timeout: 60000 }, async t => {
  const path = '/api/student-workspace/calendar-capture';
  const sources = ['Intro seminar', 'Oral exam\nBring a pencil.', 'Peer review · room A.'];
  const extracts = [];
  const discards = [];
  const { page, unexpected, origin } = await mount(t, '/app/student-calendar-capture.tsx', '{}', async (url, request) => {
    if (url !== path || request.method() !== 'POST') return;
    const headers = request.headers();
    if (headers['content-type']?.startsWith('multipart/form-data')) {
      const body = await new Response(request.postDataBuffer(), { headers }).formData();
      assert.equal(body.get('consent'), 'extract');
      const file = body.get('file');
      assert.equal(file.name, 'pasted-notice.txt');
      extracts.push(await file.text());
      return {
        fields: { title: 'Synthetic seminar', start: '2031-06-03T12:00:00Z', end: '2031-06-03T13:00:00Z', timeZone: 'Europe/London', location: 'Fixture room', allDay: false },
        source: { name: file.name, fingerprint: 'fixture-source' }, expires: Date.now() + 3600_000,
        token: 'review-' + extracts.length, question: null, canCorrect: true,
      };
    }
    const body = request.postDataJSON();
    if (body.operation === 'discard') { discards.push(body.token); return { ok: true }; }
  });
  await page.goto(origin);
  await page.getByRole('radio', { name: 'Paste notice' }).check();
  const textarea = page.getByLabel('Class notice or chat excerpt');
  for (const [index, text] of sources.entries()) {
    await textarea.fill(text);
    await page.getByRole('button', { name: 'Extract event for review' }).click();
    const heading = page.getByRole('heading', { name: 'Review the event' });
    await heading.waitFor();
    const focused = await heading.evaluate(node => node === document.activeElement);
    await page.getByRole('button', { name: 'Edit pasted notice' }).click();
    await textarea.waitFor();
    assert.equal(discards.at(index), 'review-' + (index + 1));
    assert.equal(await textarea.inputValue(), text);
    assert.equal(await heading.count(), 0);
    assert.equal(focused, true);
  }
  assert.deepEqual(extracts, sources);
  assert.deepEqual(discards, ['review-1', 'review-2', 'review-3']);
  assert.deepEqual(unexpected, []);
});

// Historical property for 01eb24a7. The displayed filed day is independent of acceptance and lookup timestamps.
test('Each SEC result retains its date-only official filing day', { timeout: 60000 }, async t => {
  const path = '/api/student-workspace/sec-filings';
  const checkedAt = Date.parse('2032-03-03T08:30:00Z');
  const rows = [
    { filedDate: '2032-01-01', acceptedAt: '2031-12-31T23:59:00Z' },
    { filedDate: '2032-02-29', acceptedAt: '2032-03-01T01:12:00Z' },
    { filedDate: '2032-03-01', acceptedAt: '2032-03-01T23:15:00Z' },
  ];
  const formats = ['1 Jan 2032', '29 Feb 2032', '1 Mar 2032'];
  const { page, unexpected, origin } = await mount(t, '/app/student-sec-filings.tsx', '{}', (url, request) => {
    if (url !== path || request.method() !== 'POST') return;
    const { issuer } = request.postDataJSON();
    assert.ok(issuer === 'AAPL' || issuer === 'MSFT');
    return {
      issuer, kind: 'available', checkedAt, sourceUrl: 'https://filings.example.test/' + issuer,
      items: rows.map((entry, index) => ({ ...entry, url: 'https://filings.example.test/' + index, form: '8-K' })),
    };
  });
  await page.goto(origin);
  const result = page.getByRole('region', { name: 'SEC filing results' });
  for (const issuer of ['AAPL', 'MSFT']) {
    await page.getByRole('combobox').selectOption(issuer);
    await page.getByRole('button', { name: 'Check SEC filings' }).click();
    await result.getByRole('listitem').last().waitFor();
    assert.equal(await result.locator('p time').getAttribute('datetime'), new Date(checkedAt).toISOString());
    const times = result.getByRole('listitem').locator('time');
    assert.equal(await times.count(), rows.length);
    for (const [index, expected] of rows.entries()) {
      assert.equal(await times.nth(index).getAttribute('datetime'), expected.filedDate);
      assert.equal(await times.nth(index).innerText(), formats[index]);
      assert.match(await times.nth(index).locator('..').innerText(), /Filed/);
    }
  }
  assert.deepEqual(unexpected, []);
});

// Historical property for fd936621. Metadata and search rows have distinct selection lifetime.
test('Only selected recent Gmail headers survive content connection changes', { timeout: 60000 }, async t => {
  const inbox = '/api/student-workspace/gmail';
  const content = '/api/student-workspace/gmail-content';
  const header = { subject: 'Fixture metadata', from: 'reader@example.test', received: '2031-01-04T08:00:00Z', contentSelection: 'fixture-header' };
  const matches = [{ ...header, contentSelection: 'fixture-result', resultKey: 'fixture-result-key' }];
  let link = { phase: 'connected', version: 'initial-content', account: '111111' };
  let getCount = 0;
  const { page, unexpected, origin } = await mount(t, '/app/student-google-calendar.tsx', '{gmail:true}', (url, request) => {
    const method = request.method();
    if (url === inbox && method === 'GET') return { phase: 'connected', version: 'fixed-headers', account: '111111' };
    if (url === inbox && method === 'POST' && request.postDataJSON().operation === 'read') {
      return { headers: [header], checked: 1, skipped: 0, more: false };
    }
    if (url === content && method === 'GET') { getCount++; return link; }
    if (url === content && method === 'POST' && request.postDataJSON().operation === 'searchInbox') {
      return { headers: matches, checked: 1, skipped: 0, checkedAt: Date.parse(header.received) };
    }
  });
  const selected = page.getByRole('region', { name: 'Selected Gmail message content' });
  const select = page.getByRole('button', { name: 'Select this message to read' });
  const settleLink = async (expectedReads = 2) => {
    const previous = getCount;
    const changed = page.waitForResponse(response => new URL(response.url()).pathname === content);
    await page.evaluate(() => {
      const channel = new BroadcastChannel('oron-student-google-changed:/api/student-workspace/gmail-content');
      channel.postMessage('changed');
      channel.close();
    });
    await changed;
    const deadline = Date.now() + 4000;
    while (getCount - previous < expectedReads && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(getCount - previous, expectedReads);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  for (const phase of ['disconnected', 'pending', 'connected']) {
    link = { phase: 'connected', version: 'initial-content', account: '111111' };
    await page.goto(origin);
    await page.getByRole('button', { name: 'Read Inbox headers' }).click();
    await select.click();
    await selected.getByRole('button', { name: 'Read this message' }).waitFor();
    link = { phase, version: 'changed-content', account: '111111' };
    await settleLink();
    assert.equal(await selected.count(), 1, phase);
    await selected.getByRole('button', { name: 'Close message selection' }).waitFor();
  }

  link = { phase: 'connected', version: 'initial-content', account: '111111' };
  await page.goto(origin);
  await page.getByLabel('Gmail search query').fill('fixture');
  await page.getByRole('button', { name: 'Search Inbox', exact: true }).click();
  const searchResults = page.getByRole('region', { name: 'Gmail search results' });
  await searchResults.getByText(header.subject, { exact: true }).waitFor();
  link = { phase: 'connected', version: 'changed-content', account: '111111' };
  await settleLink(1);
  await searchResults.waitFor({ state: 'detached' });
  assert.deepEqual(unexpected, []);
});
