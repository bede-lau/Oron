import test from 'node:test';
import assert from 'node:assert/strict';
import { readYouTubeUploads, youtubeFeedFromUrl } from '../lib/oron/youtube-uploads.ts';
import { atomEntry,atomFeed,atomResponse,otherAtomChannel } from './youtube-atom-fixture.ts';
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

test('unkeyed reads validate every Atom identity and both official URL forms',async()=>{
 const old='2025-01-01T12:30:00Z', updated='2026-01-01T12:30:00Z';
 const first=atomEntry('abcdefgh001','Fish &amp; chips',old,updated);
 const short=atomEntry('abcdefgh002','A short',old,updated,channel,true);
 const read=(xml:string)=>readYouTubeUploads(id,undefined,async(input,init)=>{
   assert.equal(String(input),'https://www.youtube.com/feeds/videos.xml?channel_id='+channel);
   assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   assert.deepEqual([...new Headers(init?.headers).keys()],['accept']);
   return atomResponse(xml);
 });
 const good=await read(atomFeed([first,short]));
 assert.deepEqual(good.items.map(x=>[x.title,x.publishedAt,x.updatedAt,x.url]),[
   ['Fish & chips','2025-01-01T12:30:00.000Z',null,'https://www.youtube.com/watch?v=abcdefgh001'],
   ['A short','2025-01-01T12:30:00.000Z',null,'https://www.youtube.com/watch?v=abcdefgh002']]);
 for (const bad of [
   atomFeed([first,first]), atomFeed([first],otherAtomChannel), atomFeed(['<wrapper>'+first+'</wrapper>']),
   atomFeed(['<unknown:info/>',first]),atomFeed([first.replace('Fish &amp; chips','bad\uFFFDtitle')]),
   atomFeed([atomEntry('abcdefgh001','Other owner',old,old,otherAtomChannel)]),
   atomFeed([first.replace('yt:video:abcdefgh001','yt:video:abcdefgh003')]),
   atomFeed([first.replace('watch?v=abcdefgh001','watch?v=abcdefgh003')]),
   atomFeed([first.replace('www.youtube.com/watch','evil.example/watch')]),
   atomFeed([first.replace('<entry>','<entry xmlns="urn:untrusted">')]),
   atomFeed([first.replace('<yt:videoId>','<yt:videoId xmlns:yt="urn:other">')]),
   atomFeed([first.replace('</title>','</title><title>Other title</title>')]),
   atomFeed([first.replace('<published>'+old+'</published>','')]),
   atomFeed([first.replace(old,'2025-02-30T12:30:00Z')]),
   atomFeed([first.replace('Fish &amp; chips','bad&#x202E;title')]),
   atomFeed([first]).replace('</feed>',''), '<!DOCTYPE feed>'+atomFeed([]),
   atomFeed(Array.from({length:51},()=>first)), ' '.repeat(300_001),
 ]) await assert.rejects(read(bad));
 await assert.rejects(readYouTubeUploads(id,undefined,async()=>new Response(null,{status:503})));
 assert.deepEqual((await read(atomFeed([atomEntry('abcdefgh003','Future','2999-04-01T10:00:00Z')]))).items,[]);
});

test('two independent public channel Atom feeds qualify without credentials',{skip:process.env.ORON_VERIFY_YOUTUBE_ATOM!=='1'},async()=>{
 for(const ch of [channel,otherAtomChannel]){
   const data=await readYouTubeUploads(`youtube:${ch}`,undefined);
   assert.equal(data.feedUrl,'https://www.youtube.com/channel/'+ch);
   assert.ok(data.items.length>0); assert.equal(new Set(data.items.map(x=>x.id)).size,data.items.length);
   console.log(ch,data.items.length,data.items[0].url,data.items[0].publishedAt);
 }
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
