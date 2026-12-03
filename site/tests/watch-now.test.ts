import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';

const runtimeEnv: Record<string, unknown> = {};
(globalThis as Record<string, unknown>).__oronWatchTestEnv = runtimeEnv;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export const env=globalThis.__oronWatchTestEnv;export const waitUntil=promise=>void promise', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'data:text/javascript,export const getChatGPTUser=async()=>globalThis.__oronAtomTestUser??null', shortCircuit: true };
    if (specifier.startsWith('@/')) return { url: new URL(`../${specifier.slice(2)}${specifier.endsWith('.ts') ? '' : '.ts'}`, import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[A-Za-z0-9]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

type SqlValue = string | number | null | Uint8Array;
class D1Statement {
  private database: DatabaseSync;
  private sql: string;
  private values: SqlValue[];
  constructor(database: DatabaseSync, sql: string, values: SqlValue[] = []) { this.database = database; this.sql = sql; this.values = values; }
  bind(...values: SqlValue[]) { return new D1Statement(this.database, this.sql, values); }
  async first<T>() { return (this.database.prepare(this.sql).get(...this.values) as T | undefined) || null; }
  async all<T>() { return { results: this.database.prepare(this.sql).all(...this.values) as T[] }; }
  async run() { const result = this.database.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(result.changes) } }; }
}
class D1Fixture {
  sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec(`CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
      CREATE INDEX records_owner_kind ON records(owner,kind,updated_at);`);
  }
  prepare(sql: string) { return new D1Statement(this.sqlite, sql); }
  async batch(statements: D1Statement[]) { this.sqlite.exec('BEGIN'); try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec('COMMIT'); return results; } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; } }
  close() { this.sqlite.close(); }
}

const { keySet, get } = await import('../lib/oron/store.ts');
const { runPublicWatchNow } = await import('../lib/oron/followups.ts');
const { serviceWatchTick } = await import('../lib/oron/service.ts');
const { planWebRetrieval } = await import('../lib/oron/retrieval-strategy.ts');
const owner = 'watch-owner';
const defaultQuery = 'Notify me when Nike Air Max 90 size 8 is under £80 and in stock in London.';
let query = defaultQuery;
let missingEventDate = false;
let includeEventFacts = false;
const articleUrls = Array.from({ length: 4 }, (_, index) => `https://shop${index + 1}.example.com/nike-air-max-90`);
const telegramMessages: string[] = [];
let fetchCount = 0;
let holdFirstSearch: { entered: () => void; release: Promise<void> } | null = null;
let currentPrice = 74.99;
let publisherFeedBody: string | null = null;
let publisherFeedContentType = 'application/rss+xml; charset=utf-8';

function dateLabel(value: string) {
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
function modelResearchResponse(now: number) {
  const items = articleUrls.map((url, index) => {
    const publishedAt = new Date(now - (24 + index) * 60 * 60_000).toISOString();
    const date = dateLabel(publishedAt);
    const eventClaim = `Salad Days Christmas Market in London on Sunday 8 November 2026. Free entry. Published ${date}.`;
    const productClaim = `Nike Air Max 90 size 8 is in stock in London for £${currentPrice.toFixed(2)}, published ${date}`;
    const eventSearch = query.includes('pop-up');
    const summary = eventSearch ? eventClaim : productClaim;
    const fact = (value: unknown, evidenceText: string) => ({ value, sourceUrl: url, evidenceText });
    return {
    sourceUrl: url, title: eventSearch ? 'Salad Days Christmas Market — Sunday' : 'Nike Air Max 90 size 8 in stock',
    summary,
    publishedAt: fact(publishedAt.slice(0, 10), `Published ${date}`), updatedAt: null,
    location: fact('London', 'in London'),
    eventDate: eventSearch && includeEventFacts ? fact('2026-11-08', 'Sunday 8 November 2026') : null,
    price: missingEventDate ? null : eventSearch ? fact({ amount: 0, currency: 'unknown', unit: 'one_time' }, 'Free entry') : fact({ amount: currentPrice, currency: 'GBP', unit: 'unknown' }, `£${currentPrice.toFixed(2)}`),
    availability: missingEventDate || eventSearch ? null : fact({ state: 'available', value: 'in stock' }, 'in stock'),
    variant: missingEventDate || eventSearch ? null : fact('Nike Air Max 90 size 8', 'Nike Air Max 90 size 8'),
    unknowns: missingEventDate ? ['eventDate', 'price'] : [], conflictingFacts: false,
    };
  });
  return {
    status:'completed', model:'gpt-6-sol', usage:{input_tokens:800,output_tokens:400},
    output:[
      {type:'web_search_call',action:{sources:articleUrls.map((url,index)=>({url,title:`Shop ${index+1}`}))}},
      {type:'message',content:[{type:'output_text',text:JSON.stringify({items})}]},
    ],
  };
}
async function fixture(t: { after: (callback: () => void) => void }, sourceSnapshotItems: unknown[] = [], searchQuery = defaultQuery, withEventFacts = false) {
  const fake = new D1Fixture();
  query = searchQuery;
  includeEventFacts = withEventFacts;
  missingEventDate = searchQuery.includes('pop-up') && !withEventFacts;
  runtimeEnv.DB = fake as unknown as D1Database;
  runtimeEnv.SITE_OWNER_PRIVATE = 'true';
  runtimeEnv.SERVICE_TICKS_ENABLED = 'true';
  runtimeEnv.OPENAI_API_KEY = 'test-only';
  runtimeEnv.OPENAI_MODEL_DEFAULT = 'gpt-6-sol';
  runtimeEnv.TELEGRAM_BOT_TOKEN = '12345:test-token';
  fetchCount = 0; telegramMessages.length = 0; holdFirstSearch = null; currentPrice = 74.99; publisherFeedBody = null; publisherFeedContentType = 'application/rss+xml; charset=utf-8';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'api.telegram.org') {
      const payload = JSON.parse(String(init?.body || '{}')) as { text?: string };
      telegramMessages.push(payload.text || '');
      return Response.json({ ok: true, result: { message_id: telegramMessages.length } });
    }
    if (url.hostname === 'techcrunch.com' && url.pathname === '/feed/') {
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'manual');
      return new Response(publisherFeedBody || '', { headers: { 'content-type': publisherFeedContentType } });
    }
    if (url.hostname !== 'api.openai.com' || url.pathname !== '/v1/responses') throw new Error(`Unexpected network request to ${url.origin}`);
    const body = JSON.parse(String(init?.body || '{}')) as { text?: { format?: { name?: string } }; reasoning?: { effort?: string }; tools?: Array<{ name?:string;search_context_size?: string }>; input?:string; max_tool_calls?: number; max_output_tokens?: number };
    const scoped = body.tools?.map(tool=>tool.name).filter(name=>name&&['prepare_public_watch','confirm_public_watch','read_public_venue_listings','read_public_market_reference'].includes(name)) ?? [];
    if(scoped.length){
      assert.equal(scoped.length,1);
      assert.deepEqual(JSON.parse(body.input??'{}').recentTurns,[]);
      return Response.json({output:[{type:'function_call',name:scoped[0],arguments:'{}'}]});
    }
    fetchCount++;
    if (holdFirstSearch) { holdFirstSearch.entered(); await holdFirstSearch.release; }
    assert.equal(body.text?.format?.name, 'public_watch_search_items');
    const plan = planWebRetrieval(query);
    assert.equal(body.reasoning?.effort, plan.effort === 'low' ? 'low' : 'medium', 'structured monitoring caps model reasoning to low/medium');
    assert.equal(body.tools?.[0]?.search_context_size, plan.contextSize, 'the search context retains the adaptive plan depth');
    assert.ok((body.max_tool_calls || 0) <= 36);
    assert.ok((body.max_output_tokens || 0) <= 12000);
    return Response.json(modelResearchResponse(Date.now()));
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; fake.close(); });

  const now = Date.now();
  await keySet(`settings:${owner}`, JSON.stringify({ telegramChatId: 'private-chat', telegramUserId: 'private-user', briefEnabled: false }));
  const source = {
    provider: 'web-search-watch', title: `Public search: ${query}`, url: 'https://api.openai.com/v1/responses',
    content: JSON.stringify({ items: sourceSnapshotItems, checkedAt: now, query, coverage: 'Fixture public search.', evidenceLevel: 'search_cited' }),
    status: 'ready', accessStatus: 'available', revision: 1, syncedAt: now, syncMode: 'watch-only', coverage: 'Fixture public search.', query,
  };
  const watch = {
    title: source.title, detail: source.coverage, kind: 'watch', condition: 'topic_watch', sourceUrl: source.url,
    sourceId: 'source-target', query, startedAt: now - 10 * 24 * 60 * 60_000, baselineAt: now - 10 * 24 * 60 * 60_000,
    observedHash: 'baseline', intervalMinutes: 60, lastCheckedAt: now - 60 * 60_000, dueAt: now - 1,
    status: 'active', monitorState: 'watching', searchSnapshot: JSON.parse(source.content), observationVersion: 0,
  };
  const insert = (id: string, recordOwner: string, kind: string, data: unknown, createdAt = now - 1000) => fake.sqlite.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, recordOwner, kind, JSON.stringify(data), createdAt, now - 1000);
  insert('source-target', owner, 'source', source);
  insert('watch-target', owner, 'watch', watch, watch.startedAt);
  insert('source-private', 'other-owner', 'source', source);
  insert('watch-private', 'other-owner', 'watch', { ...watch, sourceId: 'source-private' }, watch.startedAt);
  insert('unrelated-due', owner, 'watch', { kind: 'watch', condition: 'page_change', sourceId: 'unrelated-source', status: 'active', dueAt: now - 100 });
  return { fake, now };
}

test('run-now is owner and watch scoped, preview-only by default, and digest is explicit and idempotent', { concurrency: false }, async t => {
  const { fake, now } = await fixture(t);
  const denied = await runPublicWatchNow('other-owner', 'watch-target', {}, now);
  assert.equal(denied.checked, false);
  assert.equal(denied.reason, 'Watch not found.');
  assert.equal(fetchCount, 0);

  const preview = await runPublicWatchNow(owner, 'watch-target', {}, now);
  assert.equal(preview.checked, true);
  assert.equal(preview.notified, false);
  assert.equal(preview.matchCount, 4, `runner reason: ${preview.reason}; fetches: ${fetchCount}`);
  assert.equal(fetchCount, 1, 'the structured runner returns search candidates in one model response');
  assert.equal(telegramMessages.length, 0, 'run-now does not send unless the owner opts into a digest');

  const digest = await runPublicWatchNow(owner, 'watch-target', { sendDigest: true }, now + 1);
  assert.equal(digest.notified, true);
  assert.equal(telegramMessages.length, 1);
  assert.match(telegramMessages[0]!, /Current matches/);
  assert.match(telegramMessages[0]!, /Nike Air Max 90 size 8 in stock/);
  assert.match(telegramMessages[0]!, /https:\/\/shop1\.example\.com\/nike-air-max-90/);
  assert.match(telegramMessages[0]!, /GBP 74\.99/);
  assert.match(telegramMessages[0]!, /Prices and availability are search-summary claims, not direct page verification/);

  const duplicate = await runPublicWatchNow(owner, 'watch-target', { sendDigest: true }, now + 1);
  assert.equal(duplicate.notified, false);
  assert.equal(telegramMessages.length, 1, 'the same explicit digest receipt cannot send twice');
  const unrelated = await fake.sqlite.prepare("SELECT data FROM records WHERE owner=? AND kind='watch' AND id=?").get(owner, 'unrelated-due') as { data: string };
  assert.equal(JSON.parse(unrelated.data).dueAt, now - 100, 'the selected watch runner does not invoke scheduler work for unrelated due watches');
});

function scheduleTarget(fake: D1Fixture, due: number) {
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id='unrelated-due'").run(due+48*60*60_000);
}

function nextDaytime(now: number) {
  const daytime=new Date(now);
  daytime.setUTCHours(12,0,0,0);
  return daytime.getTime()>=now?daytime.getTime():daytime.getTime()+24*60*60_000;
}

test('confirmed YouTube channel baseline sends one public upload once and preserves it across outages, edits, and privacy filtering', {concurrency:false}, async t => {
  const {fake, now} = await fixture(t);
  let clock = nextDaytime(now);
  t.mock.method(Date, 'now', () => clock);
  fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
  const {parseSpecialWatchRequest} = await import('../lib/oron/special-watch-requests.ts');
  const {confirmPublicWatch} = await import('../lib/oron/public-watch-store.ts');
  const {uploadFingerprint} = await import('../lib/oron/youtube-uploads.ts');
  const channel = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
  const url = 'https://www.youtube.com/channel/' + channel;
  const parsed = parseSpecialWatchRequest('Watch ' + url + ' for new uploads hourly');
  assert.ok(parsed?.condition === 'publisher_feed');
  assert.equal(parsed.feedId, 'youtube:' + channel);
  const proposal = {...parsed, id:crypto.randomUUID(), expiresAt:clock + 60_000};
  const turn = {id:'upload-turn', conversationId:'upload-chat', fence:1};
  const insert = (id:string, kind:string, value:unknown) => fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,owner,kind,JSON.stringify(value),clock,clock);
  insert(turn.conversationId,'conversation',{status:'active'});
  insert(turn.id,'agent-run',{...turn,status:'pending',leaseUntil:clock+60_000});
  insert('upload-proposal','message',{role:'assistant',conversationId:turn.conversationId,watchProposal:proposal});
  const previous = globalThis.fetch;
  let failure = false;
  const video = (id:string, title:string, privacyStatus='public') => ({
    snippet:{channelId:channel,videoOwnerChannelId:channel,resourceId:{kind:'youtube#video',videoId:id}, title},
    contentDetails:{videoId:id,videoPublishedAt:new Date(clock).toISOString()},status:{privacyStatus},
  });
  let uploads = [video('abcdefgh001','Existing upload')];
  runtimeEnv.YOUTUBE_DATA_API_KEY = 'synthetic-api-fixture';
  t.after(() => { delete runtimeEnv.YOUTUBE_DATA_API_KEY; });
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    if (target.hostname !== 'www.googleapis.com') return previous(input,init);
    assert.equal(new Headers(init?.headers).get('X-Goog-Api-Key'),runtimeEnv.YOUTUBE_DATA_API_KEY);
    assert.ok(!target.search.includes('key='));
    if (failure) return new Response(null,{status:403});
    if(target.pathname.endsWith('/channels')) {
      assert.equal(target.searchParams.get('id'),channel);
      return Response.json({items:[{id:channel,snippet:{title:'Fixture channel'},contentDetails:{relatedPlaylists:{uploads:'UU-fixture'}}}]});
    }
    assert.equal(target.pathname,'/youtube/v3/playlistItems');
    assert.equal(target.searchParams.get('playlistId'),'UU-fixture');
    return Response.json({items:uploads});
  };
  const saved = await confirmPublicWatch(owner,turn.conversationId,'upload-proposal',proposal,turn);
  assert.deepEqual(saved.publisherItemIds,[await uploadFingerprint('abcdefgh001')]);
  assert.equal((await get(owner,'source',saved.sourceId))!.content,'');
  assert.equal(telegramMessages.length,0);
  clock = saved.dueAt;
  uploads = [video('abcdefgh002','One new upload'),video('abcdefgh003','Unlisted secret','unlisted'),...uploads];
  const newUpload = await serviceWatchTick(owner,clock);
  assert.deepEqual(newUpload.result,{checked:1,notified:1});
  assert.equal(telegramMessages.length,1);
  assert.match(telegramMessages[0],/One new upload/);
  assert.match(telegramMessages[0],/youtube\.com\/watch\?v=abcdefgh002/);
  assert.doesNotMatch(telegramMessages[0],/Existing upload|Unlisted secret|TechCrunch/);
  const nextTime = async () => { clock = (await get(owner,'watch',saved.id))!.dueAt; };
  await nextTime();
  failure = true;
  assert.equal((await serviceWatchTick(owner,clock)).result.notified,0);
  assert.deepEqual((await get(owner,'watch',saved.id))!.publisherItemIds,await Promise.all(['abcdefgh001','abcdefgh002'].map(uploadFingerprint)));
  assert.equal((await get(owner,'source',saved.sourceId))!.content,'');
  await nextTime();
  failure = false;
  uploads[0].snippet.title='Renamed the same upload';
  assert.deepEqual((await serviceWatchTick(owner,clock)).result,{checked:1,notified:0});
  assert.equal(telegramMessages.length,1);
});

test('confirmed owner channel watch requires a verified push lease and sends one exact signed upload', {concurrency:false},async t=>{
  const {fake}=await fixture(t);
  let clock=Date.parse('2026-11-25T12:00:00.600Z');
  t.mock.method(Date,'now',()=>clock);
  runtimeEnv.SITE_ORIGIN='https://watch-push-fixture.chatgpt.site';
  runtimeEnv.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,43).toString('base64');
  t.after(()=>{delete runtimeEnv.SITE_ORIGIN;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;delete runtimeEnv.YOUTUBE_DATA_API_KEY;});
  await keySet('owner',owner);
  fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
  const {GET,POST}=await import('../app/api/[...path]/route.ts');
  const {uploadFingerprint}=await import('../lib/oron/youtube-uploads.ts');
  const {youtubePushAtom,youtubePushAtomEntry,youtubePushChallengeRequest,youtubePushSubscribeRequest,youtubePushUploadRequest}=await import('./youtube-websub-fixture.ts');
  const {maintainYouTubePush}=await import('../lib/oron/youtube-websub.ts');
  const {stopFollowup}=await import('../lib/oron/followups.ts');
  const channel='UC_x5XG1OV2P6uZZ5FSM9Ttw',chat='push-chat',other='push-other';
  for(const id of [chat,other])fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,owner,'conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),clock,clock);
  const identity=globalThis as Record<string,unknown>;
  t.after(()=>{delete identity.__oronAtomTestUser;});
  const post=(conversationId:string,message:string)=>POST(new Request('http://localhost/api/chat',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({message,requestId:crypto.randomUUID(),conversationId})}));
  assert.equal((await post(chat,'confirm watch')).status,401);
  identity.__oronAtomTestUser={userId:owner};
  const say=async(conversationId:string,message:string)=>{
    const response=await post(conversationId,message);
    const result=await response.json() as {error?:string;reply:{summary:string;followUp:string|null}};
    assert.equal(response.status,200,result.error);return result.reply;
  };
  const requests:ReturnType<typeof youtubePushSubscribeRequest>[]=[];
  let available=false;
  const previous=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input)!=='https://pubsubhubbub.appspot.com/')return previous(input,init);
    assert.equal(init?.method,'POST');
    assert.equal(init?.redirect,'manual');
    assert.equal(init?.credentials,'omit');
    const data=youtubePushSubscribeRequest(init?.body);
    assert.equal(data.topic,'https://www.youtube.com/xml/feeds/videos.xml?channel_id='+channel);
    requests.push(data);
    return new Response(null,{status:available?202:503});
  };
  const proposed=await say(chat,'Watch YouTube channel '+channel+' for new uploads hourly');
  assert.match(proposed.followUp||'',/confirm watch/i);
  assert.match(proposed.summary,/public videos published after YouTube verifies the subscription/);
  assert.doesNotMatch(proposed.summary,/latest 50/);
  identity.__oronAtomTestUser={userId:'other-owner'};assert.equal((await post(chat,'confirm watch')).status,403);
  identity.__oronAtomTestUser={userId:owner};
  const wrong=await say(other,'confirm watch');assert.match(wrong.summary,/no current watch proposal/i);
  assert.equal(requests.length,0);
  runtimeEnv.YOUTUBE_DATA_API_KEY='added-after-review';
  const confirmed=await say(chat,'confirm watch');assert.match(confirmed.summary,/YouTube watch saved.*after YouTube verifies/);
  assert.equal(requests.length,0);
  const watchId=String(fake.sqlite.prepare("SELECT id FROM records WHERE owner=? AND kind='watch'").get(owner)?.id);
  const state=async()=>(await get(owner,'watch',watchId))!;
  const tick=async()=>{clock=Math.max(clock,Number((await state()).dueAt));return (await serviceWatchTick(owner,clock)).result.notified;};

  assert.equal(await tick(),0);
  assert.equal(requests.length,1);
  assert.equal((await state()).lastCheckedAt,null);
  assert.match((await state()).lastCheckError,/subscription hub is unavailable/i);
  assert.deepEqual((await state()).publisherItemIds,[]);
  available=true;
  assert.equal(await tick(),0);
  assert.equal(requests.length,2);
  const denied=new URL(requests[1].callback);
  denied.searchParams.set('hub.mode','denied');
  denied.searchParams.set('hub.topic',requests[1].topic);
  denied.searchParams.set('hub.reason','Untrusted diagnostic');
  assert.equal((await GET(new Request(denied))).status,204);
  assert.equal((await GET(new Request(denied))).status,404);
  assert.equal(await tick(),0,'the first retry observes the denial and its backoff');
  assert.match((await state()).lastCheckError,/could not verify this channel/);
  assert.equal(requests.length,2);
  assert.equal(await tick(),0);
  assert.equal(requests.length,3);
  const subscription=requests.at(-1)!;
  assert.ok(subscription.secret);
  assert.equal(new URL(subscription.callback).origin,runtimeEnv.SITE_ORIGIN);
  const verify=(input?:{topic?:string;challenge?:string})=>GET(youtubePushChallengeRequest({...subscription,
   topic:input?.topic??subscription.topic,challenge:input?.challenge??'fixture-exact-proof',leaseSeconds:12000}));
  assert.equal((await verify({topic:subscription.topic+'x'})).status,404);
  const initial=await verify();
  assert.equal(initial.status,200);
  assert.equal(await initial.text(),'fixture-exact-proof');
  assert.equal((await verify()).status,200);

  const activation=clock;
  clock+=4000;
  const fresh=youtubePushAtomEntry(channel,{id:'abcdefgh002',title:'Fresh upload',published:new Date(clock-2000).toISOString()});
  const old=youtubePushAtomEntry(channel,{id:'abcdefgh003',title:'Old metadata update',published:new Date(activation-1000).toISOString(),updated:new Date(clock).toISOString()});
  const payload=youtubePushAtom(channel,[fresh,old],clock);
  const deliver=(secret=subscription.secret!,xml=payload)=>POST(youtubePushUploadRequest({callback:subscription.callback,secret,xml}));
  assert.equal((await deliver('invalid-signature')).status,204);
  assert.equal(fake.sqlite.prepare("SELECT json_array_length(data,'$.inbox') AS total FROM records WHERE kind='youtube-websub-lease'").get()?.total,0);
  assert.equal((await deliver(subscription.secret!,youtubePushAtom(channel,[fresh,fresh],clock))).status,400);
  assert.equal((await deliver()).status,204);
  assert.equal((await deliver()).status,204);
  assert.equal(telegramMessages.length,0,'the webhook never sends a chat message');
  assert.equal(await tick(),1);
  assert.equal(telegramMessages.length,1);
  assert.match(telegramMessages[0],/Fresh upload/);
  assert.doesNotMatch(telegramMessages[0],/Old metadata update/);
  assert.deepEqual((await state()).publisherItemIds,[await uploadFingerprint('abcdefgh002')]);

  const edited=youtubePushAtomEntry(channel,{id:'abcdefgh002',title:'Changed title',published:new Date(activation+2000).toISOString(),updated:new Date(clock).toISOString()});
  assert.equal((await deliver(subscription.secret!,youtubePushAtom(channel,[edited],clock))).status,204);
  assert.equal(await tick(),0);
  assert.equal(telegramMessages.length,1);
  const source=await get(owner,'source',(await state()).sourceId);
  assert.equal(source?.content,'');
  assert.equal(source?.youtubeMode,'push');

  await stopFollowup(owner,watchId);
  assert.deepEqual(await maintainYouTubePush(owner,clock),{processed:1});
  const unsubscribe=requests.at(-1)!;
  assert.equal(unsubscribe.mode,'unsubscribe');
  assert.equal(unsubscribe.secret,null);
  const closed=await GET(youtubePushChallengeRequest({...unsubscribe,leaseSeconds:undefined,challenge:'fixture-closed'}));
  assert.equal(closed.status,200);
  assert.equal(await closed.text(),'fixture-closed');
  assert.equal((await deliver()).status,404);
  assert.equal(telegramMessages.length,1);
  const keyed=await say(other,'Watch YouTube channel '+channel+' for new uploads hourly');
  assert.match(keyed.summary,/latest 50 public uploads/);
  delete runtimeEnv.YOUTUBE_DATA_API_KEY;
  const disconnected=await say(other,'confirm watch');
  assert.match(disconnected.summary,/YouTube Data API connection is unavailable/i);
  assert.equal(fake.sqlite.prepare("SELECT count(*) AS total FROM records WHERE owner=? AND kind='watch'").get(owner)?.total,1);
});

test('a continuous YouTube renewal keeps its mailbox and a lapsed lease starts a new cutoff',{concurrency:false},async t=>{
  const {fake}=await fixture(t);
  const start=Date.parse('2026-11-25T12:00:00Z');
  let clock=start;
  t.mock.method(Date,'now',()=>clock);
  runtimeEnv.SITE_ORIGIN='https://watch-push-fixture.chatgpt.site';
  runtimeEnv.TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,91).toString('base64');
  t.after(()=>{delete runtimeEnv.SITE_ORIGIN;delete runtimeEnv.TOKEN_ENCRYPTION_KEY;});
  await keySet('owner',owner);
  const channel='UC_x5XG1OV2P6uZZ5FSM9Ttw',feed=`youtube:${channel}` as const;
  const ref={scope:owner,watchId:'push-lifecycle',kind:'watch'} as const;
  const {put}=await import('../lib/oron/store.ts');
  await put(owner,'source',{provider:'publisher-feed',feedId:feed,status:'ready'},'lifecycle-source');
  await put(owner,'watch',{status:'active',condition:'publisher_feed',feedId:feed,sourceId:'lifecycle-source'},ref.watchId);
  const {readYouTubePushUploads,maintainYouTubePush,youtubeWebSubCallback,YouTubePushUnavailable}=await import('../lib/oron/youtube-websub.ts');
  const {youtubePushAtom,youtubePushAtomEntry,youtubePushChallengeRequest,youtubePushSubscribeRequest,youtubePushUploadRequest}=await import('./youtube-websub-fixture.ts');
  const requests:ReturnType<typeof youtubePushSubscribeRequest>[]=[];
  const prior=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input)!=='https://pubsubhubbub.appspot.com/')return prior(input,init);
    requests.push(youtubePushSubscribeRequest(init?.body));
    return new Response(null,{status:202});
  };
  const read=()=>readYouTubePushUploads(feed,clock,start,ref);
  const callback=(request:Request)=>youtubeWebSubCallback(request,channel,new URL(request.url).pathname.split('/').at(-1)!,clock);
  const confirm=(challenge:string)=>callback(youtubePushChallengeRequest({...requests.at(-1)!,challenge,leaseSeconds:4}));
  const send=(published:number)=>callback(youtubePushUploadRequest({callback:requests[0].callback,secret:requests[0].secret!,
    xml:youtubePushAtom(channel,[youtubePushAtomEntry(channel,{published:new Date(published).toISOString()})],clock)}));

  await assert.rejects(read(),YouTubePushUnavailable);
  assert.equal((await confirm('initial-proof')).status,200);
  clock=start+1500;
  assert.equal((await send(start+1000)).status,204);
  assert.equal((await read()).items.length,1);
  clock=start+2000;
  await maintainYouTubePush(owner,clock);
  await maintainYouTubePush(owner,clock);
  assert.equal(requests.length,2,'one durable renewal request');
  assert.equal(requests[1].callback,requests[0].callback);
  assert.equal(requests[1].secret,requests[0].secret);
  clock=start+2500;
  assert.equal((await confirm('continuous-renewal')).status,200);
  assert.equal((await read()).items.length,1,'renewal preserves the contiguous inbox');

  clock=start+7000;
  assert.equal((await send(start+1000)).status,404,'an expired lease cannot write');
  await assert.rejects(read(),YouTubePushUnavailable);
  assert.equal(requests.length,3);
  assert.equal((await confirm('new-verification')).status,200);
  assert.equal((await read()).items.length,0);
  clock=start+8000;
  assert.equal((await send(start+1000)).status,204);
  assert.equal((await read()).items.length,0,'a replay predating the new verification stays excluded');
  assert.equal((await send(start+7500)).status,204);
  assert.equal((await read()).items.length,1);
  assert.equal(fake.sqlite.prepare("SELECT count(*) AS count FROM records WHERE kind='youtube-websub-lease'").get()?.count,1);
});

for(const mode of ['ecb','sec'] as const) {
  test(mode+' official news lookup, same-chat confirmation and one new release alert',{concurrency:false},async t=>{
    const {fake}=await fixture(t);
    let clock=Date.parse('2026-11-25T12:00:00Z');
    t.mock.method(Date,'now',()=>clock);
    fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
    fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('news-chat',owner,'conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),clock,clock);
    const {ask}=await import('../lib/oron/agent.ts');
    const {executeTurn}=await import('../lib/oron/turns.ts');
    const run=(key:string,message:string)=>executeTurn({owner,conversationId:'news-chat',key,requestHash:key,channel:'web'},turn=>ask(owner,message,false,undefined,'news-chat',{turn,deferMemoryJob:true}));
    runtimeEnv.SEC_CONTACT_EMAIL='fixture@example.invalid';
    t.after(()=>{delete runtimeEnv.SEC_CONTACT_EMAIL;});
    const previous=globalThis.fetch;
    const original='2026-11-24T10:00:00Z';
    const entries=[original];
    const issuer='https://www.ecb.europa.eu';
    globalThis.fetch=async(input,init)=>{
      const url=new URL(String(input));
      if(mode==='ecb' && url.origin===issuer) return new Response('<rss><channel><title>ECB</title>'+entries.map((date,i)=>'<item><title>ECB release '+i+'</title><link>'+issuer+'/press/release'+i+'.html</link><pubDate>'+new Date(date).toUTCString()+'</pubDate></item>').join('')+'</channel></rss>',{headers:{'content-type':'application/rss+xml'}});
      if(mode==='sec' && url.hostname==='data.sec.gov') return Response.json({cik:'320193',tickers:['AAPL'],filings:{recent:{form:entries.map(()=> '8-K'),accessionNumber:entries.map((_,i)=>'0000320193-26-00000'+i),acceptanceDateTime:entries}}});
      return previous(input,init);
    };
    const name=mode==='ecb'?'ECB market news':'AAPL SEC filings';
    const lookup=await run('news-read','Show the latest '+name);assert.ok(lookup.kind==='completed');
    assert.match(lookup.result.reply.sections[0]?.items[0],/2026-11-24/);
    assert.equal(lookup.result.reply.sources.length,1);
    clock+=100;
    const proposed=await run('news-proposal','Watch '+name+' hourly');assert.ok(proposed.kind==='completed');assert.match(proposed.result.reply.followUp||'',/confirm watch/i);
    clock+=100;
    const saved=await run('news-confirm','confirm watch');assert.ok(saved.kind==='completed');assert.match(saved.result.reply.summary,/Market watch saved/);
    assert.equal(telegramMessages.length,0);
    clock+=3_600_001;entries.push(new Date(clock-200).toISOString());
    assert.equal((await serviceWatchTick(owner,clock)).result.notified,1);
    assert.match(telegramMessages[0],mode==='ecb'?/ECB release 1/:/Apple \(AAPL\) filed Form 8-K/);
    assert.match(telegramMessages[0],mode==='ecb'?/ecb\.europa\.eu\/press\/release1/:/0000320193-26-000001-index\.htm/);
    clock+=3_600_001;assert.equal((await serviceWatchTick(owner,clock)).result.notified,0);
    assert.equal(telegramMessages.length,1);
  });
}

test('ECB rate from chat establishes a silent baseline, then alerts only on fresh crossings', {concurrency:false},async t=>{
  const {fake}=await fixture(t);
  let clock=Date.parse('2026-11-23T17:00:00Z');
  t.mock.method(Date,'now',()=>clock);
  fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
  fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('market-chat',owner,'conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),clock,clock);
  const {ask}=await import('../lib/oron/agent.ts');
  const {executeTurn}=await import('../lib/oron/turns.ts');
  const run=(key:string,message:string)=>executeTurn({owner,conversationId:'market-chat',key,requestHash:key,channel:'web'},turn=>ask(owner,message,false,undefined,'market-chat',{turn,deferMemoryJob:true}));
  const previous=globalThis.fetch;
  let asOf='2026-11-23',value='1.09';
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    if(url.hostname!=='data-api.ecb.europa.eu')return previous(input,init);
    assert.equal(url.pathname,'/service/data/EXR/D.USD.EUR.SP00.A');
    return new Response('KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS\nEXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,'+asOf+','+value+',A',{headers:{'content-type':'text/csv'}});
  };
  const lookup=await run('fx-read','What is the EUR/USD reference rate?');
  assert.ok(lookup.kind==='completed');
  assert.match(lookup.result.reply.summary,/1\.09 USD per euro on 2026-11-23/);
  assert.equal(lookup.result.reply.sources[0]?.url,'https://data.ecb.europa.eu/data/datasets/EXR/EXR.D.USD.EUR.SP00.A');
  clock+=100;
  const proposal=await run('fx-proposal','Watch EUR/USD above 1.10 USD daily');
  assert.ok(proposal.kind==='completed');
  assert.match(proposal.result.reply.summary,/EUR\/USD daily reference rate crossing above 1.1 USD per EUR/);
  clock+=100;
  const saved=await run('fx-confirm','confirm watch');
  assert.ok(saved.kind==='completed');assert.match(saved.result.reply.summary,/Market watch saved/);
  const watch=fake.sqlite.prepare("SELECT id FROM records WHERE owner=? AND kind='watch'").get(owner);
  assert.ok(typeof watch?.id==='string');
  assert.equal(telegramMessages.length,0);
  const change=async(day:string,snapshotDay:string,observed:string)=>{
    clock=Date.parse(day+'T17:01:00Z')+Number(day.slice(-2))*1000;asOf=snapshotDay;value=observed;
    return (await serviceWatchTick(owner,clock)).result.notified;
  };
  assert.equal(await change('2026-11-24','2026-11-24','1.11'),1);
  assert.match(telegramMessages[0],/1\.11 USD per EUR · as of 2026-11-24/);
  assert.equal(await change('2026-11-25','2026-11-23','1.00'),0);
  assert.deepEqual((await get(owner,'watch',watch.id))?.publisherItemIds,['fx:2026-11-24:hit:1.11']);
  assert.equal(await change('2026-11-26','2026-11-26','1.12'),0);
  assert.equal(await change('2026-11-27','2026-11-27','1.10'),0);
  assert.equal(await change('2026-11-28','2026-11-27','1.10'),0);
  assert.equal(await change('2026-11-30','2026-11-30','1.13'),1);
  assert.equal(telegramMessages.length,2);
});

test('sports chat confirms an exact team and scheduler alerts once for final scores, corrections and reschedules', {concurrency:false}, async t => {
  const {fake, now} = await fixture(t);
  let clock = nextDaytime(now);
  t.mock.method(Date, 'now', () => clock);
  fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
  fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('sport-chat', owner, 'conversation', JSON.stringify({title:'New chat',preview:'',messageCount:0}), clock, clock);
  const {ask} = await import('../lib/oron/agent.ts');
  const {executeTurn} = await import('../lib/oron/turns.ts');
  const run=(key:string,message:string)=>executeTurn({owner,conversationId:'sport-chat',key,requestHash:key,channel:'web'},turn=>ask(owner,message,false,undefined,'sport-chat',{turn,deferMemoryJob:true}));
  const team1={teamId:2617,teamName:'FC Arsenal',shortName:'Arsenal'};
  const team2={teamId:123,teamName:'City'};
  const season = new Date().getUTCFullYear() - (new Date().getUTCMonth()<6?1:0);
  const league={leagueId:5996,leagueSeason:String(season),leagueShortcut:'pl',sport:{sportId:1}};
  const originalKickoff=new Date(clock+7*86_400_000).toISOString();
  const nextMatch={...league,matchID:333,team1,team2,matchDateTimeUTC:originalKickoff,matchIsFinished:false};
  const fullTime={resultTypeID:2,resultTypeKind:'After90Minutes',pointsTeam1:2,pointsTeam2:1};
  const lastMatch={...nextMatch,matchID:222,matchDateTimeUTC:new Date(clock-86_400_000).toISOString(),matchResults:[fullTime]};
  const previous=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    if(url.hostname!=='api.openligadb.de')return previous(input,init);
    if(url.pathname==='/getavailableleagues/'+season)return Response.json([league]);
    if(url.pathname==='/getavailableteams/pl/'+season)return Response.json([team1,team2]);
    if(url.pathname==='/getnextmatchbyleagueteam/5996/2617')return Response.json(nextMatch);
    assert.equal(url.pathname,'/getlastmatchbyleagueteam/5996/2617');
    return Response.json(lastMatch);
  };
  const proposed=await run('sports-request','Watch Arsenal fixtures and final scores in the Premier League hourly');
  assert.ok(proposed.kind==='completed');
  assert.match(proposed.result.reply.summary,/FC Arsenal.*Premier League.*fixture changes and final scores.*60 minutes.*OpenLigaDB/);
  assert.equal(fake.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='watch'").get(owner)?.n,0);
  clock+=100;
  const confirmed=await run('sports-confirm','confirm watch');
  assert.ok(confirmed.kind==='completed');
  assert.match(confirmed.result.reply.summary,/watch saved/i);
  const row=fake.sqlite.prepare("SELECT id FROM records WHERE owner=? AND kind='watch'").get(owner);
  assert.ok(typeof row?.id==='string');
  const id=row.id;
  const first=await get(owner,'watch',id);
  assert.deepEqual(first?.publisherItemIds,['fixture:333:'+originalKickoff]);
  assert.equal(telegramMessages.length,0);
  const tick=async()=>{clock=(await get(owner,'watch',id))!.dueAt;return (await serviceWatchTick(owner,clock)).result;};
  lastMatch.matchIsFinished=true;
  assert.deepEqual(await tick(),{checked:1,notified:1});
  assert.match(telegramMessages[0],/FC Arsenal 2–1 City/);
  assert.match(telegramMessages[0],/getmatchdata\/222/);
  assert.match(telegramMessages[0],/OpenLigaDB · ODbL 1.0/);
  assert.deepEqual(await tick(),{checked:1,notified:0});
  fullTime.pointsTeam1=1;
  nextMatch.matchDateTimeUTC=new Date(clock+5*86_400_000).toISOString();
  assert.deepEqual(await tick(),{checked:1,notified:1});
  assert.match(telegramMessages[1],/FC Arsenal 1–1 City/);
  assert.match(telegramMessages[1],/Fixture: FC Arsenal v City/);
  fullTime.pointsTeam1=2;
  nextMatch.matchDateTimeUTC=originalKickoff;
  assert.deepEqual(await tick(),{checked:1,notified:1});
  assert.match(telegramMessages[2],/FC Arsenal 2–1 City/);
  assert.deepEqual(await tick(),{checked:1,notified:0});
  assert.equal(telegramMessages.length,3);
});

test('normal venue chat reads original event links, confirms a silent baseline and schedules only evidence-backed changes', {concurrency:false},async t=>{
  const {fake,now}=await fixture(t);let clock=nextDaytime(now);t.mock.method(Date,'now',()=>clock);
  // Remove only generated records from the isolated fixture database.
  fake.sqlite.prepare('DELETE FROM records WHERE owner=?').run(owner);
  const chat='venue-chat';
  fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(chat,owner,'conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),clock,clock);
  const {ask}=await import('../lib/oron/agent.ts');const {executeTurn}=await import('../lib/oron/turns.ts');
  const {vortexFeed}=await import('../lib/oron/vortex-events.ts');
  const {venueEvent,venueResponse}=await import('./vortex-calendar-fixture.ts');
  const run=(key:string,message:string)=>executeTurn({owner,conversationId:chat,key,requestHash:key,channel:'web'},turn=>ask(owner,message,false,undefined,chat,{turn,deferMemoryJob:true}));
  const setup=clock;const date=setup+7*86400000;let time=date;let cancelled=false,more=false,outage=false;
  const read=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input)!==vortexFeed)return read(input,init);
    if(outage)return new Response('temporarily unavailable',{status:503});
    const rows=[venueEvent(123,'Alice Smith Quartet',time,setup-86400000,clock,cancelled?'STATUS:CANCELLED':'')];
    if(more)rows.push(venueEvent(124,'Alice Smith Trio',date,setup+15*60000,clock),venueEvent(125,'Bob Jones',date,setup+15*60000,clock),venueEvent(126,'Alice Smith historical',date,setup-86400000,clock));
    return venueResponse(rows);
  };
  const lookup=await run('venue_lookup','Show me gigs by Alice Smith at Vortex Jazz Club');
  assert.ok(lookup.kind==='completed');assert.match(lookup.result.reply.summary,/Vortex Jazz Club/);
  assert.deepEqual(lookup.result.reply.sources.map(s=>s.url),['https://www.vortexjazz.co.uk/event/event-123/']);
  clock+=100;const proposed=await run('venue_proposal','Watch events at Vortex Jazz Club for Alice Smith hourly');
  assert.ok(proposed.kind==='completed');assert.match(proposed.result.reply.summary,/60 minutes.*Alice Smith.*Confirm/);
  assert.equal(fake.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner=? AND kind='watch'").get(owner)?.n,0);
  clock+=100;const confirmed=await run('venue_confirm','confirm watch');assert.ok(confirmed.kind==='completed');assert.match(confirmed.result.reply.summary,/Vortex Jazz Club watch saved/);
  const row=fake.sqlite.prepare("SELECT id FROM records WHERE owner=? AND kind='watch'").get(owner);assert.ok(typeof row?.id==='string');const id=row.id;
  const tick=async()=>{clock=(await get(owner,'watch',id))!.dueAt;return (await serviceWatchTick(owner,clock)).result.notified;};
  assert.equal(telegramMessages.length,0);assert.equal(await tick(),0);
  more=true;assert.equal(await tick(),1);assert.equal(await tick(),0);
  assert.match(telegramMessages[0],/New listing · Alice Smith Trio/);assert.match(telegramMessages[0],/\/event\/event-124\//);assert.doesNotMatch(telegramMessages[0],/Bob Jones|historical|£/);
  time+=3600000;outage=true;assert.equal(await tick(),0);outage=false;assert.equal(await tick(),1);
  assert.match(telegramMessages[1],/Time changed from/);assert.match(telegramMessages[1],/calendar start/);assert.match(telegramMessages[1],/\/event\/event-123\//);
  cancelled=true;assert.equal(await tick(),1);assert.match(telegramMessages[2],/Cancelled · Alice Smith Quartet/);assert.equal(await tick(),0);
});

test('preview does not advance the baseline and automatic service checks send newly changed qualifying facts once', { concurrency: false }, async t => {
  const { fake, now } = await fixture(t);
  const daytime = nextDaytime(now);
  t.mock.method(Date,'now',()=>daytime);
  scheduleTarget(fake,daytime);
  const preview = await runPublicWatchNow(owner, 'watch-target', {}, daytime);
  assert.equal(preview.notified, false);
  assert.equal(preview.matchCount, 4);
  assert.equal((await get(owner,'watch','watch-target'))?.observationVersion,0);
  const changed = await serviceWatchTick(owner,daytime+60_000);
  assert.deepEqual(changed.result,{checked:1,notified:1}, String(changed.error));
  assert.equal(telegramMessages.length,1);
  assert.match(telegramMessages[0]!, /New or changed search results/);
  const next=(await get(owner,'watch','watch-target'))?.dueAt;
  assert.equal(typeof next,'number');
  t.mock.method(Date,'now',()=>next);
  const duplicate = await serviceWatchTick(owner,next);
  assert.deepEqual(duplicate.result,{checked:1,notified:0});
  assert.equal(telegramMessages.length,1,'unchanged facts do not repeat an automatic alert');
});

test('an event watch with missing event dates returns partial coverage and sends no match alert', { concurrency: false }, async t => {
  const searchQuery = 'Monitor London pop-up markets in November 2026 across multiple independent organizer and venue sources; alert me when exact event dates, locations, prices or ticketing change.';
  const { fake, now } = await fixture(t, [], searchQuery);
  const daytime=nextDaytime(now);
  t.mock.method(Date,'now',()=>daytime);
  scheduleTarget(fake,daytime);
  const result = await serviceWatchTick(owner,daytime);
  assert.deepEqual(result.result,{checked:1,notified:0});
  assert.equal(telegramMessages.length, 0);
  const source = await get(owner, 'source', 'source-target');
  assert.match(String(source?.partialReason), /event date/i, 'missing required facts are persisted as a coverage limitation');
  const watch = await get(owner, 'watch', 'watch-target');
  assert.equal(watch?.monitorState, 'partial');
});

test('run-now preview exposes the exact event date and price unit for a qualifying citation-linked event', { concurrency: false }, async t => {
  const searchQuery = 'Monitor Salad Days London pop-up market for 8 November 2026; alert me if the entry price changes.';
  const { now } = await fixture(t, [], searchQuery, true);
  const result = await runPublicWatchNow(owner, 'watch-target', {}, now);
  assert.equal(result.checked, true);
  assert.equal(result.matchCount, 4, `runner reason: ${result.reason}; search calls: ${fetchCount}`);
  assert.equal(result.preview?.[0]?.eventDate, '2026-11-08T00:00:00.000Z');
  assert.equal(result.preview?.[0]?.price?.unit, 'one_time');
  assert.equal(result.notified, false, 'a baseline preview never sends Telegram');
  assert.equal(telegramMessages.length, 0);
});

test('the 240-second watch lease fences an overlapping run after the old 60-second window', { concurrency: false }, async t => {
  const { now } = await fixture(t);
  let entered!: () => void;
  let release!: () => void;
  const enteredSearch = new Promise<void>(resolve => { entered = resolve; });
  const releaseSearch = new Promise<void>(resolve => { release = resolve; });
  holdFirstSearch = { entered, release: releaseSearch };
  const first = runPublicWatchNow(owner, 'watch-target', {}, Date.now());
  let enteredTimeout!: ReturnType<typeof setTimeout>;
  await Promise.race([enteredSearch, new Promise<void>((_, reject) => { enteredTimeout = setTimeout(() => reject(new Error('The mocked search did not reach its overlap barrier within 10 seconds.')), 10_000); })])
    .finally(() => clearTimeout(enteredTimeout));
  const overlapping = await runPublicWatchNow(owner, 'watch-target', {}, Date.now() + 61_000);
  assert.equal(overlapping.checked, false);
  assert.match(overlapping.reason, /already checking/i);
  assert.equal(fetchCount, 1, 'the second run must not reach OpenAI after 61 seconds');
  release();
  holdFirstSearch = null;
  const completed = await first;
  assert.equal(completed.checked, true);
  assert.equal(fetchCount, 1);
  assert.equal(now > 0, true);
});

test('publisher run-now preserves TechCrunch title, canonical article link and attribution while omitting stale or undated items', { concurrency: false }, async t => {
  const { fake, now } = await fixture(t);
  const freshDate = new Date(now - 24 * 60 * 60_000).toUTCString();
  publisherFeedContentType = 'application/atom+xml; charset=utf-8';
  publisherFeedBody = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>TechCrunch</title>'
    + '<entry><id>tc-fresh</id><title>Gen Z student housing startup raises seed round</title><link rel="alternate" href="https://techcrunch.com/2026/10/28/student-housing-startup/?utm_source=rss#story"/><summary>A new rental marketplace for students.</summary><updated>' + freshDate + '</updated></entry>'
    + '<entry><id>tc-old</id><title>Old student housing story</title><link rel="alternate" href="https://techcrunch.com/2025/01/01/old-housing/"/><published>2025-01-01T10:00:00Z</published><updated>2025-01-01T10:00:00Z</updated></entry>'
    + '<entry><id>tc-undated</id><title>Undated student housing story</title><link rel="alternate" href="https://techcrunch.com/2026/10/28/undated-housing/"/><summary>Recently appeared but no publisher timestamp.</summary></entry>'
    + '</feed>';
  const feedUrl = 'https://techcrunch.com/feed/';
  const startedAt = now - 7 * 24 * 60 * 60_000;
  const source = { provider: 'publisher-feed', feedId: 'techcrunch', title: 'TechCrunch', url: feedUrl, content: JSON.stringify({ feedId: 'techcrunch', feedTitle: 'TechCrunch', feedUrl, checkedAt: startedAt, items: [], coverage: 'Latest TechCrunch RSS items only.' }), status: 'ready', accessStatus: 'available', revision: 1, syncedAt: startedAt, syncMode: 'watch-only', coverage: 'Latest TechCrunch RSS items only.' };
  const watch = { title: 'TechCrunch student housing', detail: source.coverage, kind: 'watch', condition: 'publisher_feed', feedId: 'techcrunch', query: null, sourceUrl: feedUrl, sourceId: 'source-techcrunch', startedAt, intervalMinutes: 60, status: 'active', monitorState: 'watching', publisherItemIds: [] };
  const insert = (id: string, kind: string, data: unknown, createdAt: number) => fake.sqlite.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, owner, kind, JSON.stringify(data), createdAt, now);
  insert('source-techcrunch', 'source', source, startedAt);
  insert('watch-techcrunch', 'watch', watch, startedAt);

  const preview = await runPublicWatchNow(owner, 'watch-techcrunch', {}, now);
  assert.equal(preview.matchCount,1);
  assert.equal(preview.notified,false);
  assert.equal(telegramMessages.length,0);
  const result = await runPublicWatchNow(owner, 'watch-techcrunch', { sendDigest: true }, now);
  assert.equal(result.checked, true);
  assert.equal(result.notified, true);
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.preview?.map(item => item.title), ['Gen Z student housing startup raises seed round']);
  assert.equal(result.preview?.[0]?.url, 'https://techcrunch.com/2026/10/28/student-housing-startup/');
  assert.equal(result.preview?.[0]?.publishedAt, null, 'updatedAt-only feed items must not be presented as publication-dated');
  assert.equal(result.preview?.[0]?.evidenceLevel, 'publisher_feed');
  assert.match(telegramMessages[0]!, /TechCrunch/);
  assert.match(telegramMessages[0]!, /Gen Z student housing startup raises seed round/);
  assert.match(telegramMessages[0]!, /https:\/\/techcrunch\.com\/2026\/10\/28\/student-housing-startup\//);
  assert.match(telegramMessages[0]!, /TechCrunch RSS/);
  assert.doesNotMatch(telegramMessages[0]!, /Published:/, 'the digest must not relabel updatedAt as publication time');
  assert.doesNotMatch(telegramMessages[0]!, /Old student housing story|Undated student housing story/);
});

test('an overnight search match remains available for the morning service tick', async t=>{
  const {fake,now}=await fixture(t);
  const {localDateTime,quietHoursEnd,zonedTimeToUtc}=await import('../lib/oron/schedule-time.ts');
  const zone='Europe/London',hours={start:'22:00',end:'07:00'};
  const day=localDateTime(nextDaytime(now),zone).date;
  const evening=zonedTimeToUtc(day,'22:15',zone);
  const morning=quietHoursEnd(evening,zone,hours);
  let clock=evening;
  t.mock.method(Date,'now',()=>clock);
  scheduleTarget(fake,evening);
  assert.deepEqual((await serviceWatchTick(owner,clock)).result,{checked:1,notified:0});
  const pending=await get(owner,'watch','watch-target');
  assert.equal(pending?.dueAt,morning);
  assert.equal(pending?.observationVersion,0);
  assert.equal(pending?.searchSnapshot.items.length,0,'quiet hours never consume the unseen match');
  assert.equal(telegramMessages.length,0);
  clock=morning;
  assert.deepEqual((await serviceWatchTick(owner,clock)).result,{checked:1,notified:1});
  assert.equal(telegramMessages.length,1);
  assert.match(telegramMessages[0]!,/New or changed search results/);
  assert.match(telegramMessages[0]!,/GBP 74\.99/);
  assert.match(telegramMessages[0]!,/https:\/\/shop1\.example\.com\/nike-air-max-90/);
});

test('a scheduled search follows the owner timezone and releases a deferred match when quiet hours change', async t => {
  const { fake, now } = await fixture(t);
  const { setBriefPreferences } = await import('../lib/oron/scheduling.ts');
  const { localDateTime, zonedTimeToUtc } = await import('../lib/oron/schedule-time.ts');
  const zone = 'America/New_York';
  const tomorrow = localDateTime(now + 86400000, zone).date;
  const clock = zonedTimeToUtc(tomorrow, '14:15', zone);
  t.mock.method(Date, 'now', () => clock);
  scheduleTarget(fake, clock);
  await setBriefPreferences(owner, { timeZone: zone, quietHours: { start: '14:00', end: '15:30' } });
  assert.deepEqual((await serviceWatchTick(owner, clock)).result, { checked: 1, notified: 0 });
  const held = await get(owner, 'watch', 'watch-target');
  assert.equal(held?.dueAt, zonedTimeToUtc(tomorrow, '15:30', zone));
  assert.equal(held?.observationVersion, 0);
  assert.equal(telegramMessages.length, 0);
  await setBriefPreferences(owner, { quietHours: { start: '01:00', end: '06:00' } });
  assert.deepEqual((await serviceWatchTick(owner, clock + 60000)).result, { checked: 1, notified: 1 });
  assert.deepEqual((await serviceWatchTick(owner, clock + 120000)).result, { checked: 0, notified: 0 });
  assert.equal(telegramMessages.length, 1);
});

test('student confirms a topic-filtered WordPress.com blog, holds alerts during quiet hours, and stops delivery on revocation', {concurrency:false}, async t => {
  const {fake} = await fixture(t);
  // Isolate this journey from the other synthetic watches installed by the shared fixture.
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','paused') WHERE owner=? AND kind='watch'").run(owner);
  let clock = Date.parse('2026-11-25T16:05:00Z');
  t.mock.method(Date,'now',() => clock);
  const {setBriefPreferences} = await import('../lib/oron/scheduling.ts');
  await setBriefPreferences(owner,{timeZone:'Europe/London',quietHours:{start:'17:00',end:'18:00'}});
  const chat = 'wordpress-student-chat';
  fake.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(chat,owner,'conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),clock,clock);
  const {ask} = await import('../lib/oron/agent.ts');
  const {executeTurn} = await import('../lib/oron/turns.ts');
  const run = (key:string,message:string) => executeTurn({owner,conversationId:chat,key,requestHash:key,channel:'web'},turn => ask(owner,message,false,undefined,chat,{turn,deferMemoryJob:true}));
  const fallback = globalThis.fetch;
  let wordpressReads = 0, identity = 42;
  const post = (id:number,title:string,excerpt:string,published=clock) => ({ID:id,site_ID:42,type:'post',status:'publish',password:'',title,excerpt,date:new Date(published).toISOString(),URL:'https://student-journal.example/'+id});
  let posts = [post(1,'Existing AI policy announcement','')];
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let hold = false;
  globalThis.fetch = async (input,init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://public-api.wordpress.com') return fallback(input,init);
    wordpressReads++;
    if (url.pathname.endsWith('campusjournal.wordpress.com')) return Response.json({ID:identity,name:'Student Journal',URL:'https://student-journal.example'});
    assert.equal(url.pathname,'/rest/v1.1/sites/42/posts/');
    if (hold) {started.resolve(); await finish.promise;}
    return Response.json({posts});
  };
  const proposal = await run('wp-proposal','Watch https://campusjournal.wordpress.com/ for posts about AI policy hourly');
  assert.ok(proposal.kind==='completed');
  assert.match(proposal.result.reply.summary,/20 public posts.*AI policy/);
  assert.match(proposal.result.reply.followUp || '',/confirm watch/i);
  assert.equal(wordpressReads,0);
  const consent = await run('wp-confirm','confirm watch');
  assert.ok(consent.kind==='completed');
  assert.match(consent.result.reply.summary,/WordPress.com watch saved.*AI policy/);
  const watch = fake.sqlite.prepare("SELECT id,data FROM records WHERE owner=? AND kind='watch' AND json_extract(data,'$.feedId')=?").get(owner,'wpcom:campusjournal')!;
  const saved = JSON.parse(String(watch.data));
  assert.equal(saved.query,'AI policy');
  assert.deepEqual(saved.publisherItemIds,['42/1']);
  assert.equal((await get(owner,'source',saved.sourceId))?.wordPressSiteId,42);
  assert.equal(telegramMessages.length,0);
  clock = saved.dueAt;
  posts = [post(2,'Consultation opens','A draft AI policy for students.'),post(3,'A policy for studio classes','AI appears elsewhere'),post(4,'AI policy from before this watch','',clock-86_400_000),...posts];
  const beforeQuiet = wordpressReads;
  const quiet = await serviceWatchTick(owner,clock);
  assert.equal(quiet.result.notified,0);
  assert.equal(wordpressReads,beforeQuiet);
  clock = Number((await get(owner,'watch',String(watch.id)))!.dueAt);
  assert.equal(clock,Date.parse('2026-11-25T18:00:00Z'));
  assert.equal((await serviceWatchTick(owner,clock)).result.notified,1);
  assert.match(telegramMessages[0],/New WordPress.com posts/);
  assert.match(telegramMessages[0],/Student Journal/);
  assert.match(telegramMessages[0],/Consultation opens/);
  assert.match(telegramMessages[0],/https:\/\/student-journal\.example\/2/);
  assert.match(telegramMessages[0],/WordPress.com public posts API/);
  assert.doesNotMatch(telegramMessages[0],/TechCrunch| RSS|Existing AI|studio classes|before this watch/);
  const next = async () => { clock = Number((await get(owner,'watch',String(watch.id)))!.dueAt); };
  await next();
  posts[0] = {...posts[0]!,title:'Renamed consultation'};
  assert.equal((await serviceWatchTick(owner,clock)).result.notified,0);
  await next();
  identity = 99;
  assert.equal((await serviceWatchTick(owner,clock)).result.notified,0);
  assert.equal((await get(owner,'source',saved.sourceId))?.wordPressSiteId,42);
  await next();
  identity = 42;
  hold = true;
  posts.unshift(post(5,'AI policy follow-up',''));
  const inFlight = serviceWatchTick(owner,clock);
  await started.promise;
  fake.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id=? AND owner=?").run(saved.sourceId,owner);
  finish.resolve();
  assert.equal((await inFlight).result.notified,0);
  assert.equal(telegramMessages.length,1);
  assert.equal((await runPublicWatchNow(owner,String(watch.id),{sendDigest:true},clock+1)).notified,false);
  assert.equal(telegramMessages.length,1);
});
