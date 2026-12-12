import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ActionCapabilities } from '../lib/oron/action-types.ts';

const environment = { TOKEN_ENCRYPTION_KEY: btoa('A'.repeat(32)), DB: {} };
const identity = { user: { userId: 'owner' } };
Object.assign(globalThis, { __oronActionCapabilitiesEnv: environment, __oronActionCapabilitiesIdentity: identity });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-capabilities:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-capabilities:identity', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-capabilities:env') {
      return { format: 'module', source: 'export const env = globalThis.__oronActionCapabilitiesEnv; export const waitUntil = work => { void work; };', shortCircuit: true };
    }
    if (url === 'oron-capabilities:identity') {
      return { format: 'module', source: 'export const getChatGPTUser = async () => globalThis.__oronActionCapabilitiesIdentity.user;', shortCircuit: true };
    }
    return next(url, context);
  },
});

const { GET } = await import('../app/api/[...path]/route.ts');
const { seal } = await import('../lib/oron/store.ts');
const calendarScope = 'https://www.googleapis.com/auth/calendar.events';
type ActionsResponse = { capabilities: ActionCapabilities; actions: unknown[] };

async function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE records(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, data TEXT, created_at INTEGER, updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER); INSERT INTO keys VALUES('owner','owner',1)");
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('owner-action', 'owner', 'action', JSON.stringify({
    status: 'succeeded', revision: 3, receipt: { verified: true, externalId: 'saved-fixture-id' },
  }), 1, 2);
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('other-action', 'other', 'action', '{}', 1, 2);
  function prepare(sql: string, bindings: SQLInputValue[] = []) {
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => sqlite.prepare(sql).get(...bindings),
      all: async () => ({ results: sqlite.prepare(sql).all(...bindings) }),
      run: async () => assert.fail('The fresh-token actions listing must not write to storage'),
    };
  }
  environment.DB = { prepare };
  const googleAccessToken = await seal('calendar-fixture-token', 'owner');
  const notionToken = await seal('notion-fixture-token', 'owner');
  const configure = (google: 'connected' | 'without scope' | 'disconnected', notion: boolean) => {
    sqlite.prepare("INSERT OR REPLACE INTO keys VALUES('settings:owner',?,1)").run(JSON.stringify({
      ...(google !== 'disconnected' ? { googleAccessToken, googleExpires: Date.now() + 3_600_000 } : {}),
      googleScopes: google === 'connected' ? [calendarScope] : [],
      ...(notion ? { notionToken } : {}),
    }));
  };
  type Provider = 'calendar' | 'notion';
  const calls: Provider[] = [];
  let provider: (kind: Provider) => Promise<Response>;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    assert.equal(init?.method ?? 'GET', 'GET');
    const authorization = new Headers(init?.headers).get('Authorization');
    if (url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1') {
      calls.push('calendar');
      assert.equal(authorization, 'Bearer calendar-fixture-token');
      return provider('calendar');
    }
    if (url === 'https://api.notion.com/v1/users/me') {
      calls.push('notion');
      assert.equal(authorization, 'Bearer notion-fixture-token');
      return provider('notion');
    }
    assert.fail('Unexpected provider URL ' + url);
  });
  return {
    calls, configure,
    setProvider: (probe: typeof provider) => { provider = probe; },
    request: () => GET(new Request('https://oron.test/api/actions')),
  };
}

test('a reviewed actions listing starts both provider probes before either responds', async t => {
  const fixtureState = await fixture(t);
  fixtureState.configure('connected', true);
  const bothStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fixtureState.setProvider(async () => {
    if (fixtureState.calls.length === 2) bothStarted.resolve();
    await release.promise;
    return new Response('{}');
  });
  const response = fixtureState.request();
  const timer = new AbortController();
  const overlapped = await Promise.race([
    bothStarted.promise.then(() => true),
    wait(1500, false, { signal: timer.signal }),
  ]);
  timer.abort();
  release.resolve();
  const body = await (await response).json() as ActionsResponse;
  assert.equal(overlapped, true, 'each probe must start while the other is still pending');
  assert.equal(body.capabilities.calendar.available, true);
  assert.equal(body.capabilities.notion.available, true);
});

test('provider failures and missing grants stay independent and saved proof is unchanged', async t => {
  const fixtureState = await fixture(t);
  for (const google of ['connected', 'without scope', 'disconnected'] as const)
    for (const notion of [false, true])
      for (const calendarResult of ['ok', 'refused', 'unreachable'] as const)
        for (const notionResult of ['ok', 'refused', 'unreachable'] as const) {
          fixtureState.configure(google, notion);
          fixtureState.calls.length = 0;
          fixtureState.setProvider(async provider => {
            const result = provider === 'calendar' ? calendarResult : notionResult;
            if (result === 'unreachable') throw new Error('fixture network error');
            return new Response('{}', { status: result === 'ok' ? 200 : 403 });
          });
          const response = await fixtureState.request();
          assert.equal(response.status, 200);
          const body = await response.json() as ActionsResponse;
          const hasCalendar = google === 'connected' && calendarResult === 'ok';
          const hasNotion = notion && notionResult === 'ok';
          assert.deepEqual(body.capabilities.calendar, hasCalendar ? { available: true } : { available: false, reason:
            google === 'disconnected' ? 'Connect Google in Settings.' :
            google === 'without scope' ? 'Enable Google calendar editing permission before approving this action.' :
            'Google access could not be verified. Reconnect Google and try again.',
          });
          assert.deepEqual(body.capabilities.notion, hasNotion ? { available: true } : { available: false, reason:
            notion ? 'The Notion connection could not be verified. Reconnect Notion and try again.' :
            'Connect Notion in Settings and share the target page with the integration.',
          });
          assert.deepEqual(body.actions, [{
            id: 'owner-action', createdAt: 1, updatedAt: 2, status: 'succeeded', revision: 3,
            receipt: { verified: true, externalId: 'saved-fixture-id' },
          }]);
          assert.deepEqual(fixtureState.calls.sort(), [
            ...(google === 'connected' ? ['calendar'] : []),
            ...(notion ? ['notion'] : []),
          ]);
        }
  identity.user.userId = 'other';
  try {
    fixtureState.calls.length = 0;
    assert.equal((await fixtureState.request()).status, 403);
    assert.deepEqual(fixtureState.calls, []);
  } finally {
    identity.user.userId = 'owner';
  }
});

test('report fixed-delay reviewed actions listing latency', { skip: process.env.ORON_BENCH_CAPABILITIES !== '1' }, async t => {
  const fixtureState = await fixture(t);
  fixtureState.configure('connected', true);
  fixtureState.setProvider(async provider => {
    await wait(provider === 'calendar' ? 100 : 125);
    return new Response('{}');
  });
  await fixtureState.request();
  const elapsed: number[] = [];
  for (let sample = 0; sample < 9; sample++) {
    const before = performance.now();
    const response = await fixtureState.request();
    assert.equal(response.status, 200);
    elapsed.push(performance.now() - before);
  }
  elapsed.sort((a, b) => a - b);
  t.diagnostic(`fixed delays 100/125 ms, 9 samples, p50 ${elapsed[4].toFixed(1)} ms, p95 ${elapsed[8].toFixed(1)} ms`);
});
