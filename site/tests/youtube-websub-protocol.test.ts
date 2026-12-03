import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { uploadFingerprint } from '../lib/oron/youtube-uploads.ts';
import {
  parseYouTubeWebSub,
  verifyYouTubeWebSubSignature,
  youtubeWebSubTopic,
} from '../lib/oron/youtube-websub-protocol.ts';

const channel = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
const shortChannel = channel.slice(2);
const feedId = `youtube:${channel}` as const;
const videoId = 'abcdefgh001';
const now = Date.parse('2026-06-03T00:00:00Z');
const published = '2026-06-02T12:30:00.123456789+00:00';
const updated = '2026-06-02T12:31:00.123456789+00:00';

function atomEntry({
  id = videoId,
  channelId = channel,
  author = channel,
  title = 'Public upload',
  publishedAt = published,
  updatedAt = updated,
  link = `http://www.youtube.com/watch?v=${videoId}`,
}: {
  id?: string;
  channelId?: string;
  author?: string;
  title?: string;
  publishedAt?: string;
  updatedAt?: string;
  link?: string;
} = {}) {
  return `<entry>
    <id>yt:video:${id}</id>
    <yt:videoId>${id}</yt:videoId>
    <yt:channelId>${channelId}</yt:channelId>
    <title>${title}</title>
    <link rel="alternate" href="${link}"/>
    <author><name>Google for Developers</name><uri>https://www.youtube.com/channel/${author}</uri></author>
    <published>${publishedAt}</published>
    <updated>${updatedAt}</updated>
  </entry>`;
}

function atom(entries: string[], extra = '') {
  return `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
    <link rel="hub" href="https://pubsubhubbub.appspot.com"/>
    <link rel="self" href="https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}"/>
    <title>YouTube video feed</title><updated>${new Date(now).toISOString()}</updated>
    ${extra}${entries.join('\n')}
  </feed>`;
}

const body = (xml: string) => new TextEncoder().encode(xml);

test('builds only the exact official channel topic', () => {
  assert.equal(youtubeWebSubTopic(feedId), `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}`);
  assert.throws(() => youtubeWebSubTopic('youtube:not-a-channel' as typeof feedId));
});

test('validates a raw-body legacy WebSub HMAC-SHA1 signature', async () => {
  const secret = 'fixture-only-websub-secret';
  const raw = body('<feed> signed bytes </feed>');
  const signature = createHmac('sha1', secret).update(raw).digest('hex');
  assert.equal(await verifyYouTubeWebSubSignature(raw, `sha1=${signature}`, secret), true);
  assert.equal(await verifyYouTubeWebSubSignature(body('<feed> changed </feed>'), `sha1=${signature}`, secret), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, null, secret), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, `sha256=${signature}`, secret), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, `SHA1=${signature}`, secret), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, 'sha1=not-hex', secret), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, `sha1=${signature}`, ''), false);
  assert.equal(await verifyYouTubeWebSubSignature(raw, `sha1=${signature}`, 'x'.repeat(200)), false);
});

test('parses Google’s documented push shape without requiring a feed-level channel field', async () => {
  const parsed = await parseYouTubeWebSub(body(atom([atomEntry({title: 'Public &amp; useful upload'})])), feedId, now);
  assert.deepEqual(parsed, [{
    id: await uploadFingerprint(videoId),
    title: 'Public & useful upload',
    url: `https://www.youtube.com/watch?v=${videoId}`,
    summary: '',
    publishedAt: '2026-06-02T12:30:00.123Z',
    updatedAt: '2026-06-02T12:31:00.123Z',
    publisher: 'YouTube',
  }]);
});

test('accepts only the subscribed channel identity and canonical source URL variants', async () => {
  const short = atom([atomEntry({channelId: shortChannel})], `<yt:channelId>${shortChannel}</yt:channelId>`);
  const acceptedShort = await parseYouTubeWebSub(body(short), feedId, now);
  assert.equal(acceptedShort.length, 1);

  for (const bad of [
    atom([atomEntry({channelId: 'UCyyyyyyyyyyyyyyyyyyyyyy'})]),
    atom([atomEntry({author: 'UCyyyyyyyyyyyyyyyyyyyyyy'})]),
    atom([atomEntry({id: 'abcdefgh002'})]),
    atom([atomEntry({link: `https://www.youtube.com/watch?v=${videoId}&list=playlist`})]),
    atom([atomEntry({link: `https://youtube.com/watch?v=${videoId}`})]),
    atom([atomEntry({link: `https://www.youtube.com/watch?v=abcdefgh002`})]),
    atom([atomEntry()], `<yt:channelId>UCyyyyyyyyyyyyyyyyyyyyyy</yt:channelId>`),
    atom([atomEntry()], `<link rel="self" href="https://www.youtube.com/xml/feeds/videos.xml?channel_id=UCyyyyyyyyyyyyyyyyyyyyyy"/>`),
  ]) await assert.rejects(parseYouTubeWebSub(body(bad), feedId, now));
});

test('rejects ambiguous, malformed or unsafe entries as a whole', async () => {
  const good = atomEntry();
  for (const bad of [
    atom([good, good]),
    atom([good.replace('</updated>', '</updated><updated>'+updated+'</updated>')]),
    atom([good.replace('<published>'+published+'</published>', '')]),
    atom([good.replace(published, '2026-02-30T12:30:00Z')]),
    atom([good.replace('Public upload', 'bad&#x202E;title')]),
    atom([good.replace('<yt:videoId>', '<other:videoId>')]),
    atom([good.replace('https://www.youtube.com/channel/'+channel, 'https://attacker.example/channel/'+channel)]),
    '<!DOCTYPE feed>'+atom([good]),
    atom([good]).replace('<title>YouTube video feed</title>', '<title>Feed</title><title>Other</title>'),
  ]) await assert.rejects(parseYouTubeWebSub(body(bad), feedId, now));
});

test('bounds bytes, rejects invalid UTF-8 and omits valid future-publication entries', async () => {
  await assert.rejects(parseYouTubeWebSub(new Uint8Array(300_001).fill(32), feedId, now));
  await assert.rejects(parseYouTubeWebSub(new Uint8Array([0xff, 0xfe]), feedId, now));
  const future = await parseYouTubeWebSub(body(atom([atomEntry({
    publishedAt: '2026-06-04T00:00:00Z', updatedAt: '2026-06-04T00:01:00Z',
  })])), feedId, now);
  assert.deepEqual(future, []);
});
