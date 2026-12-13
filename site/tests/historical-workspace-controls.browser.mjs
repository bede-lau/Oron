import assert from 'node:assert/strict';
import test from 'node:test';
import { componentEntry, mountHistoricalUi } from './historical-ui-browser-fixture.mjs';

const contactsPath = '/api/student-workspace/contacts';
const capturePath = '/api/student-workspace/calendar-capture';
const ledgerPath = '/api/student-workspace/spending-ledger';
const dayPath = '/api/student-workspace/day';
const healthPath = '/api/healthkit';

function mountComponent(t, name, respond, props = {}) {
  return mountHistoricalUi(t, { source: componentEntry(name, props), respond });
}

test('a saved single-character name can be searched in the Contacts form', async t => {
  const queries = [];
  const { page, unexpected } = await mountComponent(t, 'student-contacts.tsx', (request, url) => {
    if (url.pathname !== contactsPath) return;
    if (request.method() === 'GET') return { json: { phase: 'connected', version: 'fixture-1', account: '001111' } };
    assert.equal(request.method(), 'POST');
    const { operation, name } = request.postDataJSON();
    queries.push({ operation, name });
    return { json: { matches: [{ name: '李' }], checkedAt: Date.parse('2026-10-22T12:00:00Z'), atLimit: false } };
  });
  await page.getByLabel('Exact saved name').fill('李');
  const submit = page.getByRole('button', { name: 'Search saved contacts', exact: true });
  assert.equal(await submit.isEnabled(), true, 'a saved single-character exact name enables search');
  await submit.click();
  await page.getByText(/1 exact match for/).waitFor();
  assert.deepEqual(queries, [{ operation: 'search', name: '李' }]);
  assert.deepEqual(unexpected, []);
});

test('Calendar capture clears the local notice after the workspace access is removed', async t => {
  const operations = [];
  const title = 'Synthetic captured event';
  const pasted = 'Synthetic event notice for review';
  const { page, unexpected } = await mountComponent(t, 'student-calendar-capture.tsx', (request, url) => {
    if (url.pathname !== capturePath) return;
    assert.equal(request.method(), 'POST');
    if (request.headers()['content-type']?.startsWith('multipart/form-data')) {
      operations.push('extract');
      return { json: {
        token: 'fixture-event', expires: Date.now() + 300_000,
        source: { name: 'pasted-notice.txt', fingerprint: '0123456789abcdef' },
        fields: { title, start: '2026-10-22T12:00:00Z', end: '2026-10-22T13:00:00Z', location: '', timeZone: 'UTC', allDay: false },
      } };
    }
    operations.push(request.postDataJSON().operation);
    return { status: 403, json: { error: 'Fixture workspace access ended' } };
  });
  await page.getByRole('radio', { name: 'Paste notice' }).check();
  const input = page.locator('textarea').first();
  await input.fill(pasted);
  await page.getByRole('button', { name: 'Extract event for review' }).click();
  await page.getByText(title, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Discard review', exact: true }).click();
  await page.getByRole('alert').getByText('Fixture workspace access ended').waitFor();
  assert.equal(await page.getByText(title, { exact: true }).count(), 0);
  assert.equal(await page.getByText(pasted, { exact: true }).count(), 0);
  assert.equal(await input.inputValue(), '', 'the restored source field is empty');
  assert.deepEqual(operations, ['extract', 'discard']);
  assert.deepEqual(unexpected, []);
});

test('a post pasted in chat requires a separate confirmation and preserves unsaved task edits', async t => {
  const chat='/api/student-workspace/chat',reader='/api/student-workspace/social-read';
  const post='https://www.instagram.com/reel/AbCd1234/',calls=[];
  const draft={id:'task',stage:'draft',expiresAt:Date.now()+600_000,fields:{task:'Original',person:'',personState:'none',date:'2027-05-03',time:'10:00',timeZone:'Europe/London'}};
  const {page,unexpected}=await mountComponent(t,'student-web-chat.tsx',(request,url)=>{
    if(url.pathname===chat){
      const payload={messages:[],review:draft};
      if(request.method()==='GET')return {json:payload};
      calls.push('review');
      assert.equal(request.postDataJSON().text,'What was said? '+post);
      return {json:{...payload,socialReview:{status:'review',url:post,platform:'Instagram',prompt:'What was said',token:'fixture-token-'+calls.length,expires:Date.now()+600_000}}};
    }
    if(url.pathname!==reader)return;
    const body=request.postDataJSON();
    calls.push(body.operation);
    if(body.operation==='cancel')return {json:{status:'cancelled'}};
    assert.equal(body.operation,'confirm');
    return {json:{status:'complete',reply:{summary:'The event starts at noon',sections:[{title:'What’s said',items:['Doors at midday']}],sources:[{url:post,title:'Original post'}]},limitations:[]}};
  },{socialRead:true});
  const task=page.getByLabel('Task',{exact:true});
  await task.fill('My unsaved edit');
  const paste=async()=>{
    await page.getByLabel('Message',{exact:true}).fill('What was said? '+post);
    await page.getByRole('button',{name:'Send message'}).click();
    await page.getByRole('region',{name:'Review public post'}).waitFor();
  };
  await paste();
  assert.deepEqual(calls,['review']);
  const cancelled=page.waitForResponse(response=>new URL(response.url()).pathname===reader);
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await cancelled;
  await page.getByRole('region',{name:'Review public post'}).waitFor({state:'detached'});
  await paste();
  await page.getByRole('button',{name:'Confirm read'}).click();
  await page.getByText('Doors at midday').waitFor();
  assert.equal(await page.getByRole('link',{name:'Original post'}).getAttribute('href'),post);
  assert.deepEqual(calls,['review','cancel','review','confirm']);
  assert.equal(await task.inputValue(),'My unsaved edit');
  await page.getByRole('button',{name:'Close summary'}).click();
  assert.equal(await page.getByText('Doors at midday').count(),0);
  assert.deepEqual(unexpected,[]);
});

test('the optional budget explanation stays with the saved selection and never posts a draft', async t => {
  const month = '2027-05';
  const targets = ['', 'Travel'].map((category, index) => ({
    id: 'plan-' + index, version: 'revision-' + index, month, category, currency: 'GBP',
    limitMinor: index ? 4000 : 7000, bufferMinor: 500, updatedAt: 1,
  }));
  const entries = [
    { date: '2027-05-01', currency: 'GBP', kind: 'expense', basis: 'recorded', amountMinor: 3000, category: 'Travel' },
    { date: '2027-05-02', currency: 'GBP', kind: 'expense', basis: 'estimated', amountMinor: 2000, category: 'Travel' },
  ];
  const calls = [];
  const { page, unexpected } = await mountComponent(t, 'student-monthly-budget.tsx', (request, url) => {
    if (url.pathname !== ledgerPath + '/budgets') return;
    calls.push([request.method(), url.searchParams.get('month')]);
    return { json: { month, targets } };
  }, { month, currencies: { GBP: 2, EUR: 2 }, entries });
  const explanation = page.locator('summary').filter({ hasText: 'How to read this budget' });
  const room = page.getByText('The plan is below the target', { exact: true });
  await explanation.waitFor();
  assert.equal(await room.isVisible(), false);
  await explanation.click();
  await room.waitFor();
  await page.getByLabel('Monthly target', { exact: true }).fill('1.00');
  assert.equal(await room.isVisible(), true, 'unsaved edits do not change the explanation');
  await page.getByLabel('Expense category').selectOption('Travel');
  assert.equal(await room.count(), 0);
  const over = page.getByText('Estimates take the plan over the target', { exact: true });
  assert.equal(await over.isVisible(), false, 'a different target starts closed');
  await explanation.click();
  await over.waitFor();
  await page.getByLabel('Target currency').selectOption('EUR');
  assert.equal(await explanation.count(), 0);
  assert.deepEqual(calls, [['GET', month]]);
  assert.deepEqual(unexpected, []);
});

test('switching ledger months preserves exactly one independent limit and forecast panel', async t => {
  const entries = [
    { id: 'fixture-jan', date: '2026-01-07', amountMinor: 1000, currency: 'GBP', kind: 'expense', basis: 'recorded', category: 'Fixture January' },
    { id: 'fixture-feb', date: '2026-02-07', amountMinor: 900, currency: 'GBP', kind: 'expense', basis: 'recorded', category: 'Fixture February' },
  ];
  const { page, unexpected } = await mountComponent(t, 'oron-spending-ledger.tsx', (request, url) => {
    if (![ledgerPath, ledgerPath + '/budgets', ledgerPath + '/subscriptions', ledgerPath + '/bills'].includes(url.pathname)) return;
    assert.equal(request.method(), 'GET');
    if (url.pathname === ledgerPath) return { json: { entries, totals: [], currencies: { GBP: 2 } } };
    return { status: 503, json: { error: 'Ancillary fixture data unavailable' } };
  }, { endpoint: ledgerPath });
  await page.getByRole('button', { name: 'Open private ledger' }).click();
  const period = page.getByLabel('Ledger period');
  const limit = page.getByRole('region', { name: 'Monthly expense limit', exact: true });
  const forecast = page.getByRole('region', { name: 'Student subscriptions', exact: true });
  const amount = limit.getByRole('textbox', { name: 'Monthly expense limit' });
  await period.selectOption('2026-01');
  await amount.fill('29.00');
  assert.equal(await limit.count(), 1);
  assert.equal(await forecast.count(), 1);
  for (const month of ['2026-02', '2026-01', '2026-02']) {
    await period.selectOption(month);
    assert.equal(await limit.count(), 1, month);
    assert.equal(await forecast.count(), 1, month);
    assert.equal(await amount.inputValue(), '', 'an unsaved limit from another period must disappear');
  }
  assert.deepEqual(unexpected, []);
});

test('the commitment change notice waits for the refreshed list', { timeout: 30000 }, async t => {
  const task = 'Return the synthetic library book';
  const fields = { task, person: '', personState: 'none', date: '2026-12-01', time: '15:00', timeZone: 'America/Los_Angeles' };
  const commitment = {
    id: 'fixture-commitment', version: 'v1', status: 'Unfinished',
    deadlineAt: Date.parse('2026-12-01T23:00:00Z'), overdue: false, fields,
  };
  const operations = [];
  const refreshStarted = Promise.withResolvers();
  const releaseRefresh = Promise.withResolvers();
  t.after(releaseRefresh.resolve);
  let forgotten = false;
  const { page, unexpected } = await mountComponent(t, 'student-day.tsx', async (request, url) => {
    if (url.pathname === '/api/student-workspace/daily-agenda' && request.method() === 'GET') {
      return { json: { enabled: false, version: null, day: null, time: null, timeZone: null, chatSuffix: null, nextAt: null, latest: null } };
    }
    if (url.pathname !== dayPath) return;
    if (request.method() === 'GET') {
      if (forgotten) {
        refreshStarted.resolve();
        await releaseRefresh.promise;
      }
      return { json: {
        date: '2026-11-27', timeZone: url.searchParams.get('zone'), message: 'Fixture day brief',
        items: [], reminders: [], commitments: forgotten ? [] : [commitment],
      } };
    }
    assert.equal(request.method(), 'POST');
    const { operation } = request.postDataJSON();
    operations.push(operation);
    if (operation === 'review-commitment-change') {
      return { json: { id: commitment.id, version: commitment.version, token: 'local-review-token', review: {}, action: 'forget', fields } };
    }
    assert.equal(operation, 'confirm-commitment-change');
    forgotten = true;
    return { json: { status: 'forgotten' } };
  });
  const row = page.getByText(task + ' · No person · Unfinished', { exact: true });
  const notice = page.getByRole('status').filter({ hasText: 'Commitment forgotten.' });
  await row.waitFor();
  await page.getByRole('button', { name: 'Forget commitment', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm forget commitment', exact: true }).click();
  let visibleNoticeBeforeRefresh, visibleRowBeforeRefresh;
  try {
    await refreshStarted.promise;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    visibleNoticeBeforeRefresh = await notice.count();
    visibleRowBeforeRefresh = await row.count();
  } finally {
    releaseRefresh.resolve();
  }
  await notice.waitFor();
  await row.waitFor({ state: 'hidden' });
  assert.equal(visibleRowBeforeRefresh, 1);
  assert.equal(visibleNoticeBeforeRefresh, 0, 'completion must wait until the old row leaves the list');
  assert.deepEqual(operations, ['review-commitment-change', 'confirm-commitment-change']);
  assert.deepEqual(unexpected, []);
});

test('clearing the role removes the inline Project Plan row error', async t => {
  const writes = [];
  const { page, unexpected } = await mountComponent(t, 'oron-project-pages.tsx', (request, url) => {
    if (url.pathname !== '/api/project-pages') return;
    if (request.method() === 'GET') return { json: { pages: [] } };
    writes.push(request.method());
    return { status: 501 };
  }, { active: true });
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Synthetic portfolio notes');
  await page.getByRole('button', { name: 'Add plan row' }).click();
  const row = page.getByRole('group', { name: 'Plan row 1' });
  const role = row.getByLabel('Target roles');
  const project = row.getByLabel('Project or upgrade');
  const error = row.getByText('Name the project or upgrade, or remove this row.', { exact: true });
  await role.fill('Editor');
  await page.getByRole('button', { name: 'Save project', exact: true }).click();
  await error.waitFor();
  assert.equal(await project.getAttribute('aria-invalid'), 'true');
  await role.fill('');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await error.count(), 0);
  assert.equal(await project.getAttribute('aria-invalid'), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(unexpected, []);
});

test('the Health import settings recover from a failed initial load using their own Retry', async t => {
  const requests = [];
  const { page, unexpected } = await mountComponent(t, 'oron-healthkit-review.tsx', (request, url) => {
    if (url.pathname !== healthPath) return;
    requests.push(request.method());
    assert.equal(request.method(), 'GET');
    return requests.length === 1
      ? { status: 503, json: { error: 'Fixture is briefly unavailable' } }
      : { json: { enabled: false, revision: null } };
  });
  await page.getByRole('alert').waitFor();
  const retry = page.getByRole('button', { name: 'Retry Apple Health settings', exact: true });
  assert.equal(await retry.count(), 1);
  await retry.click();
  await page.getByRole('button', { name: 'Enable reviewed step imports', exact: true }).waitFor();
  assert.deepEqual(requests, ['GET', 'GET']);
  assert.deepEqual(unexpected, []);
});

function localNextLink() {
  return {
    name: 'historical-next-link',
    resolveId(id) {
      if (id === 'next/link') return '\0historical-next-link';
    },
    load(id) {
      if (id === '\0historical-next-link') {
        return 'import React from "react";export default function Link(props){return React.createElement("a",props)}';
      }
    },
  };
}

const settingsEntry = `
  import Settings from '/app/oron-settings-page.tsx';
  const state = {settings: {hasTelegramToken: true, telegramLinked: false, telegramMode: 'private-polling', models: {fast: 'fixture', default: 'fixture'}}};
  const noop = () => {};
  createRoot(document.getElementById('root')).render(React.createElement(Settings, {
    state, onState: () => { document.body.dataset.applied = 'yes'; }, onError: message => { throw Error(message); }, onNotice: noop,
    theme: 'system', onTheme: noop, accent: 'aurora', onAccent: noop, onNavigate: noop,
  }));
`;

const unrelatedSettingsReads = new Set([
  '/api/bank-sandbox', '/api/jobs', '/api/learning', '/api/specialists', '/api/specialists/tasks',
  '/api/sources', '/api/mcp-connections', '/api/failover', '/api/voice-transcripts', '/api/metrics',
  '/api/health', '/api/student-workspace-access', '/api/student-invitations', '/api/inbox',
]);

test('a Settings link expires without accepting the pending Telegram check', async t => {
  const epoch = new Date('2026-11-12T12:00:00Z');
  const release = Promise.withResolvers();
  t.after(release.resolve);
  const paths = [];
  const { page, unexpected } = await mountHistoricalUi(t, {
    source: settingsEntry, plugins: [localNextLink()], clock: epoch,
    async respond(request, url) {
      if (url.pathname === '/api/telegram/link') {
        assert.equal(request.method(), 'POST');
        paths.push(url.pathname);
        return { json: { code: 'fixture-link-code', username: 'FixtureBot', expiresAt: epoch.getTime() + 60_000 } };
      }
      if (url.pathname === '/api/telegram/poll') {
        assert.equal(request.method(), 'POST');
        paths.push(url.pathname);
        await release.promise;
        return { json: { linked: true, processed: 1 } };
      }
      if (url.pathname === '/api/state') {
        paths.push(url.pathname);
        return { json: { settings: { telegramLinked: true } } };
      }
      if (unrelatedSettingsReads.has(url.pathname)) {
        assert.equal(request.method(), 'GET');
        return { status: 503, json: { error: 'Unrelated Settings data unavailable' } };
      }
    },
  });
  const launched = page.waitForRequest(request => new URL(request.url()).pathname === '/api/telegram/poll');
  await page.getByRole('button', { name: 'Get link code', exact: true }).click();
  await page.getByRole('link', { name: 'Open Telegram', exact: true }).waitFor();
  await launched;
  const aborted = page.waitForEvent('requestfailed', { predicate: request => new URL(request.url()).pathname === '/api/telegram/poll' });
  await page.clock.fastForward(61_000);
  await page.getByRole('status').filter({ hasText: /This link expired/ }).waitFor();
  await aborted;
  release.resolve();
  assert.deepEqual(paths, ['/api/telegram/link', '/api/telegram/poll']);
  assert.equal(await page.locator('body').getAttribute('data-applied'), null);
  assert.equal(await page.getByRole('link', { name: 'Open Telegram', exact: true }).count(), 0);
  assert.deepEqual(unexpected, []);
});

const chatEntry = `
  import {FixtureChat} from '/app/oron-app.tsx';
  import {ConfirmProvider} from '/app/oron-ui.tsx';
  const createdAt = 1790755200000;
  const reply = (id, summary, actionIds) => ({ id, role: 'assistant', conversationId: 'fixture-chat', createdAt, actionIds,
    content: { summary, sections: [], sources: [], followUp: null } });
  const state = {
    user: {name: 'Fixture', privacyRevision: 1}, settings: {}, status: { openai: false }, activeConversationId: 'fixture-chat',
    conversations: [{ id: 'fixture-chat', title: 'Fixture chat', preview: '', messageCount: 2 }], sources: [], memories: [],
    messages: [reply('older', 'Earlier review', ['fixture-action']), reply('latest', 'Latest review', ['fixture-action', 'different-action'])],
  };
  const noop = () => {};
  const chat = React.createElement(FixtureChat, {
    active: true, commandsRef: { current: null }, historyOpen: false, historySearchOpen: false, historyQuery: '', attachmentMenuOpen: false,
    state, onState: noop, setHistoryOpen: noop, setHistorySearchOpen: noop, setHistoryQuery: noop, setAttachmentMenuOpen: noop,
    onError: noop, onNotice: noop, onNavigate: noop, onRequestRun: noop,
  });
  createRoot(document.getElementById('root')).render(React.createElement(ConfirmProvider, null, chat));
`;

test('only the latest exact reply mounts a given action review card', async t => {
  const reads = [];
  const actions = new Map([['fixture-action', 'Repeated action title'], ['different-action', 'Separate action title']]);
  const { page, unexpected } = await mountHistoricalUi(t, {
    source: chatEntry,
    plugins: [localNextLink(), {
      name: 'historical-chat-component',
      transform(code, id) {
        if (id.endsWith('/app/oron-app.tsx')) return code + '\nexport { Chat as FixtureChat };\n';
      },
    }],
    respond(request, url) {
      if (url.pathname === '/images/oron-avatar-v1.webp' && request.method() === 'GET') return { status: 404 };
      const match = /^\/api\/actions\/([a-z-]+)$/.exec(url.pathname);
      if (!match || !actions.has(match[1])) return;
      assert.equal(request.method(), 'GET');
      const id = match[1];
      reads.push(id);
      return { json: { id, revision: 1, status: 'cancelled', payload: { kind: 'contact', name: actions.get(id), email: '' } } };
    },
  });
  await page.getByText('Latest review', { exact: true }).waitFor();
  const repeated = page.getByRole('region', { name: 'Google contact review', exact: true }).filter({ hasText: 'Repeated action title' });
  const separate = page.getByRole('region', { name: 'Google contact review', exact: true }).filter({ hasText: 'Separate action title' });
  await repeated.first().waitFor();
  await separate.waitFor();
  assert.equal(await repeated.count(), 1);
  assert.match(await repeated.evaluate(element => element.closest('[data-turn-group]').textContent), /Latest review/);
  assert.equal(await separate.count(), 1);
  assert.deepEqual([...reads].sort(), [...actions.keys()].sort());
  assert.deepEqual(unexpected, []);
});

test('private chat opens the exact unfinished commitment and refuses a changed version',async t=>{
  const chat='/api/student-workspace/chat';
  const source=[
    "import Chat from '/app/student-web-chat.tsx';",
    "import Day from '/app/student-day.tsx';",
    "createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(Chat),React.createElement(Day,{telegram:false})));",
  ].join('\n');
  const fields={task:'Bring worksheets',person:'Maya',personState:'named',date:'2027-05-03',time:'10:00',timeZone:'Europe/London'};
  const row={id:'sheet',version:'current',fields,overdue:false,status:'Unfinished',deadlineAt:Date.parse('2027-05-03T09:00Z')};
  const draft={id:'draft',stage:'draft',fields:{...fields,task:'Write essay'},expiresAt:Date.now()+600_000};
  let revision=row.version;
  const actions=[];
  const {page,unexpected}=await mountHistoricalUi(t,{source,respond:(request,url)=>{
    if(url.pathname===chat){
      const data={messages:[],review:draft};
      if(request.method()==='GET')return {json:data};
      const body=request.postDataJSON();
      actions.push(body.operation);
      return {json:{...data,openCommitments:{filter:'all',items:[{...fields,id:row.id,version:row.version,overdue:false}]}}};
    }
    if(url.pathname===dayPath&&request.method()==='GET'){
      return {json:{date:'2027-05-03',timeZone:url.searchParams.get('zone'),message:'Today',items:[],reminders:[],
        commitments:[{...row,id:'another'}, {...row,version:revision}]}};
    }
  }});
  await page.setViewportSize({width:375,height:760});
  const task=page.getByLabel('Task',{exact:true});
  await task.fill('Unsaved essay plan');
  const ask=async()=>{
    await page.getByLabel('Message',{exact:true}).fill("What haven't I finished?");
    await page.getByRole('button',{name:'Send message'}).click();
    await page.getByRole('heading',{name:'Unfinished commitments (1)'}).waitFor();
  };
  await ask();
  const open=page.getByRole('button',{name:'Open in Your day: Bring worksheets'});
  await open.click();
  await page.waitForFunction(()=>document.activeElement?.id==='student-commitment-sheet:current');
  assert.equal(await task.inputValue(),'Unsaved essay plan');
  revision='changed';
  await open.click();
  await page.getByText(/That commitment changed/).waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='student-day-heading');
  assert.equal(await open.count(),0);
  await ask();
  await page.getByRole('button',{name:'Close list'}).click();
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'student-chat-message');
  assert.equal(await task.inputValue(),'Unsaved essay plan');
  assert.deepEqual(actions,['send','send']);
  assert.deepEqual(unexpected,[]);
});

test('Settings keeps Google setup and partial changes separate from pending source tokens', async t => {
  const writes = [];
  let configured = false;
  let failSave = true;
  const { page, unexpected } = await mountHistoricalUi(t, {
    plugins: [localNextLink()],
    source: `
      import Settings from '/app/oron-settings-page.tsx';
      const noop = () => {};
      function App() {
        const [state, onState] = React.useState({settings: {models: {fast: 'fixture', default: 'fixture'}}});
        return React.createElement(Settings, {
          state, onState, onError: message => { document.body.dataset.failure = message; },
          onNotice: noop, theme: 'system', onTheme: noop, accent: 'aurora', onAccent: noop, onNavigate: noop,
        });
      }
      createRoot(document.getElementById('root')).render(React.createElement(App));
    `,
    respond(request, url) {
      if (url.pathname === '/api/settings') {
        assert.equal(request.method(), 'POST');
        writes.push(request.postDataJSON());
        if (failSave) {
          failSave = false;
          return { status: 503, json: { error: 'Fixture save failed' } };
        }
        configured = true;
        return { json: { ok: true } };
      }
      if (url.pathname === '/api/state') {
        return { json: { settings: { googleConfigured: configured, models: { fast: 'fixture', default: 'fixture' } } } };
      }
      if (unrelatedSettingsReads.has(url.pathname) && request.method() === 'GET') {
        return { status: 503, json: { error: 'Unrelated Settings data unavailable' } };
      }
    },
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const client = page.getByLabel('OAuth client ID', { exact: true });
  const secret = page.getByLabel('OAuth client secret', { exact: true });
  const github = page.getByLabel('GitHub token', { exact: true });
  const notion = page.getByLabel('Notion token', { exact: true });
  for (const field of [github, notion, secret]) {
    assert.equal(await field.getAttribute('type'), 'password');
    assert.equal(await field.getAttribute('autocomplete'), 'new-password');
  }
  await github.fill('fixture-github');
  await client.fill('  fixture-id  ');
  await client.press('Enter');
  assert.equal(await button('Save Google credentials').isDisabled(), true);
  await secret.fill('fixture-first');
  await secret.press('Enter');
  await page.locator('body[data-failure="Fixture save failed"]').waitFor();
  assert.equal(await secret.inputValue(), 'fixture-first');
  const initial = { googleClientId: 'fixture-id', googleClientSecret: 'fixture-first' };
  assert.deepEqual(writes, [initial]);
  await button('Save Google credentials').click();
  await button('Change credentials').click();
  assert.equal(await secret.inputValue(), '');
  for (const field of [client, secret]) {
    assert.match(await field.getAttribute('aria-describedby'), /google-credential-help/);
  }
  await client.fill('  ');
  assert.equal(await button('Save credential changes').isDisabled(), true);
  await secret.fill('fixture-replacement');
  await button('Save credential changes').click();
  await page.waitForFunction(() => document.getElementById('google-client-secret')?.value === '');
  assert.equal(await github.inputValue(), 'fixture-github');
  await notion.fill('fixture-notion');
  await button('Save settings').click();
  await button('Save settings').waitFor({ state: 'detached' });
  assert.equal(await github.inputValue(), '');
  assert.equal(await notion.inputValue(), '');
  assert.deepEqual(writes, [initial, initial, { googleClientSecret: 'fixture-replacement' },
    { githubToken: 'fixture-github', notionToken: 'fixture-notion' }]);
  assert.deepEqual(unexpected, []);
});
