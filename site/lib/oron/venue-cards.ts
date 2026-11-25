import {isBookingPlatformHost} from './dining';
import {VENUE_CARD_LIMITS,type AssistantReply,type VenueCard} from './format';
import type {VenuePagePlace} from './venue-public-page';
import {safeVenueUrl} from './venue-url';

/**
 * Venue cards for a public recommendation reply. Nothing is guessed and nothing comes from the model:
 *  - a venue is a place the reply itself names, anywhere in a sentence, whose own site is among the search results
 *    (the result's host is that name, or the result's cited title on that host starts with it);
 *  - its link is the search result itself, with the branch page kept when exactly one result on that host is the
 *    branch the owner asked about or the reply names; another branch's page is never used;
 *  - map and photo come only from the one place that page declares for that venue and area;
 *  - "Book" is only a booking page, never an ordinary branch page.
 * Anything unmatched or ambiguous is left out, and the reply stays readable text.
 */
export type VenueEvidence={urls:string[];searchSourceUrls?:string[];citations?:{title:string;url:string}[]};
const squash=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const TRACKING=/^(?:utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_[a-z]+|igshid|ref|ref_src|source|campaign)$/i;
/** A plain https link with no tracking parameters, or nothing. */
export function cleanVenueLink(value:string):string|null{
 const safe=safeVenueUrl(value);if(!safe||safe.length>VENUE_CARD_LIMITS.url)return null;
 const url=new URL(safe);
 for(const key of [...url.searchParams.keys()])if(TRACKING.test(key))url.searchParams.delete(key);
 return url.href.length<=VENUE_CARD_LIMITS.url?url.href:null;
}
/** The owner asked for places to eat or drink, as a question, not a booking. */
export function isVenueDiscoveryRequest(message:string):boolean{
 return message.length<=600&&/\b(?:restaurants?|bistro|caf[eé]s?|coffee|brunch|lunch|dinner|breakfast|supper|eat|eats|food|pubs?|bars?|ramen|sushi|pizza|omakase|izakaya|tapas|bakery|dim\s*sum)\b/i.test(message)
  &&/\b(?:recommend|suggest|where|best|good|great|nice|cheap|inexpensive|affordable|find|any|which|options?|ideas?|places?|spots?)\b/i.test(message);
}
/** The owner declined links, sources or pictures, or asked for text only: no footer, name links, buttons or photo. */
export function wantsPlainReply(message:string):boolean{
 return /\b(?:no|without|skip(?:\s+the)?|don(?:'|’)?t\s+(?:send|include|add|show|give)(?:\s+(?:me|any))?)\s+(?:any\s+)?(?:links?|urls?|sources?|citations?|photos?|pictures?|images?|pics?|buttons?|previews?)\b|\b(?:text|words)\s+only\b|\bjust\s+(?:the\s+)?(?:text|name|names)\b/i.test(message);
}
/** The owner asked for more than one place. */
const asksForSeveral=(message:string)=>/\b(?:restaurants|places|spots|options|ideas|caf[eé]s|bars|pubs|a\s+few|some|several|a\s+couple|couple\s+of|top\s+\d+|[2-9]|two|three|four|five|list)\b/i.test(message);

/** Hosts that write about venues. They are never a venue's own site, even when the reply names them. */
const GUIDE=/(?:^|\.)(?:timeout\.[a-z.]+|squaremeal\.co\.uk|designmynight\.com|hardens\.com|theinfatuation\.com|eater\.com|standard\.co\.uk|theguardian\.com|telegraph\.co\.uk|bbc\.[a-z.]+|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|youtube\.com|reddit\.com|wikipedia\.org|wikivoyage\.org|michelin\.com|deliveroo\.[a-z.]+|ubereats\.com|just-eat\.[a-z.]+|bing\.com|apple\.com)$/i;
const SECOND_LEVEL=new Set(['co','com','org','net','ac','gov']);
const TRADE=/^(?:restaurants?|kitchen|bar|cafe|dining|group|uk|london|official)?$/;
/** Path words that name a kind of page, not a branch. */
const GENERIC_SEGMENT=/^(?:restaurants?|locations?|venues?|branches|stores?|find-?us|our-?restaurants|menus?|food|drinks?|about|contact|home|index|en|en-gb|uk|gb|london|book(?:ing|ings)?|reserv(?:e|ations?)|tables?|visit|eat|sites?)$/i;
const BOOKING_SEGMENT=/^(?:book(?:-?a-?table|ing|ings|-?now)?|reserv(?:e|ations?)(?:-?a-?table)?|tables?)$/i;
/** The registrable name of a host: "marugame" for www.marugame.co.uk. */
function hostBrand(hostname:string):string{
 const labels=hostname.toLowerCase().split('.');labels.pop();
 if(labels.length>1&&SECOND_LEVEL.has(labels[labels.length-1]))labels.pop();
 return (labels.pop()??'').replace(/[^a-z0-9]/g,'').replace(/^the(?=.{4})/,'');
}
const segmentsOf=(url:URL)=>{try{return decodeURIComponent(url.pathname).split('/').filter(Boolean);}catch{return ['?'];}};
type Token={text:string;start:number;end:number};
const tokens=(text:string):Token[]=>[...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’&.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu)].map(match=>({text:match[0],start:match.index,end:match.index+match[0].length}));
/** The longest run of words in the text, wherever it sits in a sentence, that `accept` recognises as the name. */
function findName(text:string,words:Token[],accept:(squashed:string)=>boolean):string|null{
 let best:string|null=null;
 for(let from=0;from<words.length;from++)for(let to=Math.min(words.length,from+6);to>from;to--){
  const phrase=text.slice(words[from].start,words[to-1].end);
  if(/[\n:;,!?()]|\.\s/.test(phrase)||phrase.length>VENUE_CARD_LIMITS.name)continue;
  // A venue name is written as a name: its first word is capitalised or a number ("Try Dishoom", "the best bet is Marugame Udon").
  if(!/^[\p{Lu}\d]/u.test(phrase)||!accept(squash(phrase.replace(/^the\s+/i,''))))continue;
  if(!best||phrase.length>best.length)best=phrase;
  break;
 }
 return best;
}
export function buildVenueCards(input:{reply:AssistantReply;message:string;evidence:VenueEvidence;places?:VenuePagePlace[]}):{cards:VenueCard[];readUrl:string|null}{
 const {reply,message,evidence}=input,places=input.places??[];
 const text=[reply.summary,...reply.sections.flatMap(section=>[section.title,...section.items])].join('\n'),words=tokens(text);
 const asked=squash(message),said=squash(text);
 // Search results grouped by the host that published them, booking platforms and guides aside.
 const hosts=new Map<string,{brand:string;pages:URL[];titles:string[]}>(),platformPages:URL[]=[];
 const titled=new Map((evidence.citations??[]).slice(0,40).map(citation=>[cleanVenueLink(citation.url)??'',citation.title]));
 for(const value of [...evidence.urls,...(evidence.searchSourceUrls??[]),...(evidence.citations??[]).map(citation=>citation.url)].slice(0,80)){
  const clean=cleanVenueLink(value);if(!clean)continue;
  const url=new URL(clean);
  if(isBookingPlatformHost(url.hostname)){platformPages.push(url);continue;}
  if(GUIDE.test(url.hostname))continue;
  const key=url.hostname.replace(/^www\./,''),brand=hostBrand(url.hostname);if(brand.length<4)continue;
  const host=hosts.get(key)??{brand,pages:[],titles:[]};hosts.set(key,host);
  if(!host.pages.some(page=>page.href===url.href))host.pages.push(url);
  const title=titled.get(clean);if(title)host.titles.push(...title.split(/\s+[|–—·•-]\s+|:\s+/).map(part=>part.trim()).filter(Boolean));
 }
 const cards:VenueCard[]=[];let readUrl:string|null=null;const found:{name:string;brand:string;website:string;page:URL|null;host:string;booking?:string}[]=[];
 for(const [key,host] of hosts){
  if(found.length>=VENUE_CARD_LIMITS.cards)break;
  // The name the reply uses for this host: the host's own name (alone or with a trade word), or the leading words of
  // a result title on this host. What the owner typed (an area such as "Canary Wharf") is not a recommendation.
  const titleKeys=host.titles.map(title=>squash(title.replace(/^the\s+/i,''))).filter(title=>title.startsWith(host.brand)||host.brand.startsWith(title)&&title.length>=4);
  const name=findName(text,words,phrase=>phrase.length>=4&&(host.brand.startsWith(phrase)&&TRADE.test(host.brand.slice(phrase.length))||phrase.startsWith(host.brand)&&titleKeys.some(title=>title.startsWith(phrase))));
  if(!name||asked.includes(squash(name))||found.some(item=>item.name===name))continue;
  // Branch pages: a path segment that names a place. One is "the" branch only when it is the place asked about or named in the reply.
  const branchSegments=(url:URL)=>segmentsOf(url).filter(segment=>!GENERIC_SEGMENT.test(segment)&&!BOOKING_SEGMENT.test(segment)).map(squash).filter(segment=>segment.length>=4&&segment!==host.brand);
  const wanted=host.pages.filter(url=>{const named=branchSegments(url);return named.length>0&&named.every(segment=>asked.includes(segment)||said.includes(segment)||segment.startsWith(host.brand)&&(asked+said).includes(segment.slice(host.brand.length)));});
  const distinct=[...new Set(wanted.map(url=>url.origin+url.pathname))];
  const page=distinct.length===1?wanted.find(url=>url.origin+url.pathname===distinct[0])!:null;
  const home=host.pages.find(url=>segmentsOf(url).length===0)??new URL(host.pages[0].origin+'/');
  const website=page?page.origin+page.pathname:home.href;
  // "Book" is a booking page for this venue: on its own site, or a platform page whose path names it (and the branch asked about).
  const area=page?branchSegments(page):[];
  const bookingPage=host.pages.find(url=>segmentsOf(url).some(segment=>BOOKING_SEGMENT.test(segment))&&(distinct.length<=1))
   ??platformPages.find(url=>{const path=squash(url.pathname);return path.includes(host.brand)&&(area.length?area.some(segment=>path.includes(segment.startsWith(host.brand)?segment.slice(host.brand.length)||segment:segment)):hosts.size===1&&host.pages.every(candidate=>branchSegments(candidate).length===0));});
  const booking=bookingPage?cleanVenueLink(bookingPage.origin+bookingPage.pathname)??undefined:undefined;
  found.push({name,brand:host.brand,website,page,host:key,...(booking&&booking!==website?{booking}:{})});
 }
 // Buttons and a photo are for a reply about exactly one place: the owner asked for one, one venue is supported,
 // it is named in the summary, and the reply is not a list of several titled entries.
 const listed=reply.sections.reduce((count,section)=>count+(section.items.length>1?section.items.filter(item=>/^[^\n]{2,80}?(?::|\s[-–]\s)/.test(item)).length:0),0);
 const single=found.length===1&&!asksForSeveral(message)&&listed<2&&reply.summary.includes(found[0].name);
 for(const item of found){
  const card:VenueCard={name:item.name,website:item.website};
  if(single){
   if(item.booking)card.booking=item.booking;
   // Branch-specific: the page read must be this venue's own, declare exactly one address for this name, and, on a
   // site with more than one branch, be the branch page itself (never the chain's home page or another branch).
   const readable=item.page?item.page.origin+item.page.pathname:item.website;
   const others=hosts.get(item.host)!.pages.some(url=>url.origin+url.pathname!==readable&&segmentsOf(url).some(segment=>!GENERIC_SEGMENT.test(segment)&&!BOOKING_SEGMENT.test(segment)));
   if(item.page||!others){
    readUrl=readable;
    const declared=places.filter(place=>{try{const url=new URL(place.url);return url.hostname.replace(/^www\./,'')===item.host&&(url.origin+url.pathname).replace(/\/$/,'')===readable.replace(/\/$/,'');}catch{return false;}}).filter(place=>{const other=squash(place.name.replace(/^the\s+/i,''));return other.length>=4&&(other.startsWith(item.brand)||item.brand.startsWith(other));});
    const addresses=new Set(declared.map(place=>squash(place.address)));
    const place=addresses.size===1?declared.find(entry=>entry.photo)??declared[0]:null;
    if(place){
     const map=`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.name}, ${place.address}`).replace(/%20/g,'+')}`;
     if(map.length<=VENUE_CARD_LIMITS.url&&safeVenueUrl(map))card.map=map;
     if(place.photo)card.photo=place.photo;
    }
   }
  }
  cards.push(card);
 }
 return {cards,readUrl:places.length?null:readUrl};
}
