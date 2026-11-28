import {readBounded} from './public-page-watch';
import type {PublisherFeedItem,PublisherFeedSnapshot} from './publisher-feed';

export const vortexId='venue:vortex-london';
export const vortexListing='https://www.vortexjazz.co.uk/events/';
export const vortexFeed=vortexListing+'?ical=1';
const venue='Vortex Jazz Club';
const address='11 Gillett Square, London, N16 8AZ';
export const vortexWords=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const clean=(s:string)=>s.replace(/\\([nN,;\\])/g,(_,v:string)=>v.toLowerCase()==='n'?' ':v).replace(/\s+/g,' ').trim();
const unsafe=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
export function vortexMatches(item:PublisherFeedItem,artist:string|null){
  return !artist||(' '+vortexWords(item.title)+' ').includes(' '+vortexWords(artist)+' ');
}

/** Accept only venue-wide or artist-title requests. Other constraints remain with the public search workflow. */
export function vortexQuery(input:string):{artist:string|null}|null{
  const text=input.trim().replace(/[.!?]+$/,'').trim();
  const v='(?:the )?Vortex Jazz Club(?: in London)?', e='(?:upcoming |new )?(?:concerts?|gigs?|shows?|events?|listings?)';
  if(new RegExp('^(?:'+e+' at '+v+'|'+v+'(?: '+e+')?)$','i').test(text))return {artist:null};
  const match=new RegExp('^'+e+' (?:by|featuring) (.+?) at '+v+'$','i').exec(text)
    ||new RegExp('^(?:'+e+' at '+v+'|'+v+' (?:events|listings)) (?:by|featuring|for) (.+?)$','i').exec(text);
  const artist=match?.[1]?.trim();
  if(!artist||artist.length>80||!vortexWords(artist)||!/^[-\p{L}\p{M}\p{N} &'’.]+$/u.test(artist)||/\b(?:under|before|after|this weekend|tomorrow|tonight|next week|free entry)\b/i.test(artist))return null;
  return {artist};
}
export function vortexLookup(message:string){
  const prefix=/^(?:please )?(?:show me|find|list|look up|what(?:'s|’s| is) on at|what(?: concerts| gigs| events| shows) are on at)\s+/i.exec(message.trim());
  return prefix?vortexQuery(message.trim().slice(prefix[0].length)):null;
}

// This venue's ECP 4.x iCal export uses fixed UTC+0 and compact, unsuffixed timestamps.
function timestamp(value:string|undefined){
  const m=/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z?$/.exec(value||'');
  if(!m)return null;
  const iso=m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':'+m[6]+'.000Z';
  const n=Date.parse(iso);return Number.isFinite(n)&&new Date(n).toISOString()===iso?iso:null;
}
// The exporter gives the venue's clock time and labels it UTC+0, including summer listings.
// Use the earlier plausible instant at UK daylight-saving boundaries before calling a show upcoming or newly published.
const londonZone=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',timeZoneName:'shortOffset'});
export function earliestVenueInstant(iso:string){
  const utc=Date.parse(iso);
  const summer=[utc,utc-3_600_000].some(time=>londonZone.formatToParts(time).some(p=>p.type==='timeZoneName'&&p.value==='GMT+1'));
  return utc-(summer?3_600_000:0);
}
type State='listed'|'cancelled'|'confirmed';
export function vortexObservation(id:string){
  const match=/^vx:(\d{1,12}):(\d{8}T\d{6}):(listed|cancelled|confirmed):(\d{8}T\d{6})$/.exec(id);
  return match?{key:match[1],start:match[2],status:match[3] as State,modified:match[4]}:null;
}
function listedTime(iso:string){return iso.slice(0,16).replace('T',' ');}
const titleCancellation=/^(?:\[(?:cancelled|canceled)\]|\((?:cancelled|canceled)\)|(?:cancelled|canceled)\s*[:–—-])|(?:\[(?:cancelled|canceled)\]|\((?:cancelled|canceled)\)|[–—-]\s*(?:cancelled|canceled))$/i;
function parseEvent(block:string,now:number):PublisherFeedItem|null{
  const fields=new Map<string,{params:string;value:string}>();
  for(const line of block.split('\n')){
    const colon=line.indexOf(':');if(colon<1)continue;
    const [name,...params]=line.slice(0,colon).split(';');
    if(!['UID','URL','DTSTART','DTSTAMP','CREATED','LAST-MODIFIED','STATUS','LOCATION','SUMMARY','RRULE','RECURRENCE-ID','RDATE','EXDATE'].includes(name))continue;
    if(fields.has(name))throw new Error('The Vortex calendar contained conflicting event fields.');
    fields.set(name,{params:params.join(';'),value:line.slice(colon+1)});
  }
  const val=(name:string)=>fields.get(name)?.value;
  if(['RRULE','RECURRENCE-ID','RDATE','EXDATE'].some(k=>fields.has(k)))return null;
  const stamp=timestamp(val('DTSTAMP'));
  if(!stamp||Date.parse(stamp)<now-36*3_600_000||Date.parse(stamp)>now+3_600_000)throw new Error('The Vortex calendar generation time is stale or unavailable.');
  const uid=/^([1-9]\d{0,11})-\d{9,12}-\d{9,12}@www\.vortexjazz\.co\.uk$/.exec(val('UID')||'');
  const url=val('URL')||'', rawStart=val('DTSTART'), start=timestamp(rawStart),zone=fields.get('DTSTART')?.params;
  if(!uid||!/^https:\/\/www\.vortexjazz\.co\.uk\/event\/[a-zA-Z0-9%_-]+\/$/.test(url)||!start||zone!=='TZID=UTC+0')return null;
  const location=clean(val('LOCATION')||'');
  if(vortexWords(location)!==vortexWords(address)||earliestVenueInstant(start)<=now)return null;
  const title=clean(val('SUMMARY')||'');if(!title||title.length>250||unsafe.test(title))return null;
  const status=val('STATUS');
  if(status&&!['TENTATIVE','CONFIRMED','CANCELLED'].includes(status))return null;
  const state:State=status==='CANCELLED'||titleCancellation.test(title)?'cancelled':status==='CONFIRMED'?'confirmed':'listed';
  const created=timestamp(val('CREATED')),updated=timestamp(val('LAST-MODIFIED'));
  if(!updated||Date.parse(updated)>now+60_000)return null;
  const id='vx:'+uid[1]+':'+rawStart?.slice(0,15)+':'+state+':'+val('LAST-MODIFIED')!.slice(0,15);
  const summary=listedTime(start)+' (calendar start) · '+address+(state==='cancelled'?' · Cancelled':status==='TENTATIVE'?' · Tentative':'');
  return {id,title,url,summary,publishedAt:created,updatedAt:updated,eventDate:start.slice(0,10),location:address,publisher:venue};
}
export async function readVortex(fetcher=fetch,now=Date.now()):Promise<PublisherFeedSnapshot>{
  const res=await fetcher(vortexFeed,{headers:{Accept:'text/calendar'},redirect:'manual',signal:AbortSignal.timeout(10_000)});
  if(res.status>=300&&res.status<400){await res.body?.cancel();throw new Error('Vortex calendar returned a redirect.');}
  if(!res.ok||!/^text\/calendar(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();throw new Error('The official Vortex event calendar is unavailable.');}
  const source=(await readBounded(res,600_000)).replace(/\r\n/g,'\n').replace(/\n[ \t]/g,'').trim();
  if(!source.startsWith('BEGIN:VCALENDAR\n')||!source.endsWith('\nEND:VCALENDAR')||!/^X-WR-CALNAME:Vortex Jazz Club$/m.test(source)||!/^PRODID:-\/\/Vortex Jazz Club - ECPv4\./m.test(source))throw new Error('The Vortex calendar format could not be verified.');
  const blocks=[...source.matchAll(/^BEGIN:VEVENT\n([\s\S]*?)^END:VEVENT$/gm)];
  if(blocks.length>150||blocks.length!==(source.match(/^BEGIN:VEVENT$/gm)||[]).length||blocks.length!==(source.match(/^END:VEVENT$/gm)||[]).length)throw new Error('The Vortex event window is incomplete.');
  const items:PublisherFeedItem[]=[];const keys=new Set<string>();
  for(const block of blocks){
    const item=parseEvent(block[1],now);if(!item)continue;
    const key=vortexObservation(item.id)!.key;
    if(keys.has(key))throw new Error('The Vortex calendar has ambiguous event identities.');
    keys.add(key);items.push(item);
  }
  return {feedId:vortexId,feedTitle:venue+' · London listings',feedUrl:vortexFeed,checkedAt:now,items:items.sort((a,b)=>a.summary.localeCompare(b.summary)),
    coverage:'Upcoming timed listings at 11 Gillett Square in the club’s published calendar window. Artist matching uses event titles. Recurring series and all-day entries may be omitted. The calendar start may be the door time. Only explicit cancellations qualify. Check the event page for admission and availability.'};
}

/** Keep last known state across disappearing listings. New arrivals require a post date after watch setup. */
export function evaluateVortex(previous:Iterable<string>,items:PublisherFeedItem[],artist:string|null,started:number,now:number){
  const known=new Map<string,string>();
  for(const id of previous){const old=vortexObservation(id);if(old)known.set(old.key,id);}
  const fresh:PublisherFeedItem[]=[];
  for(const item of items){
    const current=vortexObservation(item.id);if(!current)continue;
    const old=vortexObservation(known.get(current.key)||'');
    if(old && (current.modified<old.modified || current.modified===old.modified && (current.start!==old.start||current.status!==old.status)))continue;
    // A removed cancellation marker alone does not establish reinstatement.
    if(old?.status==='cancelled'&&current.status==='listed')continue;
    let reason='';
    if(!old){
      const published=Date.parse(item.publishedAt||'');
      if(item.publishedAt&&earliestVenueInstant(item.publishedAt)>started&&published<=now&&current.status!=='cancelled')reason='New listing';
    }else if(current.status==='cancelled'&&old.status!=='cancelled')reason='Cancelled';
    else if(old.status==='cancelled'&&current.status==='confirmed')reason='Reconfirmed';
    else if(current.start!==old.start&&current.status!=='cancelled')reason='Time changed from '+listedTime(timestamp(old.start)!);
    known.delete(current.key);known.set(current.key,item.id);
    if(reason&&vortexMatches(item,artist))fresh.push({...item,id:item.id.slice(0,item.id.lastIndexOf(':')),title:reason+' · '+item.title});
  }
  return {baseline:[...known.values()].slice(-500),fresh};
}
