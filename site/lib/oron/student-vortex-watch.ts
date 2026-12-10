import {runtime} from './store';
import {HttpError} from './auth';
import type {PublisherFeedSnapshot} from './publisher-feed';
import {earliestVenueInstant,vortexMatches,vortexObservation,vortexWords} from './vortex-events';

export const vortexCoverage='Upcoming timed listings at Vortex Jazz Club, 11 Gillett Square, from its official calendar. An optional phrase matches consecutive words in the listing title. The first check is silent. Later checks report newly seen listings, remembering up to 500 event IDs. Recurring and all-day entries can be omitted. The calendar start is London local time and can be the door time. Check the event page for admission. Telegram includes up to three upcoming matches per alert.';
export type ConcertListing={kind:'Listed';id:string;url:string;title:string;listedStart:string;timeLabel?:'doors'};

export function concertPhrase(value:unknown):string|undefined{
 if(value===undefined||value==='')return;
 if(typeof value!=='string'||value.length>80||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)||!vortexWords(value))
  throw new HttpError(400,'Use up to 80 characters of artist or title words on one line.');
 return value.trim().replace(/\s+/g,' ');
}

// Keep short artist names out of enumerable database indexes as well as the saved configuration.
export async function concertFilterHash(scope:string,phrase?:string,source:'vortex-concerts'|'hope-anchor-concerts'='vortex-concerts'){
 const secret=runtime().TOKEN_ENCRYPTION_KEY;
 if(!secret)throw new Error('Private storage is not configured.');
 const bytes=new TextEncoder();
 const key=await crypto.subtle.importKey('raw',bytes.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const namespace=source==='vortex-concerts'?'student-vortex-filter-v1':'student-hope-anchor-filter-v1';
 const signed=await crypto.subtle.sign('HMAC',key,bytes.encode(JSON.stringify([namespace,scope,vortexWords(phrase??'')])));
 return Array.from(new Uint8Array(signed),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function concertStillUpcoming(item:ConcertListing,now:number){
 return earliestVenueInstant(item.listedStart.replace(' ','T')+':00.000Z')>now;
}

export function observeConcerts(raw:string|null,snapshot:PublisherFeedSnapshot,phrase?:string){
 const seen=new Set<string>(raw?JSON.parse(raw):[]);
 const changes:ConcertListing[]=[],listings:ConcertListing[]=[];
 for(const item of snapshot.items){
  const event=vortexObservation(item.id);
  if(!event)throw new Error('Unrecognized venue event.');
  const known=seen.delete(event.key);
  seen.add(event.key);
  if(event.status==='cancelled'||!vortexMatches(item,phrase??null))continue;
  const time=event.start;
  const listedStart=time.slice(0,4)+'-'+time.slice(4,6)+'-'+time.slice(6,8)+' '+time.slice(9,11)+':'+time.slice(11,13);
  const listing:ConcertListing={kind:'Listed',id:event.key,title:item.title,url:item.url,listedStart};
  listings.push(listing);
  if(raw&&!known)changes.push(listing);
 }
 return {baseline:JSON.stringify([...seen].slice(-500)),changes,listings};
}

// A deferred alert may refer to a cancelled, removed, retitled or rescheduled show.
// Only retain IDs that still match the fresh official listing; use its current details.
export function pendingConcerts(items:{id:string}[],listings:ConcertListing[]){
 const ids=new Set(items.map(item=>item.id));
 return listings.filter(item=>ids.has(item.id)).slice(0,3);
}
