import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { DraftField } from '../lib/oron/policy.ts';

const env: Record<string, unknown> = { SITE_OWNER_PRIVATE: 'true' };
const login = { userId: 'owner' as string | null };
Object.assign(globalThis, { oronFormHandoffEnv: env, oronFormHandoffLogin: login });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-form-fixture:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-form-fixture:identity', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[a-z0-9]+$/i.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-form-fixture:env') return { format: 'module', source: 'export const env=globalThis.oronFormHandoffEnv; export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-form-fixture:identity') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.oronFormHandoffLogin.userId?{userId:globalThis.oronFormHandoffLogin.userId}:null;', shortCircuit: true };
    return next(url, context);
  },
});

const { POST } = await import('../app/api/[...path]/route.ts');
const { formsStore } = await import('../lib/oron/forms.ts');
const { list } = await import('../lib/oron/store.ts');

type FixtureStatement = {
  bind: (...values: SQLInputValue[]) => FixtureStatement;
  first: () => Promise<Record<string, SQLInputValue> | null>;
  all: () => Promise<{ results: Record<string, SQLInputValue>[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_nice_vertigo.sql', import.meta.url), 'utf8'));
  const prepare = (sql: string, values: SQLInputValue[] = []): FixtureStatement => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const database = {
    prepare,
    batch: async (statements: FixtureStatement[]) => {
      sqlite.exec('BEGIN');
      try {
        const rows = [];
        for (const statement of statements) rows.push(await statement.run());
        sqlite.exec('COMMIT');
        return rows;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
  env.DB = database;
  login.userId = 'owner';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Manual form handoff must not use the network.'); };
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  return { sqlite, forms: formsStore(database) };
}

const origin = 'https://oron.example';
const externalUrl = 'https://application.example/review?application=fixture';
const started: DraftField[] = [
  { label: 'Name', value: 'Alex Example' },
  { label: 'Work history city', value: '' },
  { label: 'Personal statement', value: '' },
];
const withCity: DraftField[] = started.map((field, index) => index === 1 ? { ...field, value: 'London' } : field);

type Saved = { id: string; updatedAt: number; createdAt: number; status: string; fields: DraftField[]; url: string; capability?: string; approval?: unknown };

function post(path: string, body: unknown, requestOrigin = origin) {
  return POST(new Request(`${origin}/api/drafts${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
    body: JSON.stringify(body),
  }));
}

async function create(fields = started, url = externalUrl) {
  const response = await post('', { title: 'Fixture application', url, fields });
  assert.equal(response.status, 200);
  return await response.json() as Saved;
}

test('an external draft saves incomplete answers, resumes from storage and hands off without a receipt', async t => {
  const { sqlite } = fixture(t);
  const draft = await create();
  const partialResponse = await post(`/${draft.id}/save-progress`, { fields: withCity, updatedAt: draft.updatedAt });
  assert.equal(partialResponse.status, 200);
  const partial = await partialResponse.json() as Saved;
  assert.equal(partial.id, draft.id);
  assert.equal(partial.status, 'draft');
  assert.equal(partial.createdAt, draft.createdAt);
  assert.ok(partial.updatedAt > draft.updatedAt);
  assert.deepEqual((await list('owner', 'draft'))[0].fields, withCity);
  const completed = withCity.map((field, index) => index === 2 ? { ...field, value: 'First line.\nSecond line.' } : field);
  const approvalResponse = await post(`/${draft.id}/approve`, { fields: completed, updatedAt: partial.updatedAt });
  assert.equal(approvalResponse.status, 200);
  const approval = await approvalResponse.json() as Saved;
  assert.equal(approval.url, externalUrl);
  assert.equal(approval.status, 'ready_to_use');
  assert.equal(approval.capability, 'manual-handoff');
  assert.equal(approval.approval, null);
  assert.deepEqual(approval.fields, completed);
  assert.equal((await post(`/${draft.id}/save-progress`, { fields: withCity, updatedAt: approval.updatedAt })).status, 409);
  assert.equal((await post(`/${draft.id}/execute`, { updatedAt: approval.updatedAt })).status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='form-receipt'").get()?.count, 0);
});

test('parallel edits have one winner and a stale browser cannot approve or replace that revision', async t => {
  fixture(t);
  const draft = await create();
  const path = `/${draft.id}/save-progress`;
  const alternative = withCity.map((field, index) => index === 1 ? { ...field, value: 'Manchester' } : field);
  const outcomes = await Promise.all([withCity, alternative].map(fields => post(path, { fields, updatedAt: draft.updatedAt })));
  assert.deepEqual(outcomes.map(response => response.status).sort(), [200, 409]);
  const winning = await outcomes.find(response => response.ok)!.json() as Saved;
  assert.equal((await post(`/${draft.id}/approve`, { fields: started, updatedAt: draft.updatedAt })).status, 409);
  assert.equal((await post(path, { fields: withCity })).status, 400);
  assert.equal((await post(path, { fields: [...withCity].reverse(), updatedAt: winning.updatedAt })).status, 400);
  assert.deepEqual((await list('owner', 'draft'))[0].fields, winning.fields);
});

test('manual progress is owner-only, same-origin, and fails closed when profile facts changed', async t => {
  const { forms, sqlite } = fixture(t);
  const draft = await create();
  const path = `/${draft.id}/save-progress`;
  const changes = { fields: withCity, updatedAt: draft.updatedAt };
  assert.equal((await post(path, changes, 'https://other.example')).status, 403);
  login.userId = null;
  assert.equal((await post(path, changes)).status, 401);
  login.userId = 'another-owner';
  assert.equal((await post(path, changes)).status, 403);
  login.userId = 'owner';
  sqlite.prepare("INSERT INTO records VALUES ('profile','owner','memory','{}',1,1)").run();
  const profileDraft = await forms.saveDraft('owner', {
    title: draft.id, url: externalUrl, fields: started,
    memoryIds: ['profile'], memoryRevisions: [{ id: 'profile', updatedAt: 1 }],
  });
  sqlite.prepare("UPDATE records SET updated_at=2 WHERE id='profile'").run();
  assert.equal((await post(`/${profileDraft.id}/save-progress`, { fields: withCity, updatedAt: profileDraft.updatedAt })).status, 409);
  assert.deepEqual((await list('owner', 'draft')).find(item => item.id === profileDraft.id)?.fields, started);
});

test('pilot requires review of the current version and cannot reuse a consumed approval', async t => {
  fixture(t);
  const pilotFields = [{ label: 'Name', value: 'Alex' }, { label: 'Email', value: 'alex@example.test' }, { label: 'Message', value: 'Fixture only' }];
  const draft = await create(pilotFields, `${origin}/api/forms/pilot`);
  const path = `/${draft.id}`;
  assert.equal((await post(`${path}/save-progress`, { fields: pilotFields, updatedAt: draft.updatedAt })).status, 409);
  const first = await (await post(`${path}/approve`, { fields: pilotFields, updatedAt: draft.updatedAt })).json() as Saved;
  const newFields = pilotFields.map((field, index) => index === 2 ? { ...field, value: 'Updated fixture' } : field);
  const second = await (await post(`${path}/approve`, { fields: newFields, updatedAt: first.updatedAt })).json() as Saved;
  assert.ok(second.updatedAt > first.updatedAt);
  assert.equal((await post(`${path}/execute`, { updatedAt: first.updatedAt })).status, 409);
  const response = await post(`${path}/execute`, { updatedAt: second.updatedAt });
  assert.equal(response.status, 200);
  const body = await response.json() as { status: string; receipt: { fields: DraftField[] } };
  assert.equal(body.status, 'received');
  assert.deepEqual(body.receipt.fields, newFields);
  const latest = (await list('owner', 'draft'))[0];
  assert.equal((await post(`${path}/approve`, { fields: newFields, updatedAt: latest.updatedAt })).status, 409);
});

test('the local HTTP preview can approve a credential-free HTTPS manual handoff', async t => {
  fixture(t);
  const draft = await create();
  const preview = 'http://127.0.0.1:4180';
  const response = await POST(new Request(`${preview}/api/drafts/${draft.id}/approve`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: preview },
    body: JSON.stringify({ fields: started, updatedAt: draft.updatedAt }),
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json() as Saved).capability, 'manual-handoff');
});
