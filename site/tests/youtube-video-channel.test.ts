import test from 'node:test';
import assert from 'node:assert/strict';
import {readYouTubeVideoChannel,youtubeWatchVideoUrl} from '../lib/oron/youtube-video-channel.ts';

const video='WN5O4vWCa54',channel='UC_x5XG1OV2P6uZZ5FSM9Ttw';
const url='https://www.youtube.com/watch?v='+video;
const api='https://youtube.googleapis.com/youtube/v3/videos';
const apiKey='fixture-api-key';
function payload(overrides:Record<string,unknown>={}){
 const base={items:[{id:video,snippet:{title:'5 developer tips for working with Gemini 4',channelId:channel,channelTitle:'Google for Developers'},status:{privacyStatus:'public'}}]};
 return {...base,...overrides};
}
function fixture(body:unknown=payload(),status=200,headers:Record<string,string>={'content-type':'application/json; charset=UTF-8'}){
 const calls:{url:string;init?:RequestInit}[]=[];
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  calls.push({url:String(input),init});
  if(typeof body==='string')return new Response(body,{status,headers});
  return new Response(JSON.stringify(body),{status,headers});
 };
 return {calls,fetcher:fetcher as typeof fetch};
}

test('normalizes exact watch, short and common share links to one canonical video URL',()=>{
 assert.equal(youtubeWatchVideoUrl(url),url);
 assert.equal(youtubeWatchVideoUrl('https://youtu.be/'+video+'?t=1m20s&si=Ab_123-xy&feature=shared'),url);
 assert.equal(youtubeWatchVideoUrl('https://www.youtube.com/shorts/'+video+'?feature=share'),url);
 for(const bad of [null,1,'http://www.youtube.com/watch?v='+video,'https://youtube.com.evil.test/watch?v='+video,
  'https://user@www.youtube.com/watch?v='+video,'https://www.youtube.com:443/watch?v='+video,url+'&list=secret',url+'&si=bad%21',url+'&si='+('a'.repeat(65)),url+'&feature=embed',url+'&v=abcdefghijk',url+'#t=20',
  'https://youtu.be/'+video+'?t=5&start=8','https://youtu.be/'+video+'?t=abc','https://www.youtube.com/shorts/'+video+'?si=bad%21','https://www.youtube.com/watch/../watch?v='+video,'https://www.youtube.com/%77atch?v='+video,'https://www.youtube.com/watch?v='+video+'\n','https://www.youtube.com/watch?v=bad'])assert.equal(youtubeWatchVideoUrl(bad),null,String(bad));
});

test('uses only the official public videos.list endpoint with key header and bounded metadata',async()=>{
 const f=fixture();const result=await readYouTubeVideoChannel(url+'&si=Ab_123-xy&feature=share',{apiKey,fetcher:f.fetcher});
 assert.equal(result.url,url);assert.equal(result.channelUrl,'https://www.youtube.com/channel/'+channel);
 assert.equal(result.channelName,'Google for Developers');assert.equal(result.title,'5 developer tips for working with Gemini 4');assert.ok(result.checkedAt>0);
 assert.equal(f.calls.length,1);const call=f.calls[0],requestUrl=new URL(call.url),headers=new Headers(call.init?.headers);
 assert.equal(requestUrl.origin+requestUrl.pathname,api);assert.equal(requestUrl.searchParams.get('part'),'snippet,status');assert.equal(requestUrl.searchParams.get('id'),video);
 assert.equal(requestUrl.searchParams.get('fields'),'items(id,snippet(title,channelId,channelTitle),status(privacyStatus))');
 assert.equal(call.init?.method,'GET');assert.equal(call.init?.redirect,'manual');assert.equal(call.init?.credentials,'omit');assert.equal(call.init?.referrerPolicy,'no-referrer');
 assert.equal(headers.get('x-goog-api-key'),apiKey);assert.ok(!headers.has('authorization'));assert.ok(!headers.has('cookie'));assert.ok(!headers.has('referer'));
});

test('missing key fails closed without provider calls or an HTML/Atom fallback',async()=>{
 let calls=0;
 await assert.rejects(readYouTubeVideoChannel(url,{apiKey:'',fetcher:async()=>{calls++;return Response.json({});}}),/without a configured API key/);
 await assert.rejects(readYouTubeVideoChannel(url,{apiKey:'  ',fetcher:async()=>{calls++;return Response.json({});}}),/without a configured API key/);
 assert.equal(calls,0);
});

test('requires exactly the requested video, explicit public status and complete channel identity',async()=>{
 const good=payload().items[0] as {id:string;snippet:{title:string;channelId:string;channelTitle:string};status:{privacyStatus:string}};
 const cases=[
  {items:[]},
  {items:[{...good,id:'abcdefghijk'}]},
  {items:[good,good]},
  {items:[{...good,status:{privacyStatus:'private'}}]},
  {items:[{...good,status:{privacyStatus:'unlisted'}}]},
  {items:[{...good,status:{}}]},
  {items:[{...good,snippet:{...good.snippet,channelId:'UCbad'}}]},
  {items:[{...good,snippet:{...good.snippet,channelTitle:''}}]},
  {items:[{...good,snippet:{...good.snippet,title:'bad\u202e title'}}]},
 ];
 for(const value of cases){
  const f=fixture(value);
  await assert.rejects(readYouTubeVideoChannel(url,{apiKey,fetcher:f.fetcher}));
  assert.equal(f.calls.length,1,'the failed API result never falls back to scraping or Atom');
 }
});

test('rejects API redirects, non-JSON, malformed and oversized responses',async()=>{
 const cases=[
  fixture(null,302,{'location':'https://evil.test/','content-type':'application/json'}),
  fixture({},200,{'content-type':'text/html'}),
  fixture('{malformed'),
  fixture('x'.repeat(100_001)),
 ];
 for(const f of cases)await assert.rejects(readYouTubeVideoChannel(url,{apiKey,fetcher:f.fetcher}));
});

test('verifies the selected public Google for Developers video with an explicitly configured key',{skip:process.env.ORON_VERIFY_YOUTUBE_VIDEO_CHANNEL!=='1'||!process.env.YOUTUBE_DATA_API_KEY},async()=>{
 const result=await readYouTubeVideoChannel(url,{apiKey:process.env.YOUTUBE_DATA_API_KEY!});
 assert.equal(result.url,url);assert.equal(result.channelUrl,'https://www.youtube.com/channel/'+channel);
 assert.equal(result.channelName,'Google for Developers');assert.equal(result.title,'5 developer tips for working with Gemini 4');
 console.log(video,result.channelName,result.title,result.channelUrl);
});
