import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { WikiPage } from '../lib/oron/wiki';
import type { VaultFile } from '../lib/oron/vault';

const env: { SITE_OWNER_PRIVATE: string; DB?: D1Database } = { SITE_OWNER_PRIVATE: 'true' };
const login: { userId: string | null } = { userId: 'owner' };
Object.assign(globalThis, { oronPaperEnv: env, oronPaperLogin: login });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-paper:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-paper:identity', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('./') && !/\.[a-z0-9]+$/i.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-paper:env') return { format: 'module', source: 'export const env=globalThis.oronPaperEnv; export const waitUntil=()=>{};', shortCircuit: true };
    if (url === 'oron-paper:identity') return { format: 'module', source: 'export const getChatGPTUser=async()=>globalThis.oronPaperLogin.userId?{userId:globalThis.oronPaperLogin.userId}:null;', shortCircuit: true };
    return next(url, context);
  },
});
const { GET, POST } = await import('../app/api/[...path]/route.ts');
const { lookupResearchPaper, researchPaperReference, saveResearchPaper } = await import('../lib/oron/research-paper.ts');

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_nice_vertigo.sql', import.meta.url), 'utf8'));
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ results: [], meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
    execute() {
      const statement = sqlite.prepare(sql);
      if (statement.columns().length) return { results: statement.all(...values), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(statement.run(...values).changes) } };
    },
  });
  const database = {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      sqlite.exec('BEGIN');
      try { const results = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  } as unknown as D1Database;
  env.DB = database;
  login.userId = 'owner';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unexpected external request'); };
  t.after(() => { sqlite.close(); globalThis.fetch = originalFetch; });
  return { sqlite, database };
}

function http(method: 'POST' | 'GET', pathname: string, body?: unknown, origin = 'https://oron.test') {
  const request = new Request(`https://oron.test/api/wiki${pathname}`, {
    method, headers: { 'Content-Type': 'application/json', Origin: origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { GET, POST }[method](request);
}

function arxivPage(id = '2410.12345', response?: ResponseInit) {
  const html = `<html><head><meta name="citation_arxiv_id" content="${id}"><meta name="citation_title" content="Field Tests &amp; a Paper"><meta name="citation_author" content="Researcher, A."></head><body>Not citation metadata</body></html>`;
  return new Response(html, response ?? { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
}

const abs = 'https://arxiv.org/abs/2410.12345';
const pdf = 'https://www.arxiv.org/pdf/2410.12345v2.pdf?download=1#page=5';

test('normalizes arXiv aliases and keeps an explicit citation version', () => {
  assert.deepEqual(researchPaperReference(pdf), { id: '2410.12345', url: `${abs}v2` });
  assert.deepEqual(researchPaperReference('https://arxiv.org/html/2410.12345v2'), { id: '2410.12345', url: `${abs}v2` });
  assert.deepEqual(researchPaperReference('https://arxiv.org/pdf/math.GT/0309136v4.pdf'), { id: 'math/0309136', url: 'https://arxiv.org/abs/math/0309136v4' });
  for (const url of ['http://arxiv.org/abs/2410.12345', 'https://arxiv.org@evil.test/abs/2410.12345', 'https://arxiv.org.evil.test/abs/2410.12345', 'https://arxiv.org:1000/abs/2410.12345', 'https://arxiv.org/abs/2410.12345.pdf', 'https://arxiv.org/list/2410.12345', 'https://arxiv.org/abs/2418.12345', `${abs}v0`, null]) {
    assert.throws(() => researchPaperReference(url), { status: 400 });
  }
});

test('looks up only public citation metadata and refuses unverified or redirected responses', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (url, options) => {
    calls += 1;
    assert.equal(url, `${abs}v2`);
    assert.equal(options?.redirect, 'manual');
    assert.ok(options.signal);
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    assert.equal(new Headers(options.headers).has('Cookie'), false);
    return arxivPage();
  };
  assert.deepEqual(await lookupResearchPaper(pdf, undefined, fetcher), {
    id: '2410.12345', url: `${abs}v2`, title: 'Field Tests & a Paper', authors: ['Researcher, A.'],
  });
  await assert.rejects(lookupResearchPaper('https://other.test/abs/2410.12345', undefined, fetcher), { status: 400 });
  assert.equal(calls, 1);
  await assert.rejects(lookupResearchPaper(abs, undefined, async () => arxivPage('2501.54321')), { status: 422 });
  await assert.rejects(lookupResearchPaper(abs, undefined, async () => new Response('', { status: 302, headers: { Location: 'https://other.test/' } })), { status: 502 });
  await assert.rejects(lookupResearchPaper(abs, undefined, async () => new Response('', { status: 404 })), { status: 404 });
  await assert.rejects(lookupResearchPaper(abs, undefined, async () => arxivPage('2410.12345', { headers: { 'Content-Type': 'text/html', 'Content-Length': '250001' } })), { status: 502 });
});

test('authenticates capture, preserves an existing Wiki note and exports the reviewed citation', async t => {
  fixture(t);
  login.userId = null;
  assert.equal((await http('POST', '/papers', { url: abs })).status, 401);
  login.userId = 'owner';
  assert.equal((await http('POST', '/papers', { url: abs }, 'https://cross-origin.test')).status, 403);
  let outbound = 0;
  globalThis.fetch = async input => { outbound += 1; assert.equal(input, `${abs}v2`); return arxivPage(); };
  const lookup = await http('POST', '/papers/lookup', { url: pdf, notes: 'These stay private' });
  assert.equal(lookup.status, 200, await lookup.clone().text());
  assert.equal((await lookup.json() as { paper: { title: string } }).paper.title, 'Field Tests & a Paper');
  const saved = await http('POST', '/papers', { url: pdf, title: 'Editable paper title', notes: 'Reading note kept.' });
  assert.equal(saved.status, 201, await saved.clone().text());
  const first = await saved.json() as { id: string; status: string; pages: WikiPage[] };
  assert.equal(first.status, 'created');
  assert.equal(first.pages[0].reviewed, true);
  const duplicate = await http('POST', '/papers', { url: abs, title: 'New title', notes: 'Would overwrite' });
  assert.equal(duplicate.status, 200);
  const repeat = await duplicate.json() as { id: string; status: string; pages: WikiPage[] };
  assert.equal(repeat.status, 'existing');
  assert.equal(repeat.id, first.id);
  assert.deepEqual(repeat.pages, first.pages);
  assert.equal(outbound, 1);
  const vault = await http('GET', '/vault');
  assert.equal(vault.status, 200);
  const files = (await vault.json() as { files: VaultFile[] }).files;
  assert.equal(files.length, 1);
  assert.equal(files[0].path, `pages/${first.id}.md`);
  assert.match(files[0].content, /title: "Editable paper title"\n/);
  assert.match(files[0].content, /reviewed: true\n/);
  assert.match(files[0].content, /<https:\/\/arxiv\.org\/abs\/2410\.12345v2>/);
  assert.match(files[0].content, /Reading note kept\./);
});

test('deduplicates concurrent saves per owner, validates related notes, and respects a Forget fence', async t => {
  const { database, sqlite } = fixture(t);
  const save = (owner: string, input: Record<string, unknown>) => saveResearchPaper(database, owner, input);
  const results = await Promise.all([save('owner', { url: abs }), save('owner', { url: pdf })]);
  assert.deepEqual(results.map(result => result.status).sort(), ['created', 'existing']);
  assert.equal(results[0].id, results[1].id);
  const otherOwner = await save('other', { url: abs });
  assert.notEqual(otherOwner.id, results[0].id);
  const next = 'https://arxiv.org/abs/2409.00001';
  await assert.rejects(save('owner', { url: next, relatedPageId: otherOwner.id }), { status: 409 });
  const related = await save('owner', { url: next, relatedPageId: results[0].id });
  const row = sqlite.prepare('SELECT data FROM records WHERE id=?').get(related.id);
  assert.deepEqual(JSON.parse(String(row?.data)).links, [results[0].id]);
  const first = results[0].id;
  sqlite.prepare("INSERT INTO records VALUES ('forget','owner','forget-tombstone',?,?,?)").run(JSON.stringify({ targetKind: 'wiki-page', targetId: first }), Date.now(), Date.now());
  await assert.rejects(save('owner', { url: abs }), { status: 409 });
  sqlite.prepare('DELETE FROM records WHERE id=?').run(first);
  await assert.rejects(save('owner', { url: pdf }), { status: 409 });
  assert.equal(sqlite.prepare('SELECT data FROM records WHERE id=?').get(first), undefined);
});
