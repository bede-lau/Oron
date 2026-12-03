import {createHmac} from 'node:crypto';

export type YouTubePushSubscribe={mode:string;topic:string;callback:string;leaseSeconds:number|null;secret:string|null};
export type YouTubePushEntry={id?:string;channel?:string;title?:string;published?:string;updated?:string};

function params(body:BodyInit|null|undefined):URLSearchParams{
 if(body instanceof URLSearchParams)return new URLSearchParams(body);
 if(typeof body==='string')return new URLSearchParams(body);
 throw new TypeError('Expected the captured YouTube hub form body.');
}
function one(value:URLSearchParams,key:string):string{
 const entries=value.getAll(key);
 if(entries.length!==1||!entries[0])throw new Error('Missing or repeated YouTube hub field: '+key);
 return entries[0];
}

/** Read the official hub POST emitted by a captured `fetch` fixture. */
export function youtubePushSubscribeRequest(body:BodyInit|null|undefined):YouTubePushSubscribe{
 const form=params(body),lease=form.getAll('hub.lease_seconds'),secret=form.getAll('hub.secret');
 if(lease.length>1||secret.length>1)throw new Error('Repeated YouTube hub field.');
 const leaseSeconds=lease.length?Number(lease[0]):null;
 if(lease.length&&(!Number.isSafeInteger(leaseSeconds)||leaseSeconds!<2))throw new Error('Invalid YouTube hub lease.');
 return {mode:one(form,'hub.mode'),topic:one(form,'hub.topic'),callback:one(form,'hub.callback'),leaseSeconds,secret:secret[0]??null};
}

function callbackUrl(callback:string){return new URL(callback,'https://oron-fixture.example');}

/** Build a hub handshake GET for a captured subscribe or unsubscribe request. */
export function youtubePushChallengeRequest(input:{callback:string;topic:string;mode:string;challenge:string;leaseSeconds?:number;now?:number}):Request{
 const url=callbackUrl(input.callback);
 url.searchParams.set('hub.mode',input.mode);url.searchParams.set('hub.topic',input.topic);url.searchParams.set('hub.challenge',input.challenge);
 if(input.leaseSeconds!==undefined)url.searchParams.set('hub.lease_seconds',String(input.leaseSeconds));
 return new Request(url,{method:'GET',headers:{'User-Agent':'YouTube WebSub fixture'}});
}

function xml(value:string){return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}

export function youtubePushAtomEntry(channel:string,entry:YouTubePushEntry={}):string{
 const id=entry.id??'abcdefgh001',published=entry.published??'2026-06-02T12:30:00Z',updated=entry.updated??published;
 return `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><yt:channelId>${channel}</yt:channelId><title>${xml(entry.title??'Public upload')}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><author><name>YouTube</name><uri>https://www.youtube.com/channel/${channel}</uri></author><published>${published}</published><updated>${updated}</updated></entry>`;
}

export function youtubePushAtom(channel:string,entries:readonly string[],now=Date.now()):string{
 const topic=`https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}`;
 return `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015"><link rel="hub" href="https://pubsubhubbub.appspot.com/"/><link rel="self" href="${topic}"/><title>YouTube video feed</title><updated>${new Date(now).toISOString()}</updated>${entries.join('')}</feed>`;
}

/** Build a provider-shaped signed notification POST from raw fixture XML. */
export function youtubePushUploadRequest(input:{callback:string;secret:string;xml:string}):Request{
 const raw=new TextEncoder().encode(input.xml),signature=createHmac('sha1',input.secret).update(raw).digest('hex');
 return new Request(callbackUrl(input.callback),{method:'POST',headers:{'Content-Type':'application/atom+xml','X-Hub-Signature':'sha1='+signature},body:raw});
}
