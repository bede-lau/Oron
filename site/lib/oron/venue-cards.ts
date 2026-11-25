import {officialSiteFrom} from './dining';
import {VENUE_CARD_LIMITS,type AssistantReply,type VenueCard} from './format';
import type {VenuePagePlace} from './venue-public-page';
import {safeVenueUrl} from './venue-url';

/**
 * Venue cards for a public recommendation reply. Every link is evidence, never a guess: the website and booking
 * link are search-result URLs that positively match the venue's own name (`officialSiteFrom`), and the map and photo
 * come only from the one place that venue's own retrieved page declares. Anything unmatched or ambiguous is left
 * out, and the reply stays readable text.
 */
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
 return message.length<=600&&/\b(?:restaurants?|bistro|caf[eé]s?|coffee|brunch|lunch|dinner|breakfast|supper|eat|food|pubs?|bars?|ramen|sushi|pizza|omakase|izakaya|tapas|bakery|dim\s*sum)\b/i.test(message)
  &&/\b(?:recommend|suggest|where|best|good|great|nice|cheap|inexpensive|affordable|find|any|which|options?|ideas?|places?|spots?)\b/i.test(message);
}
/** The owner asked for text only: no links, buttons or photos. */
export function wantsPlainReply(message:string):boolean{
 return /\b(?:no|without|skip(?:\s+the)?|don(?:'|’)?t\s+(?:send|include|add|show)(?:\s+(?:me|any))?)\s+(?:any\s+)?(?:links?|urls?|sources?|photos?|pictures?|images?|pics?|buttons?|previews?)\b|\b(?:text|words)\s+only\b|\bjust\s+(?:the\s+)?(?:text|name|names)\b/i.test(message);
}
/** Names the reply itself leads its items with ("Dishoom Canary Wharf: ..."), in order. */
function candidateNames(reply:AssistantReply):string[]{
 const names:string[]=[];
 for(const section of reply.sections)for(const item of section.items){
  const lead=item.split('\n')[0].replace(/^\s*(?:\d+[.)]\s*|[-•*]\s*)/,'').split(/\s*(?::|\s[-–]\s|\(|,|\s\|\s)/)[0].trim();
  if(lead.length>=4&&lead.length<=VENUE_CARD_LIMITS.name&&!names.includes(lead))names.push(lead);
 }
 // A single pick is usually named at the start of the summary ("Pergola Canary Wharf is a good cheap pick").
 // A wrong guess here is harmless: a name gets a card only when a search result's own domain matches it.
 const lead=reply.summary.match(/^(?:try\s+|go\s+(?:for|to)\s+|i(?:'|’)d\s+(?:go\s+(?:for|to)|pick|try)\s+)?((?:(?:\p{Lu}|\d)[\p{L}\p{N}'’&.-]*|&|and|of|the|de|la|le)(?:\s+(?:(?:\p{Lu}|\d)[\p{L}\p{N}'’&.-]*|&|and|of|the|de|la|le)){0,6})/u)?.[1].replace(/\s+(?:and|of|the|de|la|le|&)$/,'').trim();
 if(lead&&lead.length>=4&&lead.length<=VENUE_CARD_LIMITS.name&&!names.includes(lead))names.push(lead);
 return names;
}
export function buildVenueCards(input:{reply:AssistantReply;urls:string[];places?:VenuePagePlace[]}):VenueCard[]{
 const text=[input.reply.summary,...input.reply.sections.flatMap(section=>section.items)].join('\n'),places=input.places??[];
 // A reply with no list still names its venue in the summary: a place its own page declares counts when the reply says that exact name.
 const names=[...candidateNames(input.reply),...places.map(place=>place.name).filter(name=>name.length>=4&&text.includes(name))];
 const cards:VenueCard[]=[];
 for(const name of names){
  if(cards.length>=VENUE_CARD_LIMITS.cards)break;
  const found=officialSiteFrom(name,input.urls);
  const website=found.officialSite?cleanVenueLink(found.officialSite):null;
  if(!website||cards.some(card=>card.website===website))continue;
  const host=new URL(website).hostname.replace(/^www\./,'');
  const booking=found.bookingLinks.map(cleanVenueLink).find((link):link is string=>!!link&&link!==website);
  // Branch-specific: the venue's own host must declare exactly one place this name can mean.
  const key=squash(name);
  const declared=places.filter(place=>{try{return new URL(place.url).hostname.replace(/^www\./,'')===host;}catch{return false;}}).filter(place=>{const other=squash(place.name);return other.length>=4&&(other.includes(key)||key.includes(other));});
  const addresses=new Set(declared.map(place=>squash(place.address)));
  const place=addresses.size===1?declared.find(item=>item.photo)??declared[0]:null;
  const map=place?cleanVenueLink(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place.name}, ${place.address}`).replace(/%20/g,'+')}`):null;
  cards.push({name,website,...(map?{map}:{}),...(booking?{booking}:{}),...(place?.photo?{photo:place.photo}:{})});
 }
 return cards;
}
