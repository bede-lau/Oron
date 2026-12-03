import {readBounded} from './public-page-watch';

const VIDEO_ID=/^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID=/^UC[A-Za-z0-9_-]{22}$/;
const MAX_RESPONSE=100_000;
const validTime=(value:string)=>/^(?:\d{1,7}|\d{1,4}h\d{1,4}m\d{1,4}s?|\d{1,4}m\d{1,4}s?)$/.test(value);

export function youtubeWatchVideoUrl(input:unknown):string|null {
 if(typeof input!=='string'||input.length>2048||/[\u0000-\u0020\u007f]/u.test(input))return null;
 let url:URL;
 try{url=new URL(input);}catch{return null;}
 const authority=/^https:\/\/([^/?#]*)/i.exec(input)?.[1]||'';
 const rawPath=/^https:\/\/[^/?#]*(\/[^?#]*)?/i.exec(input)?.[1]||'/';
 if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||authority.includes('@')||authority.includes(':')||rawPath!==url.pathname)return null;
 let videoId='';
 const checkShareParams=(allowVideoId=false)=>{
  const allowed=allowVideoId?['v','t','start','si','feature']:['t','start','si','feature'];
  for(const key of url.searchParams.keys())if(!allowed.includes(key))return false;
  if([...url.searchParams.keys()].some(key=>url.searchParams.getAll(key).length!==1))return false;
  const times=['t','start'].flatMap(key=>url.searchParams.getAll(key));
  if(times.length>1||times.some(time=>!validTime(time)))return false;
  const si=url.searchParams.get('si'),feature=url.searchParams.get('feature');
  return (si===null||/^[A-Za-z0-9_-]{1,64}$/.test(si))&&(feature===null||/^(?:share|shared)$/.test(feature));
 };
 if(url.hostname==='www.youtube.com'||url.hostname==='youtube.com'){
  if(url.pathname==='/watch'){
   for(const key of url.searchParams.keys())if(!['v','t','start','si','feature'].includes(key))return null;
   if([...url.searchParams.keys()].some(key=>url.searchParams.getAll(key).length!==1))return null;
   videoId=url.searchParams.get('v')||'';
   if(!checkShareParams(true))return null;
  }else{
   const match=/^\/shorts\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname);
   if(!match||!checkShareParams())return null;
   videoId=match[1];
  }
 }else if(url.hostname==='youtu.be'){
  const match=/^\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname);
  if(!match||!checkShareParams())return null;
  videoId=match[1];
 }else return null;
 if(!VIDEO_ID.test(videoId))return null;
 return 'https://www.youtube.com/watch?v='+videoId;
}

type VideoProof={id:string;snippet?:{title?:string;channelId?:string;channelTitle?:string};status?:{privacyStatus?:string}};
type VideoResponse={items?:VideoProof[]};
export type YouTubeVideoChannelProof={url:string;channelUrl:string;channelName:string;title:string;checkedAt:number};
const record=(input:unknown):Record<string,unknown>|null=>input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:null;
const safe=(value:unknown,max:number)=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)?value.trim():'';

/** Verify one public YouTube video through the documented Data API only. */
export async function readYouTubeVideoChannel(input:unknown,options:{apiKey:string;fetcher?:typeof fetch}):Promise<YouTubeVideoChannelProof>{
 const url=youtubeWatchVideoUrl(input);
 if(!url)throw new Error('Provide one exact public YouTube video link.');
 if(!options||typeof options.apiKey!=='string'||!options.apiKey.trim()||options.apiKey.length>512||/[\u0000-\u0020\u007f]/u.test(options.apiKey))throw new Error('YouTube Data API verification is unavailable without a configured API key.');
 const videoId=new URL(url).searchParams.get('v')!;
 const endpoint=new URL('https://youtube.googleapis.com/youtube/v3/videos');
 endpoint.searchParams.set('part','snippet,status');
 endpoint.searchParams.set('id',videoId);
 endpoint.searchParams.set('fields','items(id,snippet(title,channelId,channelTitle),status(privacyStatus))');
 const response=await (options.fetcher||fetch)(endpoint,{method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15_000),headers:{Accept:'application/json','X-Goog-Api-Key':options.apiKey}});
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('YouTube Data API redirected the video lookup.');}
 if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw new Error('YouTube Data API could not verify this public video.');}
 let payload:VideoResponse;
 try{payload=JSON.parse(await readBounded(response,MAX_RESPONSE)) as VideoResponse;}catch{throw new Error('YouTube Data API returned malformed or oversized video evidence.');}
 if(!Array.isArray(payload.items)||payload.items.length!==1)throw new Error('YouTube Data API did not return exactly one matching video.');
 const video=record(payload.items[0]),snippet=record(video?.snippet),status=record(video?.status);
 const title=safe(snippet?.title,300),channelId=safe(snippet?.channelId,64),channelName=safe(snippet?.channelTitle,160);
 if(video?.id!==videoId||status?.privacyStatus!=='public'||!CHANNEL_ID.test(channelId)||!title||!channelName)throw new Error('YouTube Data API did not confirm the exact public video and channel.');
 return {url,channelUrl:'https://www.youtube.com/channel/'+channelId,channelName,title,checkedAt:Date.now()};
}
