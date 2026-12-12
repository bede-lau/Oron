// Run from site with: node --experimental-loader ./tests/node-loader.mjs --test tests/owner-watch-lifecycle-differential.mjs
// This local differential reads a historical revision from Git and never makes a real provider request.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import ts from 'typescript';
import { env } from 'cloudflare:workers';
import * as candidate from '../lib/oron/followups.ts';

const requestedPin = process.env.ORON_WATCH_PARITY_PINNED;
const baselineRevision = requestedPin || 'c4df9609';
const sourcePath = name => 'site/lib/oron/' + name + '.ts';
function baselineModule(name, overrides = {}) {
  const source = execFileSync('git', ['show', baselineRevision + ':' + sourcePath(name)], { encoding: 'utf8' });
  const location = new URL('../lib/oron/' + name + '.ts', import.meta.url);
  function link(specifier) {
    return JSON.stringify(overrides[specifier] || new URL(specifier.endsWith('.ts') ? specifier : specifier + '.ts', location).href);
  }
  const imports = source.replace(/\bfrom\s+['"](\.[^'"]+)['"]/g, (_, url) => 'from ' + link(url))
    .replace(/\bimport\(['"](\.[^'"]+)['"]\)/g, (_, url) => 'import(' + link(url) + ')');
  const js = ts.transpileModule(imports, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
}
const baseline = await import(baselineModule('followups', { './public-watch-store': baselineModule('public-watch-store') }));

const owner = 'fixture-owner';
const watchId = 'fixture-watch';
const sourceId = 'fixture-source';
const day = Date.UTC(2026, 10, 27);
const query = 'Free pop-ups in London';
const mastodonAccount = { id: '1', acct: 'alice', url: 'https://mastodon.social/@alice', locked: false, indexable: true };
const did = 'did:plc:fgxcknpm4lhmzizgyqq73bo6';
const handle = 'alice.bsky.social';
const providers = {
  mastodon: { condition: 'mastodon_account', provider: 'mastodon-account', username: 'alice', history: 'mastodonStatusHashes', id: '100', url: mastodonAccount.url },
  bluesky: { condition: 'bluesky_account', provider: 'bluesky-account', username: handle, did, history: 'blueskyPostHashes', id: 'at://' + did + '/app.bsky.feed.post/3knew', url: 'https://bsky.app/profile/' + handle },
  publisher: { condition: 'publisher_feed', provider: 'publisher-feed', feedId: 'techcrunch', url: 'https://techcrunch.com/feed/' },
  search: { condition: 'topic_watch', provider: 'web-search-watch', query, url: 'https://api.openai.com/v1/responses' },
};

const seedHistory = id => Array.from({ length: 505 }, (_, index) => ['prior-' + index, 'fixture-prior-' + index])
  .concat([[id, 'old-hash'], ['partial-legacy-entry'], null]);

function sourceResponse(provider, path, scenario, now, onRace) {
  if (path === '/robots.txt') return new Response(scenario.robots ? 'User-agent: *\nDisallow: /' : 'User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
  const bundled = scenario.empty ? [] : ['first', 'next'];
  if (provider === 'mastodon') {
    if (path === '/api/v2/search') return Response.json({ accounts: [mastodonAccount], statuses: [], hashtags: [] });
    if (path === '/api/v1/accounts/1') return Response.json(mastodonAccount);
    assert.equal(path, '/api/v1/accounts/1/statuses');
    onRace();
    if (scenario.rateLimited) return new Response(null, { status: 429 });
    return Response.json(bundled.map((text, index) => ({
      id: String(100 + index), created_at: '2026-11-26T12:00:00Z', url: mastodonAccount.url + '/' + (100 + index), visibility: 'public', content: '<p>Public ' + text + ' text</p>',
    })));
  }
  if (provider === 'bluesky') {
    if (path === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did, handle });
    assert.equal(path, '/xrpc/app.bsky.feed.getAuthorFeed');
    onRace();
    if (scenario.rateLimited) return new Response(null, { status: 429 });
    return Response.json({ feed: bundled.map((text, index) => ({
      post: { uri: 'at://' + did + '/app.bsky.feed.post/' + (index ? '3ksecond' : '3knew'), author: { did, handle }, record: { text: 'Public ' + text + ' text', createdAt: '2026-11-26T12:00:00Z' } },
    })) });
  }
  if (provider === 'publisher') {
    assert.equal(path, '/feed/');
    onRace();
    const posts = bundled.map((title, index) => '<item><title>Publisher ' + title + '</title><guid>post-' + index + '</guid><link>https://techcrunch.com/2026/post-' + index + '/</link><pubDate>' + new Date(now - 60_000).toUTCString() + '</pubDate><description>Fixture summary</description></item>');
    return new Response('<rss version="2.0"><channel><title>TechCrunch</title>' + posts.join('') + '</channel></rss>', { headers: { 'content-type': 'application/rss+xml' } });
  }
  assert.equal(path, '/v1/responses');
  onRace();
  const items = bundled.map(text => ({
    sourceUrl: 'https://www.gov.uk/news/pop-up-' + text, title: 'London pop-up ' + text, summary: 'Free admission to a London pop-up.',
    publishedAt: null, updatedAt: null, eventDate: { value: '2026-12-05', evidenceText: 'Event date 2026-12-05' },
    location: { value: 'London', evidenceText: 'London' }, price: { value: { amount: 0, currency: 'unknown', unit: 'one_time' }, evidenceText: 'Free admission' },
    availability: null, variant: null, unknowns: [], conflictingFacts: false,
  }));
  return Response.json({ status: 'completed', output: [
    { type: 'web_search_call', action: { sources: items.map(item => ({ url: item.sourceUrl })) } },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items }) }] },
  ] });
}

async function exercise(api, provider, scenario) {
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)');
  const definition = providers[provider];
  let clock = day + (scenario.quiet ? 23 : 11) * 3_600_000;
  let fault = scenario.writeFault;
  let race = scenario.race;
  const observed = [], sent = [], trace = [];
  const priorFetch = globalThis.fetch, priorNow = Date.now, previousEnv = { ...env };
  const keySet = database.prepare('INSERT INTO keys VALUES(?,?,?)');
  const prepare = (sql, values = []) => ({
    bind: (...bound) => prepare(sql, bound),
    first: async () => {
      if (requestedPin && sql.startsWith('SELECT value FROM keys WHERE key=?')) trace.push(['read key', values[0]]);
      if (requestedPin && sql === 'SELECT * FROM records WHERE owner=? AND kind=? AND id=?') trace.push(['read record', ...values]);
      return database.prepare(sql).get(...values) ?? null;
    },
    all: async () => ({ results: database.prepare(sql).all(...values) }),
    run: async () => {
      const receipt = sql.startsWith('UPDATE keys SET value=?') && typeof values[2] === 'string' && values[2].startsWith('watch-');
      const progress = sql.startsWith('UPDATE records SET data=?') && values[3] === watchId;
      if (fault && sent.length && ((receipt && fault === 'receipt') || (progress && fault === 'progress'))) {
        trace.push('failed ' + fault + ' write');
        fault = null;
        throw new Error('Injected fixture write failure');
      }
      if (receipt) trace.push(['receipt', values[2], JSON.parse(values[0]).status]);
      if (progress) trace.push(['watch', JSON.parse(values[0]).monitorState]);
      return { success: true, meta: { changes: Number(database.prepare(sql).run(...values).changes) } };
    },
  });
  Object.assign(env, { DB: { prepare }, TELEGRAM_BOT_TOKEN: '12345:fixture-only', OPENAI_API_KEY: 'fixture-only' });
  Date.now = () => clock;
  const insert = (id, kind, data) => database.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)')
    .run(id, owner, kind, JSON.stringify(data), clock - 120_000, clock - 60_000);
  const { condition, provider: sourceProvider, history, id, ...sourceFields } = definition;
  const previousSource = sourceProvider.endsWith('-account')
    ? { account: { handle: definition.username, did: definition.did }, items: [{ id, contentHash: 'old-hash' }], coverage: 'old source window' }
    : { items: [] };
  insert(sourceId, 'source', { ...sourceFields, provider: sourceProvider, title: 'Legacy source', content: JSON.stringify(previousSource), status: scenario.unready ? 'pending' : 'ready', accessStatus: scenario.revoked ? 'revoked' : 'available', revision: 1, syncedAt: clock - 60_000 });
  const watch = { kind: 'watch', condition, sourceId, title: 'Legacy watch', status: 'active', intervalMinutes: history ? 15 : 60, dueAt: clock - 1, monitorState: 'watching', observedHash: 'fixture-old', ...(history ? { [history]: seedHistory(id), username: definition.username, did: definition.did } : {}) };
  if (sourceProvider === 'web-search-watch') { watch.query = query; watch.baselinePending = scenario.baselinePending === true; }
  insert(watchId, 'watch', watch);
  if (scenario.reminder) insert('fixture-reminder', 'followup', {kind:'followup',status:'active',title:'Fixture reminder',dueAt:clock-1});
  if (scenario.receipt) keySet.run(scenario.receipt.key, scenario.receipt.value, clock);
  keySet.run('settings:' + owner, scenario.nullSettings ? 'null' : JSON.stringify({ timeZone: 'Europe/London', ...(scenario.unconfigured ? {} : { telegramChatId: 'fixture-private-chat' }) }), clock);
  if (scenario.lease) keySet.run('monitor-fetch:' + watchId, JSON.stringify({ nonce: 'fixture-held', until: clock + 30_000 }), clock);
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const hosts = { mastodon: 'mastodon.social', bluesky: 'public.api.bsky.app', publisher: 'techcrunch.com', search: 'api.openai.com' };
    if (url.hostname === 'api.telegram.org') {
      assert.ok(url.pathname.endsWith('/sendMessage'));
      const message = JSON.parse(init.body);
      sent.push(message);
      trace.push('send');
      if (scenario.uncertain) throw new Error('Fixture lost Telegram response');
      if (scenario.refused) return Response.json({ ok: false, error_code: 403 }, { status: 403 });
      return Response.json({ ok: true, result: { message_id: sent.length } });
    }
    assert.equal(url.hostname, hosts[provider]);
    observed.push([url.href, init?.method || 'GET', init?.redirect, init?.body || null]);
    return sourceResponse(provider, url.pathname, scenario, clock, () => {
      if (!race) return;
      race = false;
      database.prepare("UPDATE records SET data=json_set(data,'$.status','stopped') WHERE owner=? AND id=?").run(owner, watchId);
    });
  };
  try {
    const results = [];
    for (const action of scenario.actions || ['automatic']) {
      if (action === 'tomorrow') { clock += 24 * 3_600_000; continue; }
      if (action === 'morning') { clock += 8 * 3_600_000; continue; }
      try {
        if (action === 'reminder') results.push(await api.deliverDueFollowups(owner, clock));
        else if (action === 'automatic') results.push(await api.checkDuePublicWatches(owner, clock));
        else results.push(await api.runPublicWatchNow(owner, watchId, { sendDigest: action === 'digest' }, clock));
      } catch (error) {
        if (!scenario.error) throw error;
        assert.equal(error.name, scenario.error);
        results.push({error: error.name,message: error.message});
      }
    }
    if (scenario.error) assert.equal(results.at(-1)?.error, scenario.error);
    if (scenario.nullSettings) assert.deepEqual(trace.filter(step=>Array.isArray(step)&&step[0]==='read key'&&step[1]==='settings:'+owner),[['read key','settings:'+owner]]);
    if (scenario.writes !== undefined) assert.equal(sent.length, scenario.writes, 'the fixture enters its intended delivery branch');
    if (scenario.writeFault) assert.equal(fault, null, 'the fixture injects the intended write failure');
    return {
      results, trace, observed, sent,
      records: database.prepare('SELECT * FROM records ORDER BY kind,id').all(),
      keys: database.prepare('SELECT * FROM keys ORDER BY key').all(),
    };
  } finally {
    database.close();
    globalThis.fetch = priorFetch;
    Date.now = priorNow;
    for (const key of Object.keys(env)) if (!(key in previousEnv)) delete env[key];
    Object.assign(env, previousEnv);
  }
}

const repeatedDigest = ['digest', 'digest'];
const deliveryScenarios = [
  ['manual accepted and repeat fenced', { actions: repeatedDigest, writes: 1 }],
  ['manual definitely refused and explicitly retried', { actions: repeatedDigest, writes: 2, refused: true }],
  ['manual uncertain and repeat suppressed', { actions: repeatedDigest, writes: 1, uncertain: true }],
  ['already accepted with a failed receipt update', { actions: repeatedDigest, writes: 1, writeFault: 'receipt' }],
  ['already accepted with a failed baseline update', { actions: repeatedDigest, writes: 1, writeFault: 'progress' }],
  ['automatic definitely refused with retry cadence', { refused: true, writes: 1 }],
  ['automatic uncertain with retry cadence', { uncertain: true, writes: 1 }],
  ['explicit preview stays send-free', { actions: ['preview'], writes: 0 }],
  ['in-flight revision change', { race: true, writes: 0 }],
];
const socialScenarios = [
  ['automatic edited post and 500-item legacy history cap', { actions: ['automatic', 'tomorrow', 'automatic'], writes: 1 }],
  ['quiet window deferral and 07:00 release', { quiet: true, actions: ['automatic', 'morning', 'automatic'], writes: 1 }],
  ['empty window preserves the stored baseline', { empty: true, writes: 0 }],
  ['robots denial preserves the stored baseline', { robots: true, writes: 0 }],
  ['rate limit leaves a bounded retry', { rateLimited: true, writes: 0 }],
  ['revoked source stops before provider read', { revoked: true, writes: 0 }],
  ['source not yet ready is retried', { unready: true, writes: 0 }],
  ['existing watch lease prevents another read', { lease: true, writes: 0 }],
  ['absent Telegram connection prevents an automatic delivery', { unconfigured: true, writes: 0 }],
];
for (const provider of Object.keys(providers)) {
  const scenarios = deliveryScenarios.concat(providers[provider].history ? socialScenarios : []);
  for (const [name, scenario] of scenarios) {
    test(provider + ' · ' + name, async () => {
      const expected = await exercise(baseline, provider, scenario);
      assert.deepEqual(await exercise(candidate, provider, scenario), expected);
    });
  }
}

if(requestedPin){
 const compare=async(provider,scenario)=>assert.deepEqual(await exercise(candidate,provider,scenario),await exercise(baseline,provider,scenario));
 for(const provider of Object.keys(providers)){
  test(provider+' · settings and revoked source preserve precedence',()=>compare(provider,{revoked:true,unconfigured:true,writes:0}));
  test(provider+' · malformed settings are read once and reject delivery',()=>compare(provider,{actions:['digest'],nullSettings:true,error:'TypeError',writes:0}));
  test(provider+' · held fetch lease and owner settings are unchanged',()=>compare(provider,{lease:true,writes:0}));
 }
 const extraSearchScenarios=[
  ['pending baseline is saved before the first automatic alert',{baselinePending:true,writes:0}],
  ['pending baseline is saved by preview without sending',{actions:['preview'],baselinePending:true,writes:0}],
  ['manual empty result does not send',{actions:['digest'],baselinePending:true,empty:true,writes:0}],
  ['quiet changed baseline waits for the next morning',{quiet:true,actions:['automatic','morning','automatic'],writes:1}],
  ['an unchanged baseline does not deliver the same automatic match twice',{actions:['automatic','tomorrow','automatic'],writes:1}],
 ];
 for(const [name,scenario] of extraSearchScenarios)test('search · '+name,()=>compare('search',scenario));
 const baseClock=day+11*3_600_000;
 const receiptStates=[
  ['malformed legacy receipt','{invalid',1,0],
  ['unknown legacy receipt',JSON.stringify({status:'unsupported',startedAt:baseClock}),1,0],
  ['definite failure allows retry',JSON.stringify({status:'failed',startedAt:baseClock}),1,1],
  ['active delivery remains fenced',JSON.stringify({status:'sending',startedAt:baseClock}),0,0],
  ['older in-flight delivery becomes uncertain',JSON.stringify({status:'sending',startedAt:baseClock-4*60_000}),0,0],
  ['uncertain delivery stays fenced',JSON.stringify({status:'uncertain',startedAt:baseClock}),0,0],
  ['settled delivery stays fenced',JSON.stringify({status:'sent',startedAt:baseClock,sentAt:baseClock}),0,0],
 ];
 for(const [name,value,reminderWrites,watchWrites] of receiptStates){
  test('reminder · '+name,()=>compare('search',{actions:['reminder','reminder'],reminder:true,writes:reminderWrites,receipt:{key:'followup-delivery:fixture-reminder',value}}));
  test('search · '+name,async()=>{
   const successful=await exercise(baseline,'search',{actions:['digest'],writes:1});
   const key=successful.keys.find(row=>row.key.startsWith('watch-manual:'))?.key;
   assert.ok(key);
   await compare('search',{actions:['digest'],writes:watchWrites,receipt:{key,value}});
  });
 }
}
