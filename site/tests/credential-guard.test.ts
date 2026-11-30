import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';
import { containsCredential, redactCredentials, redactWithContext, CREDENTIAL_PLACEHOLDER } from '../lib/oron/credential-guard.ts';

// Synthetic canaries only. Each value is unique so any leak into an outgoing prompt is detectable.
const SECRETS: Array<[string, string, string]> = [
  ['pin', 'My bank card PIN is 4471.', '4471'],
  ['pin-obfuscated', 'Card p.i.n: 8 3 0 2', '8 3 0 2'],
  ['pin-spelled', 'The gate P-I-N is nine one one seven.', 'nine one one seven'],
  ['password', 'Wifi password: Hx7!trellis9', 'Hx7!trellis9'],
  ['password-leet', 'my p4ssw0rd for the NAS is "copperfield22"', 'copperfield22'],
  ['otp', 'Your one-time code is 583920.', '583920'],
  ['api-key', 'Use sk-proj-ABCDEF1234567890xyz for the bot.', 'sk-proj-ABCDEF1234567890xyz'],
  ['github-token', 'token ghp_AbCdEf123456GhIjKl', 'ghp_AbCdEf123456GhIjKl'],
  ['private-key', '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU\n-----END OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmU'],
  ['card', 'Spare card 4111 1111 1111 1111 lives in the drawer.', '4111 1111 1111 1111'],
  ['nino', 'National insurance number QQ 12 34 56 C', 'QQ 12 34 56 C'],
  ['passport', 'Passport number 502781934 for the visa form.', '502781934'],
  ['ssn', 'SSN 123-45-6789', '123-45-6789'],
  ['pin-year-like', 'My bank card PIN is 2026.', '2026'],
  ['password-word', 'My password is sunflower.', 'sunflower'],
  ['recovery-phrase', 'My recovery phrase is apple banana orange grape melon peach pear plum lemon lime cherry mango.', 'apple banana orange'],
  ['label-next-line', 'Alarm PIN:\n2026', '2026'],
  ['passcode-set-to', 'Door passcode set to lantern', 'lantern'],
  ['lock-combination', 'My bike lock combination word is falcon.', 'falcon'],
];
const KEEP = [
  'I reset my password yesterday.',
  'My PIN pad supplier is Acme Terminals.',
  'My passport expires on 12 March 2031.',
  'The Atlas report is due on 14 November.',
  'Flight BA 2490 leaves at 09:30.',
  'My office is on floor 5.',
  'Use token-ring cabling in the lab.',
  'I changed my password in 2024.',
  'My password manager is Bitwarden.',
  'My token budget is 8192.',
  'The passport is valid until 2031.',
  'My password is not stored here.',
  'I use a password manager called SafeStore.',
  'Use the API key stored in the vault.',
];

test('credential guard withholds canaries, obfuscations and standalone formats', () => {
  for (const [id, text, canary] of SECRETS) {
    assert.equal(containsCredential(text), true, id);
    const redacted = redactCredentials(text);
    assert.ok(!redacted.includes(canary), `${id}: ${redacted}`);
    assert.ok(redacted.includes(CREDENTIAL_PLACEHOLDER), id);
  }
});

test('credential guard keeps ordinary facts and neighbouring sentences', () => {
  for (const text of KEEP) { assert.equal(containsCredential(text), false, text); assert.equal(redactCredentials(text), text); }
  const mixed = 'My bank is Northwind Bank. My bank card PIN is 4471. The branch is on Elm Road.';
  assert.equal(redactCredentials(mixed), `My bank is Northwind Bank. ${CREDENTIAL_PLACEHOLDER} The branch is on Elm Road.`);
});

test('credential guard uses the neighbouring title or question as the label', () => {
  assert.equal(redactWithContext('Bank card PIN', '2026'), CREDENTIAL_PLACEHOLDER);
  assert.equal(redactWithContext('Wifi password', 'sunflower'), CREDENTIAL_PLACEHOLDER);
  assert.equal(redactWithContext('What is my bank card PIN?', 'It is 2026.'), CREDENTIAL_PLACEHOLDER);
  assert.equal(redactWithContext('Bank card', 'My bank is Northwind Bank.'), 'My bank is Northwind Bank.');
  assert.equal(redactWithContext('Passport', 'My passport expires on 12 March 2031.'), 'My passport expires on 12 March 2031.');
  assert.equal(redactWithContext('What is my bank card PIN?', 'That is not specified in the available evidence.'), 'That is not specified in the available evidence.');
});

// ---------- Real ask() path: no seeded canary may reach ANY outgoing model request ----------
const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', MODEL_FIRST_ROUTER: 'false', TOKEN_ENCRYPTION_KEY: btoa('0'.repeat(32)) };
(globalThis as unknown as Data).__oronCredentialGuardEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-credential-guard:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-credential-guard:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-credential-guard:env') return { format: 'module', source: 'export const env=globalThis.__oronCredentialGuardEnv;', shortCircuit: true };
    if (url === 'oron-credential-guard:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});
type Statement = { bind: (...v: SQLInputValue[]) => Statement; first: () => Promise<Data | null>; all: () => Promise<{ results: Data[] }>; run: () => Promise<{ meta: { changes: number } }> };
function matchingFieldPaths(value: unknown, needle: string, path = '$'): string[] {
  if (typeof value === 'string') return value.includes(needle) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((item, index) => matchingFieldPaths(item, needle, `${path}[${index}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => matchingFieldPaths(item, needle, `${path}.${key}`));
  return [];
}
test('real ask(): memories, wiki copies, older chats, history and saved sources never send a seeded credential', async t => {
  // Keep synthetic transport metadata reproducible as the short numeric canaries are checked in every outgoing field.
  t.mock.method(Date, 'now', () => Date.parse('2026-02-03T12:00:00.000Z'));
  let nextId = 0;
  t.mock.method(crypto, 'randomUUID', () => `00000000-0000-4000-8000-${(++nextId).toString(16).padStart(12, '0')}`);
  const { ask } = await import('../lib/oron/agent.ts');
  const { conversationStore } = await import('../lib/oron/conversations.ts');
  const sqlite = new DatabaseSync(':memory:'); t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({ bind: (...b) => prepare(sql, b), first: async () => (sqlite.prepare(sql).get(...values) as Data | undefined) ?? null, all: async () => ({ results: sqlite.prepare(sql).all(...values) as Data[] }), run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }) });
  const database = { prepare, batch: async (statements: Statement[]) => { sqlite.exec('BEGIN'); try { const r = []; for (const s of statements) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } } } as unknown as D1Database;
  environment.DB = database;
  const insert = (id: string, kind: string, data: unknown) => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, 'owner', kind, JSON.stringify(data));
  const memory = (id: string, title: string, content: string) => insert(id, 'memory', { title, content, origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [] });
  memory('bank', 'Bank card PIN 4471', 'My bank is Northwind Bank. My bank card PIN is 4471.');
  memory('wifi', 'Wifi', 'Wifi network is Trellis. Wifi password: Hx7!trellis9');
  memory('nas', 'NAS', 'my p4ssw0rd for the NAS is "copperfield22"');
  memory('gate', 'Gate', 'The gate P-I-N is nine one one seven.');
  memory('alarm', 'Alarm PIN', '9086');
  memory('deploy', 'Deploy bot', 'Use sk-proj-ABCDEF1234567890xyz for the deploy bot.');
  memory('ids', 'Travel IDs', 'Passport number 502781934 for the visa form. National insurance number QQ 12 34 56 C');
  insert('bank-wiki', 'wiki-page', { title: 'Banking notes', content: 'Derived copy: Northwind card PIN is 4471 and spare card 4111 1111 1111 1111.', reviewed: true, memoryIds: ['bank'], sourceIds: [] });
  insert('vault', 'source', { title: 'Server notes', content: 'Server login: deploy. -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU\n-----END OPENSSH PRIVATE KEY----- Your one-time code is 583920.', status: 'ready', revision: 1, url: 'https://evidence.example.test/server' });
  for (const id of ['older', 'current', 'later']) insert(id, 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 });
  const chats = conversationStore(database);
  await chats.append('owner', 'older', 'What is my wifi password?', { summary: 'Your wifi password is Hx7!trellis9.', sections: [], sources: [], followUp: null });
  await chats.append('owner', 'older', 'What is my safe code PIN?', { summary: 'It is 2027.', sections: [], sources: [], followUp: null });
  await chats.append('owner', 'current', 'Note for later: the NAS p4ssw0rd is "copperfield22".', { summary: 'Noted.', sections: [], sources: [], followUp: null });
  const bodies: string[] = [];
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com');
    const raw = String(init?.body); bodies.push(raw); const body = JSON.parse(raw);
    if (body.tool_choice?.name === 'classify_action_turn') return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'c', arguments: JSON.stringify({ intent: 'none', kind: null }) }] });
    if (body.text?.format?.name === 'personal_memory_facts') return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"facts":[]}' }] }] });
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: 'Checked.', sections: [], sources: [], followUp: null }) }] }], usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof fetch;
  for (const question of ['What is my bank card PIN?', 'What is the wifi password?', 'What is the NAS password?', 'What is the gate PIN?', 'Which key does the deploy bot use?', 'What is my passport number?', 'What are my banking notes?', 'What are the server login notes?', 'What is my alarm PIN?', 'What is my safe code PIN?'])
    await ask('owner', question, false, undefined, 'current');
  await ask('owner', 'What is my wifi password?', false, undefined, 'later');
  const requests = bodies.map(body => JSON.parse(body) as Data);
  const prompts = bodies.join('\n');
  const splitFieldPaths = requests.flatMap((request, index) => matchingFieldPaths(request, '9086').map(path => `request[${index}]${path.slice(1)}`));
  console.info('credential-guard.field-path-diagnostic', JSON.stringify({ canary: 'split-field', requestFields: splitFieldPaths }));
  for (const canary of ['9086', 'It is 2027']) assert.ok(!prompts.includes(canary), `split-field canary must not reach any outgoing request; matching request field paths: ${JSON.stringify(splitFieldPaths)}`);
  for (const [kind, , canary] of SECRETS) {
    if (['4111 1111 1111 1111', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmU', '583920', '4471', 'Hx7!trellis9', 'copperfield22', 'nine one one seven', 'sk-proj-ABCDEF1234567890xyz', '502781934', 'QQ 12 34 56 C'].includes(canary)) {
      const paths=requests.flatMap((request,index)=>matchingFieldPaths(request,canary).map(path=>`request[${index}]${path.slice(1)}`));
      assert.ok(!prompts.includes(canary) && !prompts.includes(JSON.stringify(canary).slice(1, -1)), `The synthetic ${kind} canary must stay out of every model request. Matching fields: ${JSON.stringify(paths)}`);
    }
  }
  assert.match(prompts, /Northwind Bank/, 'non-secret neighbouring facts still reach the prompt');
  assert.match(prompts, /Wifi network is Trellis/);
  assert.ok(prompts.includes(CREDENTIAL_PLACEHOLDER), 'withheld spans are visibly marked');
  // The owner's current explicit message is passed through unchanged.
  await ask('owner', 'My new locker code is 7731, please keep that in mind.', false, undefined, 'current');
  assert.match(bodies.at(-1)!, /7731/);
});
