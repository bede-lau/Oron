import test from 'node:test';
import assert from 'node:assert/strict';
import { readYouTubeUploads, youtubeFeedFromUrl } from '../lib/oron/youtube-uploads.ts';
import { parseSpecialWatchRequest } from '../lib/oron/special-watch-requests.ts';

const channel = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
const id = `youtube:${channel}` as const;
const page = 'https://www.youtube.com/channel/' + channel;

test('only exact public channels and express supported criteria create a YouTube proposal', () => {
  assert.equal(youtubeFeedFromUrl(page), id);
  assert.deepEqual(parseSpecialWatchRequest('Watch YouTube channel '+channel+' for new uploads hourly'),parseSpecialWatchRequest('Watch '+page+' for new uploads hourly'));
  assert.throws(()=>parseSpecialWatchRequest('Watch '+page+' and YouTube channel '+channel));
  assert.deepEqual(parseSpecialWatchRequest('Watch '+channel+' hourly'),parseSpecialWatchRequest('Watch '+page+' hourly'));
  for (const target of [page+'?key=x',page+'#video','http://www.youtube.com/channel/'+channel,
    'https://www.youtube.com.evil.test/channel/'+channel,'https://a@www.youtube.com/channel/'+channel,
    'https://www.youtube.com/@google','https://www.youtube.com/watch?v=x']) assert.equal(youtubeFeedFromUrl(target), null);
  assert.throws(() => parseSpecialWatchRequest('Watch ' + page + ' for Shorts only'));
  assert.throws(() => parseSpecialWatchRequest('Watch ' + page + ' and ' + page));
});

test('a configured Data API key never falls back when the provider returns a different channel', async () => {
  const wrongChannel = {id:'UCxxxxxxxxxxxxxxxxxxxxxx',contentDetails:{relatedPlaylists:{uploads:'UUfixture'}}};
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json({items:[wrongChannel]}); };
  await assert.rejects(readYouTubeUploads(id, 'test', fetcher), /could not verify/);
  assert.equal(calls,1);
});

test('the Data API adapter makes no provider call without its credential',async()=>{
 let calls=0;
 await assert.rejects(readYouTubeUploads(id,undefined,async()=>{calls++;return new Response(null,{status:503});}),/connection is unavailable/);
 assert.equal(calls,0);
});

test('unverifiable public video ownership, invalid IDs and missing dates reject the entire snapshot', async () => {
  const snippet = {title:'Example',channelId:channel,videoOwnerChannelId:channel,resourceId:{kind:'youtube#video',videoId:'abcdefgh001'}};
  const details = {videoId:'abcdefgh001',videoPublishedAt:'2025-03-01T00:00:00Z'};
  for (const value of [
    {snippet:{...snippet,videoOwnerChannelId:'UCother'},contentDetails:details},
    {snippet,contentDetails:{...details,videoId:'not-an-id'}},
    {snippet,contentDetails:{...details,videoPublishedAt:''}},
  ]) {
    const fetcher = async (input: RequestInfo | URL) => String(input).includes('/channels?')
      ? Response.json({items:[{id:channel,contentDetails:{relatedPlaylists:{uploads:'UUfixture'}}}]})
      : Response.json({items:[{...value,status:{privacyStatus:'public'}}]});
    await assert.rejects(readYouTubeUploads(id,'test',fetcher),/unverified/);
  }
});
