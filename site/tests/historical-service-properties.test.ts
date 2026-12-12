import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { CompositionChild } from '../lib/oron/composition-contracts.ts';

const OWNER = 'fixture-owner';
type FixtureStatement = {
  bind: (...values: SQLInputValue[]) => FixtureStatement;
  first: () => Promise<Record<string, SQLInputValue> | null>;
  all: () => Promise<{ results: Record<string, SQLInputValue>[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

async function recordFixture(t: TestContext) {
  const { env } = await import('cloudflare:workers');
  const settings = env as Record<string, unknown>;
  const previous = { ...settings };
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (!(key in previous)) delete settings[key];
    }
    Object.assign(settings, previous);
    sqlite.close();
  });
  sqlite.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);
    CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)`);
  function prepare(sql: string, values: SQLInputValue[] = []): FixtureStatement {
    return {
      bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
      first: async () => sqlite.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    };
  }
  Object.assign(settings, {
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString('base64'),
    DB: { prepare, batch: async (statements: FixtureStatement[]) => {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    } },
    BUCKET: { put: async () => undefined, delete: async () => undefined },
  });
  return {
    insertSource: (id: string, data: object) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, OWNER, 'source', JSON.stringify(data)),
    ownerSettings: (data: object) => sqlite.prepare('INSERT INTO keys VALUES(?,?,1)').run(`settings:${OWNER}`, JSON.stringify(data)),
  };
}

test('Topic scheduler retry timing is independent of the ordinary scheduler', async t => {
  const { createService, readConfig, TICK_PATH, STUDENT_TOPIC_WATCH_PATH, LIMITS } = await import('../../scheduler-service/index.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'oron-historical-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const clock = Date.parse('2026-11-28T12:00:00Z');
  for (const interval of [15_000, 30_000, 45_000]) {
    const config = { ...readConfig({ NODE_ENV: 'test', ENABLED: 'true', ORON_SITE_URL: 'https://scheduler.example',
      ORON_SCHEDULER_SECRET: 'signature-fixture'.repeat(3), ORON_STUDENT_TOPIC_WATCH_WORKER: 'true' }),
    interval, stateFile: join(directory, `${interval}.json`) };
    const cases = [
      { retryAfter: '75', delay: 75_000 },
      { retryAfter: '1', delay: interval },
      { retryAfter: '9999', delay: LIMITS.backoffMaxMs },
      { retryAfter: new Date(clock + 55_000).toUTCString(), delay: 55_000 },
    ];
    let topicResponse: () => Response = () => Response.json({ ok: true, checked: 0, changes: 0, sent: 0, failed: 0 });
    const service = createService(config, { now: () => clock, log: () => {}, fetchImpl: async input => {
      const path = new URL(String(input)).pathname;
      if (path === TICK_PATH) return Response.json({ ok: true });
      assert.equal(path, STUDENT_TOPIC_WATCH_PATH);
      return topicResponse();
    } });
    await service.start();
    try {
      await service.tickOnce();
      for (const { retryAfter, delay } of cases) {
        let closed = false;
        topicResponse = () => new Response(new ReadableStream({ cancel() { closed = true; } }), { status: 503, headers: { 'Retry-After': retryAfter } });
        await service.studentTopicWatchOnce();
        const health = service.health();
        assert.equal(health.studentTopicWatchNextDelayMs, delay, `${interval}ms interval, Retry-After ${retryAfter}`);
        assert.equal(health.studentTopicWatchLastStatus, 'failed:503');
        assert.equal(closed, true);
        assert.equal(health.lastStatus, 'ok');
        assert.equal(health.nextDelayMs, interval);
      }
      topicResponse = () => Response.json({ ok: true, checked: 1, changes: 0, sent: 0, failed: 0 });
      await service.studentTopicWatchOnce();
      assert.equal(service.health().studentTopicWatchNextDelayMs, interval);
      assert.equal(service.health().studentTopicWatchFailures, 0);
    } finally {
      await service.stop();
    }
  }
});

test('An explicit Calendar duplicate probe ignores unrelated same-day word overlaps', async () => {
  const { findExistingInvite } = await import('../lib/oron/calendar-evidence.ts');
  const start = Date.parse('2026-11-09T12:30:00Z');
  const end = start + 15 * 60_000;
  for (const name of ['Harbour', 'Willow', 'Orchid']) {
    const title = `Private ${name} project review meeting`;
    const event = { id: 'calendar-fixture', status: 'confirmed', summary: title,
      start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(end).toISOString() } };
    const target = { calendarIds: ['primary'], date: '2026-11-09', timeZone: 'Europe/London', title,
      terms: title.split(' '), start, end, uid: null, explicitTitle: true, explicitTime: true };
    const lookup = (entry: typeof event) => findExistingInvite(OWNER, target, {
      token: async () => 'fixture-only', fetcher: async input => {
        assert.equal(new URL(String(input)).origin, 'https://www.googleapis.com');
        return Response.json({ items: [entry] });
      },
    });
    for (const minutes of [30, 60, 120]) {
      const shifted = { ...event, start: { dateTime: new Date(start + minutes * 60_000).toISOString() },
        end: { dateTime: new Date(end + minutes * 60_000).toISOString() } };
      const unrelated = await lookup({ ...shifted, summary: `${name} project hike` });
      assert.equal(unrelated.status, 'none', `${name} at +${minutes}min`);
      assert.equal((await lookup({ ...shifted, summary: `${title} - updated` })).status, 'ambiguous', `${name} variant at +${minutes}min`);
    }
    const exact = await lookup(event);
    assert.equal(exact.status, 'match', title);
    if (exact.status === 'match') assert.equal(exact.event.start, start, title);
  }
});

test('Source freshness alone keeps the index while off-preview content changes revise it', async t => {
  const { insertSource } = await recordFixture(t);
  const { saveSourceDocuments } = await import('../lib/oron/sources.ts');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected provider request during local source save'); });
  const first = Date.parse('2026-12-02T10:00:00Z');
  let now = first;
  t.mock.method(Date, 'now', () => now);
  for (const [index, length] of [16_500, 18_000, 20_000].entries()) {
    const id = `source-fixture-${index}`;
    insertSource(id, { provider: 'gmail', title: 'Fixture Inbox', status: 'ready', accessStatus: 'available', revision: 1 });
    const documents = Array.from({ length: 4 }, (_, offset) => ({ id: `gmail:${index}-${offset}`, title: `Message ${offset}`,
      url: `https://mail.google.com/mail/u/0/#all/${index}-${offset}`, content: 'a'.repeat(length), updatedAt: null,
      metadata: { retrievedAt: new Date(first).toISOString() } }));
    const save = (revision: number, items: typeof documents) => saveSourceDocuments(OWNER, { id, revision }, items, 'Fixture selection', undefined, { automatic: true });
    now = first;
    const initial = await save(1, documents);
    assert.equal(initial.content.length, 60_000, id);
    now += 60_000;
    const later = documents.map(doc => ({ ...doc, metadata: { retrievedAt: new Date(now).toISOString() } }));
    const same = await save(initial.revision, later);
    assert.equal(same.revision, initial.revision, id);
    assert.equal(same.docSyncToken, initial.docSyncToken, id);
    assert.ok(same.syncedAt > initial.syncedAt, id);
    now += 60_000;
    const edited = later.map((doc, offset) => offset < 3 ? doc : { ...doc, content: `${doc.content.slice(0, -1)}b` });
    const changed = await save(same.revision, edited);
    assert.equal(changed.content, initial.content, `${id} edit was beyond the aggregate preview`);
    assert.equal(changed.revision, initial.revision + 1, id);
    assert.notEqual(changed.docSyncToken, initial.docSyncToken, id);
  }
});

test('Telegram source deduplication keeps distinct pages on the venue host', async () => {
  const { renderTelegramVisual } = await import('../lib/oron/format.ts');
  const venue = 'Grey Heron';
  const published = 'https://www.venue.example/branch';
  for (const duplicate of [published, 'https://venue.example/branch/']) {
    for (const [label, source] of [['Menu', 'https://www.venue.example/menu'],
      ['Other branch', 'https://www.venue.example/other-branch'], ['French page', 'https://www.venue.example/branch?lang=fr']]) {
      const reply = { summary: `${venue} has a small menu`, sections: [], followUp: null,
        sources: [{ title: 'Duplicate venue link', url: duplicate }, { title: label, url: source }],
        venueCards: [{ name: venue, website: published }] };
      const visual = renderTelegramVisual(reply, { includeSources: true });
      assert.ok(visual.text.endsWith(`Sources\n${label}`), `${duplicate} and ${source}: ${visual.text}`);
      assert.ok(!visual.text.includes('Duplicate venue link'), duplicate);
      assert.ok(visual.entities.some(entity => entity.type === 'text_link' && entity.url === source), source);
    }
  }
});

test('Combined Notion reads resolve one exact page URL and distinguish distinct pages', async t => {
  const { insertSource, ownerSettings } = await recordFixture(t);
  const { seal } = await import('../lib/oron/store.ts');
  const { defaultCompositionAdapters } = await import('../lib/oron/composition.ts');
  ownerSettings({ notionToken: await seal('notion-fixture-only', OWNER) });
  const fixtures = [
    { id: 'alpha-notes', page: '282ee53894e2805697dee5f26f7e96a1', dashed: '282ee538-94e2-8056-97de-e5f26f7e96a1', title: 'Launch Brief', revision: 3 },
    { id: 'beta-notes', page: '1c7aa0af775a483d8f6f7233d085ab51', dashed: '1c7aa0af-775a-483d-8f6f-7233d085ab51', title: 'Field Notes', revision: 7 },
  ];
  for (const item of fixtures) insertSource(item.id, { provider: 'notion', status: 'ready', accessStatus: 'available', title: item.title, pageId: item.page, revision: item.revision });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.notion.com');
    assert.equal(init?.method ?? 'GET', 'GET');
    calls.push(url.pathname);
    const item = fixtures.find(entry => url.pathname.includes(entry.page) || url.pathname.includes(entry.dashed));
    assert.ok(item, url.pathname);
    if (url.pathname.startsWith('/v1/pages/')) return Response.json({ object: 'page', id: item.dashed, properties: { Name: { type: 'title', title: [{ plain_text: item.title }] } } });
    assert.match(url.pathname, /^\/v1\/blocks\//);
    return Response.json({ results: [{ id: 'procedure', type: 'paragraph', paragraph: { rich_text: [{ plain_text: `Document for ${item.title}` }] } }], has_more: false });
  });
  const adapter = defaultCompositionAdapters(OWNER).notion!;
  const child = (scope: string): CompositionChild => ({
    id: 'fixture-child', owner: OWNER, parentId: 'fixture-parent', parentFence: 1, operation: 'notion.read', lane: 'notion',
    scope, scopeHash: 'fixture-scope', deadlineAt: Date.now() + 60_000, idempotencyKey: 'fixture-idempotency', dependsOn: [],
    status: 'running', invocations: 0, invocationCost: 1, writeOperations: 0, evidence: [], sourceRevisions: [], receiptRefs: [],
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  const urls = fixtures.map(item => `https://www.notion.so/${item.page}`);
  for (const [index, item] of fixtures.entries()) {
    const url = urls[index];
    for (const scope of [`Read my Notion page ${url}`, `Read my Notion page ${url}, and use ${url}.`]) {
      calls.length = 0;
      const result = await adapter(child(scope)).catch(error => assert.fail(`${scope}: ${String(error)}`));
      assert.equal(result.documents?.[0]?.content, `Document for ${item.title}`, scope);
      assert.deepEqual(result.sourceRevisions, [{ id: item.id, revision: item.revision }], scope);
      assert.equal(calls.length, 2, scope);
    }
  }
  calls.length = 0;
  const ambiguous = `Read my Notion page ${urls[0]} and ${urls[1]}`;
  await assert.rejects(adapter(child(ambiguous)));
  assert.deepEqual(calls, []);
});
