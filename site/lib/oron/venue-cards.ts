import {isBookingPlatformHost} from './dining';
import {VENUE_CARD_LIMITS,TRACKING_PARAM as TRACKING,type AssistantReply,type VenueCard} from './format';
import type {VenuePagePlace} from './venue-public-page';
import {archivedBranchPhoto,pinnedBranch,pinnedBranchPages} from './venue-media';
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
/** A plain https link with no tracking parameters, or nothing. */
export function cleanVenueLink(value:string):string|null{
 const safe=safeVenueUrl(value);if(!safe||safe.length>VENUE_CARD_LIMITS.url)return null;
 const url=new URL(safe);
 for(const key of [...url.searchParams.keys()])if(TRACKING.test(key))url.searchParams.delete(key);
 return url.href.length<=VENUE_CARD_LIMITS.url?url.href:null;
}
/** The owner asked about places to eat or drink, as a question, not a booking. Only a gate: every link and photo still needs evidence. */
export function isVenueDiscoveryRequest(message:string):boolean{
 return message.length<=600&&/\b(?:restaurants?|bistros?|brasseries?|trattorias?|osterias?|pizzerias?|taquerias?|steakhouses?|gastropubs?|diners?|eater(?:y|ies)|taverns?|canteens?|delis?|grills?|caf[eé]s?|coffee|brunch|lunch|dinner|breakfast|supper|eat|eats|food|pubs?|bars?|ramen|sushi|pizza|omakase|izakaya|tapas|bakery|bakeries|dim\s*sum|noodles?|curry|burgers?|tacos?|dumplings?)\b/iu.test(message)
  &&/\b(?:recommend(?:ation)?s?|suggest(?:ion)?s?|where|best|good|great|nice|cheap|inexpensive|affordable|find|any|which|options?|ideas?|places?|spots?|photos?|pictures?|pics?|images?|website|links?|menu|about|worth|reviews?|try|look\s+up|show)\b/i.test(message);
}
const LINK_WORD="(?:links?|urls?|sources?|citations?|buttons?|previews?|websites?)";
const PHOTO_WORD="(?:photos?|pictures?|images?|pics?)";
const DECLINE="\\b(?:no|without|skip(?:\\s+the)?|don(?:'|’)?t\\s+(?:send|include|add|show|give)(?:\\s+(?:me|any))?)\\s+(?:(?:any|a|an|the)\\s+)?";
const ANY_WORD=`(?:${LINK_WORD}|${PHOTO_WORD})`;
/** What a decline covers: "no links", "without sources or photos", "no photos, links or buttons". */
const DECLINED=new RegExp(`${DECLINE}(${ANY_WORD}(?:\\s*(?:,|or|and|nor|&)\\s*(?:any\\s+)?${ANY_WORD})*)`,'gi');
/**
 * What the owner allowed on this reply. Declining photos keeps verified links and buttons; declining links removes
 * every clickable link, the Sources footer and buttons, and still allows a photo only when one was expressly asked
 * for; "text only" turns both off.
 */
export function visualPreference(message:string):{links:boolean;photos:boolean;plain?:true}{
 // "Plain text" or "text only" asks for an ordinary message, not only for one without links: `plain` says so.
 if(/\b(?:text|words)\s+only\b|\bplain\s+text\b/i.test(message))return {links:false,photos:false,plain:true};
 if(/\bjust\s+(?:the\s+)?(?:text|name|names)\b/i.test(message))return {links:false,photos:false};
 let links=true,photos=true,rest=message;
 for(const match of message.matchAll(DECLINED)){
  if(new RegExp(`\\b${LINK_WORD}\\b`,'i').test(match[1]))links=false;
  if(new RegExp(`\\b${PHOTO_WORD}\\b`,'i').test(match[1]))photos=false;
  rest=rest.replace(match[0],' ');
 }
 // Without links a photo has no linked name beside it, so it is sent only when the owner asked for one.
 if(!links&&photos)photos=new RegExp(`\\b${PHOTO_WORD}\\b`,'i').test(rest);
 return {links,photos};
}
/** The owner declined links, sources or pictures, or asked for text only. */
export function wantsPlainReply(message:string):boolean{const allowed=visualPreference(message);return !allowed.links||!allowed.photos;}
/** The owner asked for more than one place. */
const asksForSeveral=(message:string)=>/\b(?:restaurants|places|spots|options|ideas|caf[eé]s|bars|pubs|a\s+few|some|several|a\s+couple|couple\s+of|top\s+\d+|[2-9]|two|three|four|five|list)\b/i.test(message);

/** Hosts that write about venues. They are never a venue's own site, even when the reply names them. */
const GUIDE=/(?:^|\.)(?:timeout\.[a-z.]+|squaremeal\.co\.uk|designmynight\.com|hardens\.com|theinfatuation\.com|eater\.com|standard\.co\.uk|theguardian\.com|telegraph\.co\.uk|bbc\.[a-z.]+|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|youtube\.com|reddit\.com|wikipedia\.org|wikivoyage\.org|michelin\.com|deliveroo\.[a-z.]+|ubereats\.com|just-eat\.[a-z.]+|bing\.com|apple\.com)$/i;
/** Review and search hosts list venues but take no bookings: never a Book link. */
const REVIEW_SITE=/(?:^|\.)(?:google\.[a-z.]+|yelp\.[a-z.]+|tripadvisor\.[a-z.]+)$/i;
const SECOND_LEVEL=new Set(['co','com','org','net','ac','gov']);
const TRADE=/^(?:restaurants?|kitchen|bar|cafe|dining|group|uk|london|official)?$/;
/** Path words that name a kind of page, not a branch. */
const GENERIC_SEGMENT=/^(?:restaurants?|locations?|venues?|branches|stores?|find-?us|our-?restaurants|menus?|our-?menus?|food-?menus?|food|drinks?|about|contact|home|index|en|en-gb|uk|gb|london|book(?:ing|ings)?|reserv(?:e|ations?)|tables?|visit|eat|sites?)$/i;
const BOOKING_SEGMENT=/^(?:book(?:-?a-?table|ing|ings|-?now)?|reserv(?:e|ations?)(?:-?a-?table)?|tables?)$/i;
/** A path word that introduces a list of branches: "/restaurants/canary-wharf". */
const BRANCH_LIST_SEGMENT=/^(?:restaurants?|locations?|venues?|branches|stores?|find-?us|our-?restaurants|sites?)$/i;
const spaced=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
/** The owner typed this name as somewhere to look in or near, not as the venue itself. */
function typedAsLocation(message:string,name:string):boolean{
 const text=` ${spaced(message)} `,key=spaced(name);
 return key.length>0&&new RegExp(` (?:in|near|around|by|within|across|inside|outside|from) (?:the )?${key} `).test(text);
}
/** Words that many places share, so they never show that two places are the same area. */
const GENERIC_AREA_WORD=/^(?:the|circus|square|street|road|lane|avenue|station|park|market|bridge|gate|place|court|gardens?|hill|green|cross|central|north|south|east|west|upper|lower|new|old|high|city|town|centre|center|london|saint)$/;
/**
 * The page's own description of where the place is agrees with the area the owner asked about. "in Soho" must appear
 * whole. "near Piccadilly Circus" is about distance from a landmark, so one distinctive word of it ("piccadilly") is
 * enough; a shared generic word ("circus") never is. No area asked: nothing to contradict.
 */
const AREA_PHRASE=/\b(in|near|around|by|within)\s+((?:the\s+)?\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*){0,3})/gu;
function areaAgrees(message:string,name:string,evidence:string,others:string[]=[]):boolean{
 const own=squash(name),rivals=others.map(squash).filter(other=>other&&other!==own);
 // Area phrases, leaving out ones that are really a venue's name ("near Dishoom").
 const phrases=[...message.matchAll(AREA_PHRASE)].map(match=>({at:match.index,within:/^in$/i.test(match[1]),phrase:match[2].replace(/^the\s+/i,'')})).filter(item=>{const area=squash(item.phrase);return area.length>=3&&area!==own&&!rivals.some(rival=>area===rival||area.startsWith(rival));});
 if(!phrases.length)return true;
 const words=new Set(spaced(evidence).split(' ')),flat=squash(evidence);
 const agrees=(item:typeof phrases[number])=>flat.includes(squash(item.phrase))||!item.within&&spaced(item.phrase).split(' ').some(word=>word.length>=4&&!GENERIC_AREA_WORD.test(word)&&words.has(word));
 if(phrases.length===1)return agrees(phrases[0]);
 // Several areas ("A in X and B in Y"): an area written straight after a venue's name, before the next venue, is
 // that venue's. A venue is held to its own area; a venue with none must match an area that is no other venue's.
 // Names are compared without accents or case ("Zedel" is "Zédel"); a precomposed letter folds to one character,
 // so positions still line up with the message.
 const same=(value:string)=>value.normalize('NFC').replace(/[^\u0000-\u007f]/gu,letter=>{const base=letter.normalize('NFD').replace(/\p{M}/gu,'');return base.length===1?base:letter==='’'?"'":letter;}).toLowerCase(),text=same(message);
 const spans=[name,...others.filter(other=>squash(other)!==own)].map(venue=>({venue,at:text.length===message.normalize('NFC').length&&message.normalize('NFC')===message?text.indexOf(same(venue)):-1})).filter(span=>span.at>=0).sort((a,b)=>a.at-b.at);
 const owner=(item:typeof phrases[number])=>{let found:string|null=null;for(const span of spans)if(span.at<item.at)found=span.venue;return found;};
 const mine=phrases.filter(item=>owner(item)===name);
 if(mine.length)return mine.some(agrees);
 const free=phrases.filter(item=>owner(item)===null);
 return free.length?free.some(agrees):spans.some(span=>span.venue===name);
}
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
/** Why a reply did or did not get a venue card. Fixed words only: safe to log, with no owner text and no address. */
export type VenueCardState='no_official_evidence'|'venue_identity_unresolved'|'not_single'|'branch_unresolved'|'page_needed'|'place_not_declared'|'place_ambiguous'|'place_not_first_party'|'area_mismatch'|'not_food_place'|'card_no_photo'|'card_with_photo'|'card_archived_photo'|'card_pinned_branch'|'shortlist_text'|'shortlist_with_photos';
/** A row that only gives a link or a picture ("Official website: https://...", "![alt](https://...)") is not a listed venue. */
const LINK_ROW=/^(?:[^\n:]{0,60}:\s*)?(?:!?\[[^\]\n]{0,200}\]\(\s*<?https?:\/\/[^\s)>]+>?\s*\)|<?https?:\/\/\S+>?)[.,;]?$/i;
/** Pages read at once for one reply: one for a single venue, up to this many for a shortlist. */
export const VENUE_READ_LIMIT=3;
const MENU_SEGMENT=/^(?:menus?|our-?menus?|food-?menus?)$/i;
/** Row labels that give a detail of one place, written with only a-z and 0-9 kept. Any other label may be a venue. */
const DETAIL_LABEL=/^(?:(?:the|its|exact|official|verified|full|branch|venue|restaurant)*(?:address|location|where|area|neighbou?rhood|postcode|hours|openinghours|openingtimes|open|opens|price|prices|pricerange|cost|budget|photo|photos|image|picture|photocredit|imagecredit|credit|website|site|link|links|map|maps|googlemaps|menu|menus|book|booking|bookings|reservations?|phone|telephone|contact|why|whygo|whyitworks|whyitsgood|verdict|recommendation|answer|shortanswer|vibe|atmosphere|setting|food|cuisine|bestfor|goodfor|goodtoknow|worthknowing|tip|tips|note|notes|order|whattoorder|musttry|highlights?|dishes|rating|reviews?|sources?|branch|status|caveats?|downsides?|pros|cons|nearesttube|neareststation|tube|transport|gettingthere|distance|type|dresscode|service|drinks|summary|overview|details|name|walkins?|queues?|waittime|seating|parking|accessibility|dietary|vegetarian|glutenfree|payment|deposit))$/;
/**
 * `places` are what the pages named in `readUrls` declared, once they have been read; `gone` lists the pages that
 * answered "not found". A reply about several venues gets the same branch checks for each one separately, always
 * on first-party evidence, and each card is marked `listed` so one venue's photo never stands for the whole list.
 */
export function buildVenueCards(input:{reply:AssistantReply;message:string;evidence:VenueEvidence;places?:VenuePagePlace[];gone?:string[];unavailable?:string[]}):{cards:VenueCard[];readUrl:string|null;readUrls:string[];state:VenueCardState;candidates:number;typed:boolean;lead:string|null;catalog:boolean}{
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
 // A pinned branch the owner asked a photo of by its exact name, and the reply confirms (by that name or by the
 // branch's canonical address): its catalogued official page is read as if search had returned it, so the branch is
 // checked on its own page even when search only found an estate, brand, menu or other page. Nothing else is added.
 // That page is the one selected for its site, whatever else search returned for the site (the same page under
 // another spelling, another path, or in another order).
 let catalogPage:string|null=null;const selected=new Map<string,URL>();
 if(new RegExp(`\\b${PHOTO_WORD}\\b`,'i').test(message))for(const website of pinnedBranchPages((site,branch,page)=>{
  const brand=hostBrand(site),whole=brand+branch,count=(text:string,part:string)=>text.split(part).length-1;
  return asked.includes(whole)&&count(asked,brand)===count(asked,whole)&&(said.includes(whole)||text.includes(page.replace(/^https:\/\/(?:www\.)?/,'').replace(/\/$/,'')));
 })){
  const url=new URL(website),key=url.hostname.replace(/^www\./,''),host=hosts.get(key)??{brand:hostBrand(url.hostname),pages:[],titles:[]};hosts.set(key,host);
  // Search may already have returned this page, with or without "www" or a trailing slash: it is not added twice.
  // Either way the catalogued address is the one read.
  const same=(page:URL)=>page.hostname.replace(/^www\./,'')===key&&page.pathname.replace(/\/+$/,'')===url.pathname.replace(/\/+$/,'')&&page.search===url.search;
  if(!host.pages.some(same))host.pages.unshift(url);
  if(!selected.has(key)){selected.set(key,url);catalogPage??=url.href;}
 }
 const messageWords=tokens(message);
 const cards:VenueCard[]=[];let readUrl:string|null=null;const found:{name:string;brand:string;website:string;page:URL|null;host:string;typed:boolean;branch:string[];booking?:string;menu?:string}[]=[];
 for(const [key,host] of hosts){
  if(found.length>=VENUE_CARD_LIMITS.cards)break;
  // The name the reply uses for this host: the host's own name (alone or with a trade word), or the leading words of
  // a result title on this host. What the owner typed (an area such as "Canary Wharf") is not a recommendation.
  const titleKeys=host.titles.map(title=>squash(title.replace(/^the\s+/i,''))).filter(title=>title.startsWith(host.brand)||host.brand.startsWith(title)&&title.length>=4);
  const accept=(phrase:string)=>phrase.length>=4&&(host.brand.startsWith(phrase)&&TRADE.test(host.brand.slice(phrase.length))||phrase.startsWith(host.brand)&&titleKeys.some(title=>title.startsWith(phrase)));
  // A reply may say only "it": the venue is then the one the owner named, held to the first-party checks below.
  const name=findName(text,words,accept)??findName(message,messageWords,accept);
  if(!name||found.some(item=>item.name===name))continue;
  // A name the owner typed may be the area they asked about ("in Canary Wharf"), which is never a recommendation.
  // Typed as a place to look in, it is dropped. Typed any other way ("Brasserie Zédel, with a photo"), it is kept
  // only once its own page declares a place to eat or drink under that name.
  const typed=asked.includes(squash(name));
  if(typed&&typedAsLocation(message,name))continue;
  // Branch pages: a path segment that names a place. One is "the" branch only when it is the place asked about or named in the reply.
  const branchSegments=(url:URL)=>segmentsOf(url).filter(segment=>!GENERIC_SEGMENT.test(segment)&&!BOOKING_SEGMENT.test(segment)).map(squash).filter(segment=>segment.length>=4&&segment!==host.brand);
  const wanted=host.pages.filter(url=>{const named=branchSegments(url);return named.length>0&&!segmentsOf(url).some(segment=>BOOKING_SEGMENT.test(segment)||MENU_SEGMENT.test(segment))&&named.every(segment=>asked.includes(segment)||said.includes(segment)||segment.startsWith(host.brand)&&(asked+said).includes(segment.slice(host.brand.length)));});
  const distinct=[...new Set(wanted.map(url=>url.href))];
  // A page matched only because the reply mentions its slug (a bar or a show on the same site) is this venue's
  // branch only when its own result title leads with the venue; the owner's area or a brand-prefixed slug needs no title.
  const confirmed=(url:URL)=>branchSegments(url).every(segment=>asked.includes(segment)||segment.startsWith(host.brand))||(()=>{const title=titled.get(url.href)?.split(/\s+[|–—·•-]\s+|:\s+/)[0]??'';return squash(title.replace(/^the\s+/i,'')).startsWith(host.brand);})();
  const page=selected.get(key)??(distinct.length===1&&confirmed(wanted[0])?wanted[0]:null);
  if(distinct.length===1&&!page&&!host.pages.some(url=>segmentsOf(url).length===0))continue;
  // Without the branch page, the link is the site's home page or a general page, and only if search returned it.
  const home=host.pages.find(url=>segmentsOf(url).length===0)??host.pages.find(url=>branchSegments(url).length===0&&!segmentsOf(url).some(segment=>BOOKING_SEGMENT.test(segment)||MENU_SEGMENT.test(segment)));
  if(!page&&!home)continue;
  const website=(page??home!).href;
  // "Book" is a booking page for this venue: on its own site, or a platform page whose path names it (and the branch asked about).
  const area=page?branchSegments(page):[];
  const bookingPage=host.pages.find(url=>segmentsOf(url).some(segment=>BOOKING_SEGMENT.test(segment))&&branchSegments(url).every(segment=>area.includes(segment)))
   ??platformPages.find(url=>{if(REVIEW_SITE.test(url.hostname))return false;const path=squash(url.pathname);return path.includes(host.brand)&&(area.length?area.some(segment=>path.includes(segment.startsWith(host.brand)?segment.slice(host.brand.length)||segment:segment)):hosts.size===1&&host.pages.every(candidate=>branchSegments(candidate).length===0));});
  const booking=bookingPage?bookingPage.href:undefined;
  // The venue's own menu page, when search returned one for this venue (and this branch).
  const menuPage=host.pages.find(url=>segmentsOf(url).some(segment=>MENU_SEGMENT.test(segment))&&!segmentsOf(url).some(segment=>BOOKING_SEGMENT.test(segment))&&branchSegments(url).every(segment=>area.includes(segment)));
  const menu=menuPage&&menuPage.href!==website?menuPage.href:undefined;
  found.push({name,brand:host.brand,website,page,host:key,typed,branch:area,...(booking&&booking!==website?{booking}:{}),...(menu?{menu}:{})});
 }
 // A name the owner typed is the venue only when the reply recommends nowhere else; beside another recommendation it is
 // context (an area, a landmark) and gets no card. The owner may still have been asking about it, so the other place
 // is linked in place without a photo or buttons.
 // "Dishoom King's Cross": a second site whose name is only the branch the owner typed straight after another
 // venue's name (an estate or area site) is that venue's area, not a rival venue.
 const times=(whole:string,part:string)=>part?whole.split(part).length-1:0;
 for(let index=found.length-1;index>=0;index--){
  // The area is compared without a leading article: the reply's "The King's Cross branch" is the "King's Cross" the
  // owner typed after the venue's name, whether or not the owner wrote "the".
  const area=squash(found[index].name.replace(/^the\s+/i,''));if(area.length<4||!(found[index].typed||asked.includes(area))||found.length<2)continue;
  if(found.some(other=>{
   if(other===found[index]||other.host===found[index].host)return false;
   // A branch whose catalogued page was selected for this question is the venue: a second site named only by that
   // branch's area is where it is, never a rival to it.
   if(selected.has(other.host)&&other.branch.some(segment=>segment===area||segment===other.brand+area))return true;
   const venue=squash(other.name),joined=venue.endsWith(area)?venue:venue+area;return joined!==area&&times(asked,joined)>0&&times(asked,area)===times(asked,joined);
  }))found.splice(index,1);
 }
 const mixed=found.some(item=>item.typed)&&found.some(item=>!item.typed);
 if(mixed)for(let index=found.length-1;index>=0;index--)if(found[index].typed)found.splice(index,1);
 // Buttons and a photo are for a reply about exactly one place: the owner asked for one, one venue is supported,
 // it is named in the summary, and the reply is not a list of several titled entries.
 // A row labelled with a detail of one place ("Address: ...", "Why go: ...") is not another venue.
 const detailRow=(item:string)=>DETAIL_LABEL.test(squash(/^([^\n]{2,80}?)(?::|\s[-–]\s)/.exec(item)?.[1]??''));
 const listed=reply.sections.reduce((count,section)=>count+(section.items.length>1?section.items.filter(item=>!LINK_ROW.test(item.trim())&&/^[^\n]{2,80}?(?::|\s[-–]\s)/.test(item)&&!detailRow(item.trim())).length:0),0);
 // The summary may lead with "it" and leave the name to a link row or to the owner's own words: the card is then
 // allowed only on the same first-party evidence a named venue needs, and the renderer writes the verified name in.
 const single=found.length===1&&!mixed&&!asksForSeveral(message)&&listed<2;
 const unnamed=single&&!reply.summary.includes(found[0].name);
 const visible=[reply.summary,...reply.sections.flatMap(section=>section.items),reply.followUp??''].join('\n').replace(/!\[[^\]\n]{0,200}\]\([^)\n]*\)/g,' ').replace(/https?:\/\/\S+/gi,' ').toLocaleLowerCase();
 let lead:string|null=null;
 let state:VenueCardState=found.length?'not_single':hosts.size&&!mixed?'venue_identity_unresolved':mixed?'not_single':'no_official_evidence';
 // Several venues (or one supported entry of a longer list): each is checked on its own page, first-party only.
 const multi=!single&&!mixed&&found.length>0;
 // "Dishoom" becomes "Dishoom King's Cross" when the reply writes the verified branch straight after the name.
 const withBranch=(name:string,branch:string)=>{
  const full=`${name} ${branch}`,same=(value:string)=>value.replace(/’/g,"'").toLocaleLowerCase(),haystack=same(text);
  const at=haystack.length===text.length?haystack.indexOf(same(full)):-1;
  return at>=0&&full.length<=VENUE_CARD_LIMITS.name?text.slice(at,at+full.length):name;
 };
 const photoAsked=new RegExp(`\\b${PHOTO_WORD}\\b`,'i').test(message),gone=new Set(input.gone??[]),unavailable=new Set(input.unavailable??[]),readUrls:string[]=[];
 for(const item of found){
  let card:VenueCard={name:item.name,website:item.website};
  let confirmedPlace=false;
  if(single||multi){
   if(item.booking)card.booking=item.booking;
   if(item.menu)card.menu=item.menu;
   // Branch-specific: the page read must be this venue's own and declare exactly one address for this name. On a site
   // with other pages it must be the branch page itself, or a page whose declared place gives the site root or that
   // page as its own address (a one-venue site with menus, bars or shows alongside): never a chain's home page
   // standing in for a branch, and never a place outside the area the owner asked about.
   // A venue the owner named (perhaps with a branch) needs that same first-party evidence even on a one-page result.
   const readable=item.website,pages=hosts.get(item.host)!.pages;
   const others=pages.some(url=>url.href!==readable&&segmentsOf(url).some(segment=>!GENERIC_SEGMENT.test(segment)&&!BOOKING_SEGMENT.test(segment)));
   const branchList=pages.some(url=>{const parts=segmentsOf(url);return parts.some((segment,index)=>BRANCH_LIST_SEGMENT.test(segment)&&index<parts.length-1);});
   const strict=!item.page&&others;
   if(single)state='branch_unresolved';
   if((!strict||!branchList)&&readUrls.length<(single?1:VENUE_READ_LIMIT)){
    if(single)state=places.length?'place_not_declared':'page_needed';
    readUrl??=readable;readUrls.push(readable);
    // A chain's branch page may name its place by the branch alone ("King's Cross"). That is this venue's place only
    // when the place gives this very page as its own, the page is the branch page chosen from the search results,
    // its own title carries the brand, and the place's name is that page's branch.
    const local=(other:string,place:VenuePagePlace)=>place.self===true&&!!place.title&&squash(place.title).includes(item.brand)&&item.branch.some(segment=>segment===other||segment===item.brand+other);
    const branded=(other:string)=>other.startsWith(item.brand)||item.brand.startsWith(other);
    const declared=places.filter(place=>{try{const url=new URL(place.url);return url.hostname.replace(/^www\./,'')===item.host&&(url.origin+url.pathname).replace(/\/$/,'')===(new URL(readable).origin+new URL(readable).pathname).replace(/\/$/,'');}catch{return false;}}).filter(place=>{const other=squash(place.name.replace(/^the\s+/i,''));return other.length>=4&&(branded(other)||local(other,place));});
    const addresses=new Set(declared.map(place=>squash(place.address)));
    const place=addresses.size===1?declared.find(entry=>entry.photo)??declared[0]:null;
    const firstParty=multi||strict||item.typed||unnamed;
    let outcome:VenueCardState|null=null;
    if(declared.length&&!place)outcome='place_ambiguous';
    else if(place&&firstParty&&place.self!==true)outcome='place_not_first_party';
    else if(place&&firstParty&&!areaAgrees(message,item.name,`${place.name} ${place.address} ${place.about??''}`,found.map(entry=>entry.name)))outcome='area_mismatch';
    else if(place&&(multi||item.typed||unnamed)&&place.food!==true)outcome='not_food_place';
    else if(place){
     outcome=place.photo?'card_with_photo':'card_no_photo';
     confirmedPlace=place.food===true;
     // The map is searched by the name people know: the brand with its branch when the page gives the branch alone.
     const label=branded(squash(place.name.replace(/^the\s+/i,'')))||squash(item.name).includes(squash(place.name))?(branded(squash(place.name.replace(/^the\s+/i,'')))?place.name:item.name):`${item.name} ${place.name}`;
     const map=`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${label}, ${place.address}`).replace(/%20/g,'+')}`;
     if(map.length<=VENUE_CARD_LIMITS.url&&safeVenueUrl(map))card.map=map;
     if(place.photo){card.photo=place.photo;if(place.photoBackup&&place.photoBackup!==place.photo)card.photoBackup=place.photoBackup;}
     if(!branded(squash(place.name.replace(/^the\s+/i,''))))card.name=withBranch(item.name,place.name);
    }
    if(single&&outcome)state=outcome;
    // The branch page answered "not found" and the owner asked for a photo of that exact branch: the one pinned
    // image of it on the brand's own site. No dead page, map, booking or menu is attached to it.
    if(!card.map&&gone.has(readable)&&photoAsked){
     const record=archivedBranchPhoto(item.host,branch=>asked.includes(branch)&&(item.branch.length===0||item.branch.some(segment=>segment===branch||segment===item.brand+branch)));
     if(record){card={name:withBranch(item.name,record.label),website:record.website,photo:record.photo,archived:true};confirmedPlace=true;if(single)state='card_archived_photo';}
    }
    // The branch page could not be read (refused, too large, timed out) and declared nothing: the pinned record of
    // that exact branch, when the owner or the reply names it and no other branch page was chosen.
    if(!card.map&&!declared.length&&unavailable.has(readable)&&!gone.has(readable)){
     // The branch is the one asked about and answered: the reply names it whenever it names the brand at all, and
     // the owner named no other branch of the brand (every mention of the brand in the question is this branch).
     // A page selected from the catalog already passed that check on the question and the reply (which may name the
     // branch loosely, "Dishoom in King's Cross", beside the branch's own link), so the same record carries through.
     const about=(branch:string)=>(selected.get(item.host)?.href===readable||(said.includes(item.brand)?said.includes(item.brand+branch):asked.includes(item.brand+branch)))&&times(asked,item.brand)===times(asked,item.brand+branch);
     // Only for that branch's own page from the search results: never the brand's home page or another branch's page.
     const exact=(url:string)=>{try{const one=new URL(url),other=new URL(readable);return one.hostname.replace(/^www\./,'')===other.hostname.replace(/^www\./,'')&&one.pathname.replace(/\/+$/,'')===other.pathname.replace(/\/+$/,'');}catch{return false;}};
     const pinned=pinnedBranch(item.host,branch=>about(branch)&&item.branch.some(segment=>segment===branch||segment===item.brand+branch)),record=pinned&&exact(pinned.website)?pinned:null;
     const map=record?`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${item.brand===squash(item.name)?`${item.name} ${record.label}`:item.name}, ${record.address}`).replace(/%20/g,'+')}`:'';
     if(record&&safeVenueUrl(map)&&!gone.has(record.website)){
      const full=withBranch(item.name,record.label);
      card={name:full!==item.name||!single||squash(item.name)!==item.brand?full:`${item.name} ${record.label}`,website:record.website,map,photo:record.photo,menu:record.menu,...(item.booking?{booking:item.booking}:{})};
      confirmedPlace=true;if(single)state='card_pinned_branch';
     }
    }
   }
  }
  // A page that answered "not found" is never linked.
  if(gone.has(card.website!))continue;
  if(unnamed&&!card.map)delete card.booking;
  // The reply never writes the verified name out ("Yes, it's a good pick"): the caller leads with it.
  if(unnamed&&card.map&&!visible.includes(item.name.toLocaleLowerCase()))lead=item.name;
  if(item.typed&&!confirmedPlace)continue;
  // Any reply that is not about exactly one place (a shortlist, or one pick beside a venue the owner named): the
  // card is one entry of it, never the whole reply's heading, photo or buttons.
  if(!single)card.listed=true;
  cards.push(card);
 }
 if(multi&&cards.length)state=readUrls.length&&input.places===undefined?'page_needed':cards.some(card=>card.photo)?'shortlist_with_photos':'shortlist_text';
 return {cards,readUrl:places.length?null:readUrl,readUrls:places.length?[]:readUrls,state,candidates:found.length,typed:found.some(item=>item.typed),lead,catalog:!!catalogPage&&readUrls.includes(catalogPage)};
}
