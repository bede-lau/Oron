import assert from 'node:assert/strict';
import test from 'node:test';
import { env } from 'cloudflare:workers';
import { studentFixture } from './student-workspace-fixture.ts';

const fixturePage = 'https://garden.example.test/growing';
const browserOutputs = [
  { raw: 'The basil has sprouted. Sources: https://garden.example.test/note', expected: 'The basil has sprouted' },
  { raw: 'The basil has sprouted (Citations: https://garden.example.test/note )', expected: 'The basil has sprouted' },
  { raw: 'The basil has sprouted [References: www.garden.example.test/note ]', expected: 'The basil has sprouted' },
  { raw: 'The basil has sprouted Links: https://garden.example.test/a https://garden.example.test/b', expected: 'The basil has sprouted' },
  { raw: 'The basil has sprouted. Sources: [Garden handbook](https://garden.example.test/handbook)', expected: 'The basil has sprouted. Sources: Garden handbook' },
  { raw: 'The basil has sprouted. Sources: the first seed tray.', expected: 'The basil has sprouted. Sources: the first seed tray' },
];

for (const includeSource of [false, true]) {
 test(`Browser result delivery removes only empty citations with source reporting ${includeSource}`, async t => {
  const fixture = studentFixture();
  t.after(fixture.close);
  const { deliverComputerReadResults } = await import('../lib/oron/computer/telegram-delivery.ts');
  const { COMPUTER_CHAT_DISPATCH } = await import('../lib/oron/computer/chat.ts');
  const { TURN_KIND } = await import('../lib/oron/turn-guard.ts');
  const now = Date.parse('2026-11-25T13:00:00Z');
  const owner = 'private-owner';
  const pair = { chatId: '101', userId: '101' };
  Object.assign(env, {
   COMPUTER_EXECUTOR: 'on',
   COMPUTER_EXECUTOR_URL: 'https://browser-fixture.example.test',
   COMPUTER_EXECUTOR_SECRET: 'public fixture value used only for local signing',
  });
  fixture.sqlite.exec('CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY, status TEXT NOT NULL)');
  fixture.sqlite.prepare('INSERT INTO keys VALUES (?,?,?)')
   .run('settings:' + owner, JSON.stringify({ telegramChatId: pair.chatId, telegramUserId: pair.userId }), now);
  const insert = fixture.sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,?,?)');
  const put = (id: string, kind: string, data: object) => insert.run(id, owner, kind, JSON.stringify(data), now, now);
  const read = fixture.sqlite.prepare("SELECT json_extract(data,'$.delivery') AS state FROM records WHERE id=?");
  const observedRequests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
   const url = new URL(String(input));
   assert.equal(url.origin, 'https://browser-fixture.example.test');
   assert.equal(url.pathname, '/job');
   assert.equal(init?.method, 'GET');
   const id = url.searchParams.get('id') ?? '';
   const index = Number(id.replace('fixture-job-', ''));
   assert.ok(Number.isInteger(index) && index >= 0 && index < browserOutputs.length);
   observedRequests.push(id);
   return Response.json({ job: {
    id, kind: 'general', status: 'done', site: 'garden.example.test', result: { summary: browserOutputs[index].raw },
   } });
  });
  for (const [index, { expected }] of browserOutputs.entries()) {
   const jobId = 'fixture-job-' + index;
   const turnId = 'fixture-turn-' + index;
   const dispatchId = 'fixture-dispatch-' + index;
   const conversationId = 'fixture-conversation-' + index;
   const messageId = 'fixture-reply-' + index;
   const userMessageId = 'fixture-request-' + index;
   const updateId = 100 + index;
   fixture.sqlite.prepare("INSERT INTO telegram_updates VALUES (?, 'done')").run(updateId);
   put(conversationId, 'conversation', {});
   put(messageId, 'message', { content: { computerJobId: jobId } });
   put(userMessageId, 'message', {});
   put(turnId, TURN_KIND, { conversationId, messageId, userMessageId, channel: 'telegram', status: 'succeeded', privacyRevision: 0 });
   put(dispatchId, COMPUTER_CHAT_DISPATCH, { jobId, turnId, startUrl: fixturePage, delivery: 'pending', telegram: { ...pair, updateId, includeSource } });

   const sent: { text: string; binding: typeof pair }[] = [];
   const send = async (text: string, binding: typeof pair) => { sent.push({ text, binding }); };
   await deliverComputerReadResults(owner, now, send, jobId);
   assert.deepEqual(sent, [{ text: includeSource ? expected + '\n\nPage requested: ' + fixturePage : expected, binding: pair }]);
   assert.equal(read.get(dispatchId)?.state, 'sent');
   await deliverComputerReadResults(owner, now, send, jobId);
   assert.equal(sent.length, 1);
  }
  assert.deepEqual(observedRequests, browserOutputs.map((_, index) => 'fixture-job-' + index));
 });
}

for (const excluded of [0, 1, 6, 19, 20]) {
 test(`Lemmy review describes its provider window with ${excluded} excluded results`, async () => {
  const { observeStudentLemmy } = await import('../lib/oron/student-lemmy-watch.ts');
  const { studentFeedCoverage } = await import('../lib/oron/student-watch-feeds.ts');
  const home = 'https://lemmy.world/c/gardening';
  const community = {
   id: 4301, name: 'gardening', title: 'Gardening', actor_id: home, local: true,
   visibility: 'Public', deleted: false, removed: false, hidden: false, nsfw: false,
  };
  const published = '2026-12-01T10:00:00Z';
  const now = Date.parse('2026-12-02T12:00:00Z');
  const filtered = [{ local: false }, { removed: true }, { deleted: true }, { nsfw: true }];
  const posts = Array.from({ length: 20 }, (_, index) => ({
   community,
   post: {
    id: index + 1, community_id: community.id, name: 'Fixture post ' + (index + 1), published,
    local: true, deleted: false, removed: false, nsfw: false,
    ...(index < excluded ? filtered[index % filtered.length] : {}),
   },
  }));
  const windows: number[] = [];
  const fetcher: typeof fetch = async input => {
   const url = new URL(String(input));
   assert.equal(url.origin, 'https://lemmy.world');
   if (url.pathname === '/api/v3/community') return Response.json({ community_view: { community } });
   assert.equal(url.pathname, '/api/v3/post/list');
   windows.push(Number(url.searchParams.get('limit')));
   assert.equal(url.searchParams.get('community_id'), String(community.id));
   return Response.json({ posts });
  };
  const observed = await observeStudentLemmy({ id: community.id, title: community.title }, home, null, fetcher, now);
  assert.deepEqual(windows, [20]);
  assert.deepEqual(observed.latest.map(row => row.id), posts.slice(excluded).map(row => String(row.post.id)));
  assert.deepEqual(observed.changes, []);
  const coverage = studentFeedCoverage['lemmy-community'];
  assert.match(coverage, new RegExp('latest ' + windows[0] + ' posts returned for this community'));
  assert.match(coverage, /Only public local posts are shown/);
 });
}
