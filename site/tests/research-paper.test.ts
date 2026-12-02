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
const { DELETE, GET, POST } = await import('../app/api/[...path]/route.ts');
const { lookupResearchPaper, previewResearchPapers, researchPaperReference, saveResearchPaper } = await import('../lib/oron/research-paper.ts');

function fixture(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_nice_vertigo.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../drizzle/0001_sturdy_the_initiative.sql', import.meta.url), 'utf8').replaceAll('--> statement-breakpoint', ''));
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

test('previews a pasted bookmark list as canonical deduplicated entries without saving or fetching', async t => {
  const { database, sqlite } = fixture(t);
  login.userId = null;
  assert.equal((await http('POST', '/papers/preview', { text: abs })).status, 401);
  login.userId = 'owner';
  assert.equal((await http('POST', '/papers/preview', { text: abs }, 'https://cross-origin.test')).status, 403);
  for (const text of [undefined, '', '   ', 7, 'x'.repeat(20001), `${abs}\u0000`]) {
    assert.equal((await http('POST', '/papers/preview', { text })).status, 400);
  }
  const saved = await (await http('POST', '/papers', { url: 'https://arxiv.org/abs/2409.00001', title: 'Kept title' })).json() as { id: string };
  const text = [
    'Reading list from bookmarks',
    `- [Field Tests & a Paper](${pdf}), see section 3.`,
    `${abs}v1 and again ${abs}.`,
    '',
    'https://arxiv.org/html/2409.00001v3',
    'http://arxiv.org/abs/2410.12345',
    'https://arxiv.org/list/cs.AI/recent',
    'https://example.test/abs/2410.12345',
    '[https://arxiv.org/abs/math.GT/0309136](https://arxiv.org/abs/math.GT/0309136)',
  ].join('\r\n');
  const response = await http('POST', '/papers/preview', { text });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), {
    entries: [
      { id: '2410.12345', url: `${abs}v2`, title: 'Field Tests & a Paper', duplicates: 2, existingId: null },
      { id: '2409.00001', url: 'https://arxiv.org/abs/2409.00001v3', title: '', duplicates: 0, existingId: saved.id },
      { id: 'math/0309136', url: 'https://arxiv.org/abs/math/0309136', title: '', duplicates: 0, existingId: null },
    ],
    invalid: [
      { text: 'http://arxiv.org/abs/2410.12345', reason: 'Use the HTTPS arXiv link.' },
      { text: 'https://arxiv.org/list/cs.AI/recent', reason: 'Not an arXiv abstract, PDF or HTML paper link.' },
      { text: 'https://example.test/abs/2410.12345', reason: 'Not an arXiv link.' },
    ],
    overLimit: 0,
    ignoredLines: 1,
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='wiki-page'").get()?.n, 1);
  const other = await previewResearchPapers(database, 'other', { text: 'https://arxiv.org/abs/2409.00001' });
  assert.equal(other.entries[0].existingId, null);
});

test('keeps Markdown labels with angle-bracketed destinations, nested or escaped brackets, and falls back to bare links', async t => {
  const { database } = fixture(t);
  const titles = async (text: string) => (await previewResearchPapers(database, 'owner', { text })).entries.map(entry => [entry.id, entry.url, entry.title]);
  assert.deepEqual(await titles([
    '- [Angle Destination](<https://arxiv.org/abs/2401.00001>)',
    '- [Survey [v2] of [nested [deep]] labels](https://arxiv.org/abs/2401.00002v2)',
    '- [Nested [and] angled](<https://arxiv.org/pdf/2401.00003.pdf>) trailing text',
    '- [Escaped \\[bracket\\] label](https://arxiv.org/abs/2401.00004)',
    '- [First](https://arxiv.org/abs/2401.00005) then [Second [two]](<https://arxiv.org/abs/2401.00006>)',
    'bare https://arxiv.org/abs/2401.00007, and <https://arxiv.org/abs/2401.00008>',
    'not a label] (https://arxiv.org/abs/2401.00009)',
    'unbalanced ] label](https://arxiv.org/abs/2401.00010)',
    '[<https://arxiv.org/abs/2401.00011>](<https://arxiv.org/abs/2401.00011>)',
    '[![cover [img]](https://arxiv.org/abs/2401.00013) Image Label](https://arxiv.org/abs/2401.00012)',
    '[see https://arxiv.org/abs/2401.00015 too](https://arxiv.org/abs/2401.00014)',
    '[Indexing `a[i` and ``x]`y`` in code](https://arxiv.org/abs/2401.00016)',
  ].join('\n')), [
    ['2401.00001', 'https://arxiv.org/abs/2401.00001', 'Angle Destination'],
    ['2401.00002', 'https://arxiv.org/abs/2401.00002v2', 'Survey [v2] of [nested [deep]] labels'],
    ['2401.00003', 'https://arxiv.org/abs/2401.00003', 'Nested [and] angled'],
    ['2401.00004', 'https://arxiv.org/abs/2401.00004', 'Escaped [bracket] label'],
    ['2401.00005', 'https://arxiv.org/abs/2401.00005', 'First'],
    ['2401.00006', 'https://arxiv.org/abs/2401.00006', 'Second [two]'],
    ['2401.00007', 'https://arxiv.org/abs/2401.00007', ''],
    ['2401.00008', 'https://arxiv.org/abs/2401.00008', ''],
    ['2401.00009', 'https://arxiv.org/abs/2401.00009', ''],
    ['2401.00010', 'https://arxiv.org/abs/2401.00010', ''],
    ['2401.00011', 'https://arxiv.org/abs/2401.00011', ''],
    ['2401.00013', 'https://arxiv.org/abs/2401.00013', 'cover [img]'],
    ['2401.00012', 'https://arxiv.org/abs/2401.00012', '![cover [img]](https://arxiv.org/abs/2401.00013) Image Label'],
    ['2401.00015', 'https://arxiv.org/abs/2401.00015', ''],
    ['2401.00014', 'https://arxiv.org/abs/2401.00014', 'see https://arxiv.org/abs/2401.00015 too'],
    ['2401.00016', 'https://arxiv.org/abs/2401.00016', 'Indexing `a[i` and ``x]`y`` in code'],
  ]);
});

test('a repeated paper keeps its first link and adopts the first nonempty label', async t => {
  const { database } = fixture(t);
  const preview = await previewResearchPapers(database, 'owner', { text: [
    'https://arxiv.org/abs/2401.00001v1',
    '[   ](https://arxiv.org/abs/2401.00001v2)',
    '[First Real Label](<https://arxiv.org/pdf/2401.00001v3.pdf>)',
    '[Later Label](https://arxiv.org/abs/2401.00001v4)',
    '[Original Label](https://arxiv.org/abs/2401.00002)',
    '[Replacement Label](https://arxiv.org/abs/2401.00002v5)',
    'https://arxiv.org/abs/2401.00003v2',
    'https://arxiv.org/abs/2401.00003',
  ].join('\n') });
  assert.deepEqual(preview.entries, [
    { id: '2401.00001', url: 'https://arxiv.org/abs/2401.00001v1', title: 'First Real Label', duplicates: 3, existingId: null },
    { id: '2401.00002', url: 'https://arxiv.org/abs/2401.00002', title: 'Original Label', duplicates: 1, existingId: null },
    { id: '2401.00003', url: 'https://arxiv.org/abs/2401.00003v2', title: '', duplicates: 1, existingId: null },
  ]);
});

test('rejects text over the character limit whole, so a cut five-digit id is never read as another paper', async t => {
  fixture(t);
  const tail = 'https://arxiv.org/abs/2401.12345';
  const exact = `${'#'.repeat(20000 - tail.length - 1)}\n${tail}`;
  assert.equal(exact.length, 20000);
  const atLimit = await http('POST', '/papers/preview', { text: exact });
  assert.equal(atLimit.status, 200);
  assert.deepEqual((await atLimit.json() as { entries: { id: string }[] }).entries.map(entry => entry.id), ['2401.12345']);
  assert.equal((await http('POST', '/papers/preview', { text: `#${exact}` })).status, 400);
  assert.equal(researchPaperReference(`#${exact}`.slice(0, 20000).split('\n')[1]).id, '2401.1234', 'the truncated text would have named a different valid paper');
});

test('reads one existing paper note by id when over 100 newer notes hide it from the list, and denies other owners, missing and forgotten notes', async t => {
  const { sqlite } = fixture(t);
  const saved = await (await http('POST', '/papers', { url: abs, title: 'Old paper', notes: 'Kept notes' })).json() as { id: string };
  const insert = sqlite.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)');
  const later = Date.now() + 1000;
  for (let n = 0; n < 120; n += 1) insert.run(`newer-${n}`, 'owner', 'wiki-page', JSON.stringify({ title: `Newer ${n}`, content: 'Synthetic', sourceIds: [], links: [], reviewed: true, version: 1 }), later + n, later + n);
  insert.run('other-note', 'other', 'wiki-page', JSON.stringify({ title: 'Other owner note', content: 'Private', sourceIds: [], links: [], reviewed: true, version: 1 }), later, later);
  insert.run(saved.id.replace('arxiv-', 'arxiv-other-'), 'other', 'wiki-page', JSON.stringify({ title: 'Other owner paper', content: 'Private', sourceIds: [], links: [], reviewed: true, version: 1 }), later, later);

  const listed = (await (await http('GET', '')).json() as { pages: { id: string }[] }).pages;
  assert.equal(listed.length, 100, 'the list page size is unchanged');
  assert.equal(listed.some(page => page.id === saved.id), false, 'the paper is older than the listed notes');
  assert.equal((await (await http('POST', '/papers/preview', { text: abs })).json() as { entries: { existingId: string }[] }).entries[0].existingId, saved.id);
  const again = await (await http('POST', '/papers', { url: abs, title: 'Second try' })).json() as { status: string; id: string };
  assert.deepEqual([again.status, again.id], ['existing', saved.id]);

  const read = await http('GET', `/page/${saved.id}`);
  assert.equal(read.status, 200);
  const { page } = await read.json() as { page: Record<string, unknown> };
  assert.deepEqual([page.id, page.title, page.reviewed, page.version, page.paperId], [saved.id, 'Old paper', true, 1, '2410.12345']);
  assert.match(String(page.content), /Kept notes/);

  login.userId = null;
  assert.equal((await http('GET', `/page/${saved.id}`)).status, 401);
  login.userId = 'owner';
  for (const id of ['other-note', saved.id.replace('arxiv-', 'arxiv-other-'), 'missing-note', encodeURIComponent('../other-note')]) {
    const denied = await http('GET', `/page/${id}`);
    assert.equal(denied.status, 404, id);
    assert.doesNotMatch(await denied.text(), /Other owner|Private/);
  }
  assert.equal((await http('GET', `/page/${saved.id}/extra`)).status, 200, 'a longer path is the ordinary list, not a note read');
  assert.equal(((await (await http('GET', `/page/${saved.id}/extra`)).json()) as { page?: unknown }).page, undefined);

  // A forget in progress (fence written, row not yet removed) already hides the note; a finished forget removes it.
  sqlite.prepare("INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES ('fence','owner','forget-tombstone',?,?,?)").run(JSON.stringify({ operationId: 'op', targetKind: 'wiki-page', targetId: 'newer-5' }), later, later);
  assert.equal((await http('GET', '/page/newer-5')).status, 404);
  assert.equal((await http('GET', '/page/newer-6')).status, 200);
  assert.equal((await DELETE(new Request(`https://oron.test/api/wiki/${saved.id}`, { method: 'DELETE', headers: { Origin: 'https://oron.test' } }))).status, 200);
  assert.equal((await http('GET', `/page/${saved.id}`)).status, 404);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='other'").get()?.n, 2);
});

test('bounds a pasted list and reports what was left out', async t => {
  fixture(t);
  const link = (n: number) => `https://arxiv.org/abs/2401.${String(n).padStart(5, '0')}`;
  const many = await (await http('POST', '/papers/preview', { text: Array.from({ length: 30 }, (_, n) => link(n)).join('\n') })).json() as { entries: { id: string }[]; overLimit: number };
  assert.equal(many.entries.length, 25);
  assert.equal(many.entries[24].id, '2401.00024');
  assert.equal(many.overLimit, 5);
  const repeated = await (await http('POST', '/papers/preview', { text: Array.from({ length: 120 }, () => link(1)).join(' ') })).json() as { entries: { duplicates: number }[]; overLimit: number };
  assert.deepEqual(repeated.entries.map(entry => entry.duplicates), [99]);
  assert.equal(repeated.overLimit, 20);
});

test('saves a previewed batch one paper at a time so a failure or duplicate leaves the others intact and a retry is safe', async t => {
  const { sqlite } = fixture(t);
  const preview = await (await http('POST', '/papers/preview', { text: `${pdf}\nhttps://arxiv.org/abs/2409.00001\nhttps://arxiv.org/abs/2409.00002` })).json() as { entries: { url: string }[] };
  const [first, second, third] = preview.entries;
  assert.equal((await http('POST', '/papers', { url: first.url, title: 'First', notes: 'Note one' })).status, 201);
  assert.equal((await http('POST', '/papers', { url: second.url, title: 'x'.repeat(161) })).status, 400);
  assert.equal((await http('POST', '/papers', { url: third.url, notes: 'Note three' })).status, 201);
  assert.equal((await http('POST', '/papers', { url: first.url, title: 'Retry would overwrite' })).status, 200);
  const retried = await http('POST', '/papers', { url: second.url, title: 'Second' });
  assert.equal(retried.status, 201);
  const titles = sqlite.prepare("SELECT json_extract(data,'$.title') AS title, json_extract(data,'$.version') AS version, json_extract(data,'$.reviewed') AS reviewed FROM records WHERE kind='wiki-page' ORDER BY title").all();
  assert.deepEqual(titles.map(row => ({ ...row })), [
    { title: 'First', version: 1, reviewed: 1 }, { title: 'Second', version: 1, reviewed: 1 }, { title: 'arXiv:2409.00002', version: 1, reviewed: 1 },
  ]);
  const again = await (await http('POST', '/papers/preview', { text: `${abs}\nhttps://arxiv.org/abs/2409.00003` })).json() as { entries: { existingId: string | null }[] };
  assert.deepEqual(again.entries.map(entry => Boolean(entry.existingId)), [true, false]);
  const files = (await (await http('GET', '/vault')).json() as { files: VaultFile[] }).files;
  assert.equal(files.length, 3);
  assert.ok(files.some(file => /<https:\/\/arxiv\.org\/abs\/2410\.12345v2>/.test(file.content) && /Note one/.test(file.content)));
});
