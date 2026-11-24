import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { ProjectPage } from '../lib/oron/project-pages';
import type { WebResearch } from '../lib/oron/web-research';

const env: Record<string, unknown> = { OPENAI_API_KEY: 'fixture-key', SITE_OWNER_PRIVATE: 'true' };
const login = { userId: 'owner' as string | null };
Object.assign(globalThis, { oronProjectTestEnv: env, oronProjectTestLogin: login });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-project-test:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-project-test:identity', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[a-z0-9]+$/i.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-project-test:env') return { format: 'module', source: 'export const env=globalThis.oronProjectTestEnv; export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-project-test:identity') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.oronProjectTestLogin.userId?{userId:globalThis.oronProjectTestLogin.userId}:null;', shortCircuit: true };
    return next(url, context);
  },
});
const { GET, PATCH, POST } = await import('../app/api/[...path]/route.ts');
const { projectPages } = await import('../lib/oron/project-pages.ts');

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_nice_vertigo.sql', import.meta.url), 'utf8'));
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const database = { prepare } as unknown as D1Database;
  env.DB = database;
  login.userId = 'owner';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unexpected network call'); };
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  return database;
}

const fields = { title: 'Private title', criteria: 'Private eligibility details', notes: 'Private notes', query: 'Civilian robotics placements in the UK' };

function http(method: 'GET' | 'POST' | 'PATCH', path = '', body?: unknown, origin = 'https://oron.test') {
  const request = new Request(`https://oron.test/api/project-pages${path}`, {
    method, headers: { 'Content-Type': 'application/json', Origin: origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { GET, POST, PATCH }[method](request);
}

function providerResponse(url: string, output: string) {
  return Response.json({ output: [
    { type: 'web_search_call', action: { sources: [{ url }] } },
    { type: 'message', content: [{ type: 'output_text', text: output, annotations: [{ type: 'url_citation', title: 'Source', url, start_index: 0, end_index: output.length }] }] },
  ] });
}

async function createdPage(): Promise<ProjectPage> {
  const response = await http('POST', '', fields);
  assert.equal(response.status, 201);
  return (await response.json() as { page: ProjectPage }).page;
}

test('project API creates, edits, reloads and restricts access to the owner', async t => {
  fixture(t);
  login.userId = null;
  assert.equal((await http('GET')).status, 401);
  login.userId = 'owner';
  assert.equal((await http('POST', '', fields, 'https://other.test')).status, 403);
  assert.equal((await http('POST', '', { ...fields, title: ' ' })).status, 400);
  assert.equal((await http('POST', '', { ...fields, query: 'x'.repeat(1001) })).status, 400);
  const page = await createdPage();
  const edit = await http('PATCH', `/${page.id}`, { ...fields, notes: 'Edited', revision: page.revision });
  assert.equal(edit.status, 200);
  const saved = (await edit.json() as { page: ProjectPage }).page;
  assert.equal(saved.revision, 2);
  assert.equal(saved.createdAt, page.createdAt);
  const staleEdit = await http('PATCH', `/${page.id}`, { ...fields, revision: page.revision });
  assert.equal(staleEdit.status, 409);
  const list = await http('GET');
  assert.equal(list.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual((await list.json() as { pages: ProjectPage[] }).pages, [saved]);
  login.userId = 'another-user';
  assert.equal((await http('GET')).status, 403);
});

test('refresh sends only the public query, retains two cited reports, and recovers from provider errors', async t => {
  fixture(t);
  const page = await createdPage();
  let calls = 0;
  globalThis.fetch = async (destination, init) => {
    assert.equal(destination, 'https://api.openai.com/v1/responses');
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.input, fields.query);
    assert.doesNotMatch(String(init?.body), /Private title|Private eligibility details|Private notes|First report/);
    calls += 1;
    if (calls === 1) return providerResponse('https://example.com/first', 'First report');
    if (calls === 2) return Response.json({ error: 'fixture upstream failure' }, { status: 503 });
    if (calls === 3) return Response.json({ output: [] });
    return providerResponse('https://example.com/second', 'Second report');
  };
  const refresh = (revision: number) => http('POST', `/${page.id}/refresh`, { revision });
  const first = await refresh(page.revision);
  assert.equal(first.status, 200);
  const firstPage = (await first.json() as { page: ProjectPage }).page;
  assert.equal(firstPage.report?.sources[0].url, 'https://example.com/first');
  assert.equal((await refresh(firstPage.revision)).status, 502);
  assert.equal((await refresh(firstPage.revision)).status, 422);
  assert.deepEqual((await (await http('GET')).json() as { pages: ProjectPage[] }).pages, [firstPage]);
  const second = await refresh(firstPage.revision);
  assert.equal(second.status, 200);
  const secondPage = (await second.json() as { page: ProjectPage }).page;
  assert.deepEqual(secondPage.previousReport, firstPage.report);
  assert.equal(secondPage.report?.sources[0].url, 'https://example.com/second');
  assert.equal((await refresh(firstPage.revision)).status, 409);
  assert.equal(calls, 4);
});

test('a refresh finishing after an edit cannot write outdated research or cross an ownership boundary', async t => {
  const database = fixture(t);
  const research = Promise.withResolvers<WebResearch>();
  const started = Promise.withResolvers<void>();
  const store = projectPages(database, () => { started.resolve(); return research.promise; });
  const page = await store.create('owner', fields);
  assert.deepEqual(await store.list('other'), []);
  await assert.rejects(store.refresh('other', page.id, { revision: 1 }), { status: 404 });
  const pending = store.refresh('owner', page.id, { revision: page.revision });
  await started.promise;
  const edited = await store.edit('owner', page.id, { ...fields, query: 'Another query', revision: page.revision });
  research.resolve({ content: 'Old query result', urls: [], citations: [{ title: 'Source', url: 'https://example.com/' }], retrievedAt: new Date().toISOString() });
  await assert.rejects(pending, { status: 409 });
  assert.deepEqual((await store.list('owner')).map(item => [item.revision, item.query, item.report]), [[edited.revision, 'Another query', undefined]]);
});

test('project research exports a reviewable wiki draft once without copying private fields', async t => {
  const database = fixture(t);
  const page = await createdPage();
  const archive = (revision: number) => http('POST', `/${page.id}/wiki`, { revision });
  assert.equal((await archive(page.revision)).status, 409);
  globalThis.fetch = async () => providerResponse('https://example.com/listing', 'A cited public opportunity.');
  const refreshed = await http('POST', `/${page.id}/refresh`, { revision: page.revision });
  assert.equal(refreshed.status, 200);
  const { page: current } = await refreshed.json() as { page: ProjectPage };
  assert.equal((await archive(page.revision)).status, 409);
  const receipts = await Promise.all([archive(current.revision), archive(current.revision)]);
  assert.deepEqual(receipts.map(response => response.status).sort(), [200, 201]);
  const notes = await Promise.all(receipts.map(async response => await response.json() as { noteId: string; created: boolean }));
  assert.equal(notes[0].noteId, notes[1].noteId);
  const noteId = notes[0].noteId;
  const readNote = async () => {
    const row = await database.prepare("SELECT data FROM records WHERE owner=? AND id=? AND kind='wiki-page'").bind('owner', noteId).first<{ data: string }>();
    assert.ok(row);
    return JSON.parse(row.data) as { content: string; reviewed: boolean; sourceIds: string[] };
  };
  const note = await readNote();
  assert.equal(note.reviewed, false);
  assert.deepEqual(note.sourceIds, []);
  assert.match(note.content, /A cited public opportunity/);
  assert.match(note.content, /https:\/\/example\.com\/listing/);
  assert.doesNotMatch(note.content, /Private eligibility details|Private notes/);
  await database.prepare("UPDATE records SET data=json_set(data,'$.content','Owner-edited') WHERE owner=? AND id=? AND kind='wiki-page'").bind('owner', noteId).run();
  assert.equal((await archive(current.revision)).status, 200);
  assert.equal((await readNote()).content, 'Owner-edited');
  await database.prepare("DELETE FROM records WHERE owner=? AND id=? AND kind='wiki-page'").bind('owner', noteId).run();
  await database.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'forget-tombstone',?,0,0)")
    .bind('fence', 'owner', JSON.stringify({ targetKind: 'wiki-page', targetId: noteId })).run();
  assert.equal((await archive(current.revision)).status, 409);
});

const planRows = [
  { project: 'Private telemetry dashboard rebuild', roles: 'Private platform engineer role' },
  { project: 'Private retrieval benchmark', roles: 'Private applied research role' },
];

test('project plan rows are bounded, owner-private, and kept by saves that omit them', async t => {
  const database = fixture(t);
  const store = projectPages(database, async () => { throw new Error('Unexpected research'); });
  const rejected = [
    'rows', null, {}, [null], ['row'], [[]], [{ project: 7, roles: '' }], [{ project: 'Named', roles: 7 }],
    [{ project: ' ', roles: 'Role without a project' }], [{ roles: 'Role without a project' }],
    [{ project: 'x'.repeat(161), roles: '' }], [{ project: 'Named', roles: 'x'.repeat(241) }],
    Array.from({ length: 13 }, (_, index) => ({ project: `Project ${index}`, roles: '' })),
  ];
  for (const plan of rejected) assert.equal((await http('POST', '', { ...fields, plan })).status, 400, JSON.stringify(plan));
  assert.deepEqual(await store.list('owner'), []);

  const legacy = await createdPage();
  assert.equal('plan' in legacy, false);
  const stored = async (id: string) => JSON.parse((await database.prepare('SELECT data FROM records WHERE owner=? AND id=?').bind('owner', id).first<{ data: string }>())!.data) as ProjectPage;
  assert.equal('plan' in await stored(legacy.id), false);

  const full = Array.from({ length: 12 }, (_, index) => ({ project: index ? `Project ${index}` : `  ${'p'.repeat(157)} `, roles: index ? '' : 'r'.repeat(240), extra: 'dropped' }));
  const created = await http('POST', '', { ...fields, plan: full });
  assert.equal(created.status, 201);
  const page = (await created.json() as { page: ProjectPage }).page;
  assert.equal(page.plan?.length, 12);
  assert.deepEqual(page.plan?.[0], { project: 'p'.repeat(157), roles: 'r'.repeat(240) });
  assert.deepEqual(page.plan?.[1], { project: 'Project 1', roles: '' });

  // A legacy record gains rows through the existing edit request.
  const added = await http('PATCH', `/${legacy.id}`, { ...fields, plan: planRows, revision: legacy.revision });
  assert.equal(added.status, 200);
  const planned = (await added.json() as { page: ProjectPage }).page;
  assert.deepEqual(planned.plan, planRows);
  assert.equal(planned.revision, 2);

  // An existing client that does not know the field keeps the rows.
  const omitted = await http('PATCH', `/${legacy.id}`, { ...fields, notes: 'Edited by an older client', revision: planned.revision });
  assert.equal(omitted.status, 200);
  const kept = (await omitted.json() as { page: ProjectPage }).page;
  assert.deepEqual(kept.plan, planRows);
  assert.equal(kept.notes, 'Edited by an older client');

  // Rejected and stale saves change nothing.
  for (const plan of rejected) assert.equal((await http('PATCH', `/${legacy.id}`, { ...fields, plan, revision: kept.revision })).status, 400, JSON.stringify(plan));
  assert.equal((await http('PATCH', `/${legacy.id}`, { ...fields, plan: [], revision: planned.revision })).status, 409);
  assert.deepEqual(await stored(legacy.id), { title: kept.title, criteria: kept.criteria, notes: kept.notes, query: kept.query, revision: kept.revision, plan: planRows });

  // Another owner can neither read nor change the rows.
  assert.deepEqual(await store.list('other'), []);
  await assert.rejects(store.edit('other', legacy.id, { ...fields, plan: [], revision: kept.revision }), { status: 404 });
  login.userId = 'another-user';
  assert.equal((await http('GET')).status, 403);
  assert.equal((await http('PATCH', `/${legacy.id}`, { ...fields, plan: [], revision: kept.revision })).status, 403);
  login.userId = 'owner';
  assert.deepEqual((await stored(legacy.id)).plan, planRows);

  // An explicit empty list clears the plan and the record returns to the legacy shape.
  const cleared = await http('PATCH', `/${legacy.id}`, { ...fields, plan: [], revision: kept.revision });
  assert.equal(cleared.status, 200);
  assert.equal('plan' in (await cleared.json() as { page: ProjectPage }).page, false);
  assert.equal('plan' in await stored(legacy.id), false);
  const list = (await (await http('GET')).json() as { pages: ProjectPage[] }).pages;
  assert.deepEqual(list.map(item => item.plan?.length ?? 0).sort(), [0, 12]);
});

test('project plan rows survive research refresh and never reach research or the wiki draft', async t => {
  const database = fixture(t);
  const created = await http('POST', '', { ...fields, plan: planRows });
  assert.equal(created.status, 201);
  const page = (await created.json() as { page: ProjectPage }).page;
  const bodies: string[] = [];
  let calls = 0;
  globalThis.fetch = async (destination, init) => {
    assert.equal(destination, 'https://api.openai.com/v1/responses');
    bodies.push(String(init?.body));
    calls += 1;
    if (calls === 2) return Response.json({ error: 'fixture upstream failure' }, { status: 503 });
    return providerResponse(`https://example.com/${calls}`, `Report ${calls}`);
  };
  const refresh = (revision: number) => http('POST', `/${page.id}/refresh`, { revision });
  const first = (await (await refresh(page.revision)).json() as { page: ProjectPage }).page;
  assert.deepEqual(first.plan, planRows);
  assert.equal((await refresh(first.revision)).status, 502);
  const second = (await (await refresh(first.revision)).json() as { page: ProjectPage }).page;
  assert.deepEqual(second.plan, planRows);
  assert.deepEqual(second.previousReport, first.report);
  assert.equal(calls, 3);
  for (const body of bodies) assert.doesNotMatch(body, /Private telemetry|Private platform|Private retrieval|Private applied/);

  // Editing the plan keeps both reports; refreshing after an older client's edit keeps the plan.
  const edited = (await (await http('PATCH', `/${page.id}`, { ...fields, plan: [planRows[1]], revision: second.revision })).json() as { page: ProjectPage }).page;
  assert.deepEqual([edited.plan, edited.report, edited.previousReport], [[planRows[1]], second.report, second.previousReport]);
  const older = (await (await http('PATCH', `/${page.id}`, { ...fields, revision: edited.revision })).json() as { page: ProjectPage }).page;
  const third = (await (await refresh(older.revision)).json() as { page: ProjectPage }).page;
  assert.deepEqual(third.plan, [planRows[1]]);

  const wiki = await http('POST', `/${page.id}/wiki`, { revision: third.revision });
  assert.equal(wiki.status, 201);
  const { results } = await database.prepare("SELECT data FROM records WHERE owner=? AND kind<>'project-page'").bind('owner').all<{ data: string }>();
  assert.ok(results.length > 0);
  for (const row of results) assert.doesNotMatch(row.data, /Private telemetry|Private platform|Private retrieval|Private applied/);
  assert.deepEqual((await (await http('GET')).json() as { pages: ProjectPage[] }).pages[0].plan, [planRows[1]]);
});
