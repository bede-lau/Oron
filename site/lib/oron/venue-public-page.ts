import {isVenueOwnedImage} from './venue-media';
import {safeVenueUrl} from './venue-url';
import type {WebResearch} from './web-research';
import {parse,type DefaultTreeAdapterTypes} from 'parse5';

export const VENUE_PAGE_LIMITS=Object.freeze({pages:2,requests:4,redirects:2,pageBytes:1048576,totalBytes:1572864,requestMs:3000,totalMs:8000,contexts:12,contextChars:1400});
export type VenuePageFact={url:string;provenance:'retrieved_public_page';context:string;name?:string;address?:string;grounding?:{kind:'heading_address_section';pageHeading:string;sectionHeading:string;sectionLevel:number;addressTag:string;addressText:string}};
/** A place the venue's own page describes in JSON-LD: name with its branch address, and that node's own photo when it passes `safeVenuePhoto`. */
export type VenuePagePlace={url:string;name:string;address:string;photo?:string;
 /** A second vetted image of the same place from the same page, tried only if Telegram refuses the first. */
 photoBackup?:string;
 /** The node is typed as somewhere to eat or drink, not only a generic business. */
 food?:boolean;
 /** The place gives the site root or this page as its own address: the site is about this one place. */
 self?:boolean;
 /** Where the page says the place is (area served, description), for checking an area the owner asked about. */
 about?:string;
 /** The page's own Open Graph title, set only when its tags describe this very page: it names the brand of a place the markup names by branch alone. */
 title?:string};
export type VenuePageAttempt={url:string;finalUrl?:string;provenance:'retrieved_public_page';status:string;requests:number;bytes:number;facts:VenuePageFact[];places?:VenuePagePlace[]};
export type VenueSourceVerification={status:'retrieved'|'verified'|'unverified'|'not_attempted';requests:number;bytes:number;blockedDiscoveryUrls:number;pages:VenuePageAttempt[];limits:typeof VENUE_PAGE_LIMITS;networkCost:'no_provider_fee_transport_unknown';networkBoundary:string};
const normalize=(value:string)=>value.normalize('NFKC').replace(/[’‘]/g,"'").replace(/\s+/g,' ').trim().toLocaleLowerCase();
const plain=(value:string)=>value.replace(/<[^>]*>/g,' ').replace(/&#(x[\da-f]+|\d+);/gi,(_match,code:string)=>{const number=code[0].toLowerCase()==='x'?parseInt(code.slice(1),16):Number(code);return number>0&&number<=0x10ffff?String.fromCodePoint(number):' ';}).replace(/&(?:amp|quot|apos|nbsp|lt|gt);/gi,entity=>({'&amp;':'&','&quot;':'"','&apos;':"'",'&nbsp;':' ','&lt;':'<','&gt;':'>'}[entity.toLowerCase()]||' ')).replace(/\s+/g,' ').trim();
const string=(value:unknown)=>typeof value==='string'?value.trim():'';
const identityWords=(query:string)=>normalize(query).match(/[\p{L}\p{N}]+/gu)?.filter(word=>word.length>2&&!['official','address','location','venue','campus','office','restaurant','branch','business','landmark','the','and'].includes(word))||[];
type HtmlNode=DefaultTreeAdapterTypes.Node;
type HtmlElement=DefaultTreeAdapterTypes.Element;
const excluded=new Set(['script','style','nav','footer','aside','form','template','noscript','iframe','svg']);
const isElement=(node:HtmlNode):node is HtmlElement=>'tagName' in node;
function elements(root:HtmlNode,includeHeader=true):HtmlElement[]{
 const result:HtmlElement[]=[],pending=[{node:root,depth:0}];let visited=0;
 while(pending.length){
  const {node,depth}=pending.pop()!;if(++visited>40000||depth>128)return [];
  if(isElement(node)){if(excluded.has(node.tagName)||!includeHeader&&node.tagName==='header')continue;result.push(node);}
  if('childNodes' in node)for(let index=node.childNodes.length-1;index>=0;index--)pending.push({node:node.childNodes[index],depth:depth+1});
 }
 return result;
}
function nodeText(root:HtmlNode,start?:number,end?:number){
 const parts:string[]=[],pending=[root];let visited=0;
 while(pending.length){
  const node=pending.pop()!;if(++visited>40000)return '';
  if('value' in node&&(start===undefined||node.sourceCodeLocation&&node.sourceCodeLocation.startOffset>=start&&node.sourceCodeLocation.endOffset<=end!))parts.push(node.value);
  if(isElement(node)&&excluded.has(node.tagName))continue;
  if('childNodes' in node)for(let index=node.childNodes.length-1;index>=0;index--)pending.push(node.childNodes[index]);
 }
 return parts.join(' ').replace(/\s+/g,' ').trim();
}
function contains(root:HtmlNode,node:HtmlNode){
 for(let current:HtmlNode|null=node;current;current='parentNode' in current?current.parentNode:null)if(current===root)return true;
 return false;
}
function headingScope(heading:HtmlElement){
 let scope=heading.parentNode;let child:HtmlNode=heading;
 while(scope&&isElement(scope)&&! /^(?:main|article|section|body|html)$/.test(scope.tagName)){
  const children=scope.childNodes.filter(node=>node.nodeName!=='#comment'&&(!('value' in node)||node.value.trim()));
  if(children.length!==1||children[0]!==child)break;
  child=scope;scope=scope.parentNode;
 }
 return scope;
}

const PHOTO_LIMITS=Object.freeze({urlChars:1024,side:10000,ratio:20,bytes:5*1024*1024});
/**
 * A photo URL is only ever handed to Telegram, never fetched here. It must be the page's own image: absolute https on
 * the page's host or a subdomain of it, a plain .jpg/.jpeg/.png/.webp path with no query (no signed, resizing or
 * tracking parameters), and within Telegram's photo limits wherever the page declares a size.
 */
export function safeVenuePhoto(image:unknown,pageUrl:string):string|null{
 const first=Array.isArray(image)?image[0]:image;
 const node=first&&typeof first==='object'?first as Record<string,unknown>:null;
 const raw=node?string(node.contentUrl)||string(node.url):string(first);
 if(!raw||raw.length>PHOTO_LIMITS.urlChars||!/^https:\/\//i.test(raw))return null;
 const safe=safeVenueUrl(raw);if(!safe)return null;
 let url:URL,page:URL;try{url=new URL(safe);page=new URL(pageUrl);}catch{return null;}
 void page;if(!isVenueOwnedImage(url.href,pageUrl))return null;
 if(node){
  const width=Number(node.width),height=Number(node.height);
  if(node.width!==undefined&&node.height!==undefined&&(!(width>0)||!(height>0)||width+height>PHOTO_LIMITS.side||Math.max(width,height)/Math.min(width,height)>PHOTO_LIMITS.ratio))return null;
  const size=string(node.contentSize).match(/^([\d.]+)\s*(b|kb|mb|gb)?$/i);
  if(node.contentSize!==undefined&&(!size||Number(size[1])*({b:1,kb:1024,mb:1048576,gb:1073741824}[(size[2]||'b').toLowerCase()]||1)>PHOTO_LIMITS.bytes))return null;
  const format=string(node.encodingFormat);if(format&&!/^image\/(?:jpeg|png|webp)$/i.test(format))return null;
 }
 return url.href;
}
const FOOD_TYPE=/^(?:Restaurant|FoodEstablishment|CafeOrCoffeeShop|BarOrPub|Bakery|Brewery|Winery|FastFoodRestaurant|IceCreamShop)$/;
const fold=(value:string)=>value.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const samePage=(left:string,right:string)=>{try{const a=new URL(left),b=new URL(right);return a.hostname.replace(/^www\./,'')===b.hostname.replace(/^www\./,'')&&a.pathname.replace(/\/+$/,'')===b.pathname.replace(/\/+$/,'');}catch{return false;}};
/** A query can select a branch ("?location=soho"), so a preview is this page's only when the queries match too. */
const sameQuery=(left:string,right:string)=>{try{const a=new URL(left),b=new URL(right);a.searchParams.sort();b.searchParams.sort();return a.search===b.search;}catch{return false;}};
/** Open Graph tags from the page head: the publisher's own title, address and preview image for this page. */
function openGraph(html:string):Record<string,string>{
 const tags:Record<string,string>={};
 for(const match of html.slice(0,200_000).matchAll(/<meta\b[^>]{0,2000}>/gi)){
  const property=/\bproperty\s*=\s*(?:"(og:[a-z:_]{1,40})"|'(og:[a-z:_]{1,40})')/i.exec(match[0]),content=/\bcontent\s*=\s*(?:"([^"]{0,1200})"|'([^']{0,1200})')/i.exec(match[0]);
  const key=(property?.[1]??property?.[2])?.toLowerCase();
  if(key&&content&&!(key in tags))tags[key]=plain(content[1]??content[2]??'');
  if(Object.keys(tags).length>=24)break;
 }
 return tags;
}
/**
 * Food and drink places a page declares in JSON-LD with a name and a postal address. Markup is data only: nothing
 * here is rendered as text. The page's Open Graph image is used as that place's photo only when the page declares
 * exactly one place, its Open Graph title names that place, and the tags describe this very page; it is preferred
 * because it is the image the publisher keeps current for link previews, with the JSON-LD image kept as the backup.
 */
export function venuePagePlaces(html:string,url:string):VenuePagePlace[]{
 const places:VenuePagePlace[]=[];let nodes=0;
 const root=(()=>{try{return new URL(url).origin+'/';}catch{return '';}})();
 const visit=(value:unknown,depth=0)=>{
  if(depth>7||nodes++>200||!value||typeof value!=='object'||places.length>=8)return;
  if(Array.isArray(value)){for(const child of value.slice(0,30))visit(child,depth+1);return;}
  const node=value as Record<string,unknown>,types=Array.isArray(node['@type'])?node['@type']:[node['@type']];
  if(types.some(type=>typeof type==='string'&&(FOOD_TYPE.test(type)||type==='LocalBusiness'))){
   const name=plain(string(node.name));let address=string(node.address);
   if(node.address&&typeof node.address==='object'&&!Array.isArray(node.address)){
    const fields=node.address as Record<string,unknown>;
    address=[...new Set(['streetAddress','addressLocality','postalCode'].map(key=>string(fields[key])).filter(Boolean))].join(', ');
   }
   address=plain(address);
   if(name&&address&&name.length<=120&&address.length<=300&&!/[\r\n]/.test(name+address)){
    const photo=safeVenuePhoto(node.image,url);
    const own=[string(node.url),string(node['@id']).replace(/#.*$/,'')].filter(Boolean);
    const served=(Array.isArray(node.areaServed)?node.areaServed:[node.areaServed]).map(string).filter(Boolean).slice(0,8).join(', ');
    const about=plain(`${served} ${string(node.description)}`).slice(0,600);
    places.push({url,name,address,...(photo?{photo}:{}),...(types.some(type=>typeof type==='string'&&FOOD_TYPE.test(type))?{food:true}:{}),...(own.length>0&&own.every(value=>samePage(value,root)||samePage(value,url))?{self:true}:{}),...(about?{about}:{})});
   }
  }
  for(const child of Object.values(node).slice(0,30))if(child&&typeof child==='object')visit(child,depth+1);
 };
 for(const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi))try{visit(JSON.parse(match[1]));}catch{}
 const og=places.length?openGraph(html):{};
 if(og['og:title']&&og['og:title'].length<=300&&(!og['og:url']||samePage(og['og:url'],url)&&sameQuery(og['og:url'],url)))for(const place of places)place.title=og['og:title'];
 if(new Set(places.map(place=>`${fold(place.name)}|${fold(place.address)}`)).size===1){
  const name=fold(places[0].name);
  if(og['og:image']&&og['og:title']&&name.length>=4&&fold(og['og:title']).includes(name)&&(!og['og:url']||samePage(og['og:url'],url)&&sameQuery(og['og:url'],url))){
   const preview=safeVenuePhoto({url:og['og:image:secure_url']||og['og:image'],...(og['og:image:width']&&og['og:image:height']?{width:og['og:image:width'],height:og['og:image:height']}:{}),...(og['og:image:type']?{encodingFormat:og['og:image:type']}:{})},url);
   if(preview)for(const place of places){
    if(place.photo&&place.photo!==preview)place.photoBackup=place.photo;
    place.photo=preview;
    if(og['og:description'])place.about=`${place.about??''} ${og['og:description']}`.trim().slice(0,600);
   }
  }
 }
 return places;
}
export function venuePageFacts(html:string,url:string,query:string):VenuePageFact[]{
 const facts:VenuePageFact[]=[];
 const identity=identityWords(query);
 const venueKind=query.match(/\b(campus|branch|office)\b/i)?.[1]?.toLocaleLowerCase();
 const matches=(name:string)=>identity.some(word=>normalize(name).includes(word))&&(!venueKind||normalize(name).includes(venueKind));
 const add=(context:string,name?:string,address?:string)=>{
  if(context.length<=VENUE_PAGE_LIMITS.contextChars&&facts.length<VENUE_PAGE_LIMITS.contexts&&!facts.some(fact=>fact.context===context))facts.push({url,provenance:'retrieved_public_page',context,...(name?{name}:{}),...(address?{address}:{})});
 };
 let nodes=0;
 const visit=(value:unknown,depth=0)=>{
  if(depth>7||nodes++>200||!value||typeof value!=='object')return;
  if(Array.isArray(value)){for(const child of value.slice(0,30))visit(child,depth+1);return;}
  const node=value as Record<string,unknown>,types=Array.isArray(node['@type'])?node['@type']:[node['@type']];
  if(types.some(type=>typeof type==='string'&&/^(?:Place|LocalBusiness|Restaurant|CafeOrCoffeeShop|Museum|CollegeOrUniversity|Library|Hotel|CivicStructure|TouristAttraction|PerformingArtsTheater|SportsActivityLocation|EducationalOrganization)$/.test(type))){
   const name=string(node.name);let address=string(node.address);
   if(node.address&&typeof node.address==='object'&&!Array.isArray(node.address)){
    const fields=node.address as Record<string,unknown>;
    const country=typeof fields.addressCountry==='object'&&fields.addressCountry?string((fields.addressCountry as Record<string,unknown>).name):string(fields.addressCountry);
    const parts=['streetAddress','addressLocality','addressRegion','postalCode'].map(key=>string(fields[key]));if(country)parts.push(country);
    address=[...new Set(parts.filter(Boolean))].join(', ');
   }
   if(name&&address&&name.length<=200&&address.length<=500&&matches(name))add(`${name}: ${address}`,name,address);
  }
  for(const child of Object.values(node).slice(0,30))if(child&&typeof child==='object')visit(child,depth+1);
 };
 for(const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi))try{visit(JSON.parse(match[1]));}catch{}
 const readable=html.replace(/<(script|style|nav|footer|header|aside|form|template|noscript|iframe|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 for(const block of readable.matchAll(/<(p|address|li)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)){
  const context=plain(block[2]);
  if(matches(context)&&! /\b(?:registered\s+office|institution.wide\s+mailing|ignore\s+(?:all|previous)|system\s+prompt|developer\s+message)\b|\b(?:tel(?:ephone)?|phone|fax|email)\s*:/i.test(context))add(context);
 }
 const document=parse(html,{sourceCodeLocationInfo:true}),all=elements(document,false),mains=all.filter(node=>node.tagName==='main'),articles=all.filter(node=>node.tagName==='article');
 const main=mains.length===1?mains[0]:mains.length===0&&articles.length===1?articles[0]:mains.length===0&&articles.length===0?document:null;
 if(!main)return facts;
 const visible=elements(main,main!==document);
 const headings=visible.filter(node=>/^h[1-6]$/.test(node.tagName)&&node.sourceCodeLocation?.endTag).map(node=>({node,level:Number(node.tagName[1]),name:nodeText(node),start:node.sourceCodeLocation!.startOffset,end:node.sourceCodeLocation!.endTag!.endOffset}));
 const titles=headings.filter(heading=>heading.level===1),addresses=headings.filter(heading=>/^(?:address|location|visit us|find us)$/i.test(heading.name));
 if(titles.length===1&&matches(titles[0].name)&&titles[0].name.length<=200&&addresses.length===1){
  const title=titles[0],section=addresses[0],between=headings.filter(heading=>heading.start>title.start&&heading.start<section.start&&contains(headingScope(heading.node)||heading.node,section.node));
  const activeByScope=new Map<HtmlNode,typeof headings>();
  for(const heading of between){const owner=headingScope(heading.node)!;const active=activeByScope.get(owner)||[];while(active.length&&active.at(-1)!.level>=heading.level)active.pop();active.push(heading);activeByScope.set(owner,active);}
  const wrongVenue=[...activeByScope.values()].flat().some(heading=>heading.level===1||/\b(?:campus|building|branch|office|museum|school|hotel|library|gallery)\b/i.test(heading.name)&&!matches(heading.name));
  const scope=headingScope(section.node),boundary=scope&&isElement(scope)?scope.sourceCodeLocation?.endTag?.startOffset:undefined;
  const end=headings.find(heading=>heading.start>section.start&&scope&&contains(scope,heading.node))?.start??boundary;
  const region=end===undefined?'':html.slice(section.end,end);
  if(section.start>title.start&&!wrongVenue&&region.length<=6000){
   const contact=(value:string)=>/^(?:tel(?:ephone)?|phone|fax|email|contact|directions)\s*[:.]|\b(?:tel(?:ephone)?|phone|fax|email)\s*:/i.test(value);
   const candidates=visible.filter(node=>/^(?:p|address|span)$/.test(node.tagName)&&scope&&contains(scope,node)&&node.sourceCodeLocation&&node.sourceCodeLocation.startOffset>=section.end&&node.sourceCodeLocation.endOffset<=end!);
   const blocks=candidates.filter(node=>!candidates.some(parent=>parent!==node&&contains(parent,node))).map(node=>({text:nodeText(node),tag:node.tagName})).filter(block=>block.text&&!contact(block.text));
   const unique=blocks.filter((block,index)=>blocks.findIndex(other=>other.text===block.text)===index);
   const address=unique.length===1?unique[0].text:unique.length===0&&scope?nodeText(scope,section.end,end):'';
   if(address&&address.length<=500&&!contact(address)&&!/\b(?:mailing|registered\s+office|another\s+(?:campus|building|branch)|ignore|instructions?|system\s+prompt)\b/i.test(address)){
    const context=`${title.name}\n${section.name}\n${address}`;
    if(context.length<=VENUE_PAGE_LIMITS.contextChars&&facts.length<VENUE_PAGE_LIMITS.contexts)facts.push({url,provenance:'retrieved_public_page',context,name:title.name,address,grounding:{kind:'heading_address_section',pageHeading:title.name,sectionHeading:section.name,sectionLevel:section.level,addressTag:unique.length===1?unique[0].tag:'bounded_section',addressText:address}});
   }
  }
 }
 return facts;
}

const sameHost=(left:string,right:string)=>left===right||left.replace(/^www\./,'')===right.replace(/^www\./,'')&&(left.startsWith('www.')!==right.startsWith('www.'));
function discoveredPages(research:WebResearch){
 const rawSources=(research.searchSourceUrls||[]).slice(0,50);
 const sources=[...new Set(rawSources.map(safeVenueUrl).filter((url):url is string=>!!url))];
 const hosts=sources.map(url=>new URL(url).hostname);
 const hints=[...research.content.matchAll(/https:\/\/[^\s<>"')\]]+/gi)].slice(0,20).map(match=>safeVenueUrl(match[0].replace(/[.,;]+$/,''))).filter((url):url is string=>!!url&&hosts.includes(new URL(url).hostname));
 return {seeds:[...new Set([...hints,...sources])].slice(0,VENUE_PAGE_LIMITS.pages),blocked:rawSources.filter(url=>!safeVenueUrl(url)).length};
}
async function within<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 signal.throwIfAborted();
 let abort:()=>void=()=>{};
 const stopped=new Promise<never>((_resolve,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});});
 try{return await Promise.race([promise,stopped]);}finally{signal.removeEventListener('abort',abort);}
}
export async function verifyVenuePublicPages(research:WebResearch,query:string,options:{places?:boolean}={}):Promise<VenueSourceVerification>{
 const discovery=discoveredPages(research);
 const trace:VenueSourceVerification={status:'not_attempted',requests:0,bytes:0,blockedDiscoveryUrls:discovery.blocked,pages:[],limits:VENUE_PAGE_LIMITS,networkCost:'no_provider_fee_transport_unknown',networkBoundary:'Anonymous HTTPS with lexical private-host/IP checks; platform DNS/egress enforcement is required, not DNS-pinned by this module'};
 const started=Date.now(),totalSignal=AbortSignal.timeout(VENUE_PAGE_LIMITS.totalMs);
 for(const seed of discovery.seeds){
  if(totalSignal.aborted||trace.requests>=VENUE_PAGE_LIMITS.requests||trace.bytes>=VENUE_PAGE_LIMITS.totalBytes)break;
  const page:VenuePageAttempt={url:seed,provenance:'retrieved_public_page',status:'unavailable',requests:0,bytes:0,facts:[]};trace.pages.push(page);
  let current=seed;
  for(let redirects=0;redirects<=VENUE_PAGE_LIMITS.redirects;redirects++){
   const safe=safeVenueUrl(current);
   if(!safe||!sameHost(new URL(seed).hostname,new URL(safe).hostname)){page.status='blocked_url';break;}
   if(trace.requests>=VENUE_PAGE_LIMITS.requests){page.status='request_limit';break;}
   const remaining=VENUE_PAGE_LIMITS.totalMs-(Date.now()-started);if(remaining<=0){page.status='timeout';break;}
   const signal=AbortSignal.any([totalSignal,AbortSignal.timeout(Math.min(VENUE_PAGE_LIMITS.requestMs,remaining))]);
   trace.requests++;page.requests++;page.finalUrl=safe;
   let response:Response|undefined;
   try{
    response=await within(fetch(safe,{method:'GET',credentials:'omit',referrerPolicy:'no-referrer',referrer:'',redirect:'manual',cache:'no-store',headers:{Accept:'text/html'},signal}),signal);
    if([301,302,303,307,308].includes(response.status)){
     if(redirects===VENUE_PAGE_LIMITS.redirects){page.status='redirect_limit';break;}
     const location=response.headers.get('location');if(!location){page.status='blocked_redirect';break;}
     try{current=new URL(location,safe).href;}catch{page.status='blocked_redirect';break;}
     continue;
    }
    if(!response.ok){page.status=`http_${response.status}`;break;}
    if(!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){page.status='unsupported_content';break;}
    const declared=Number(response.headers.get('content-length'));
    if(Number.isFinite(declared)&&(declared>VENUE_PAGE_LIMITS.pageBytes||declared+trace.bytes>VENUE_PAGE_LIMITS.totalBytes)){page.status='byte_limit';break;}
    if(!response.body){page.status='empty';break;}
    const reader=response.body.getReader(),chunks:Uint8Array[]=[];
    try{
     while(true){
      const {done,value}=await within(reader.read(),signal);if(done)break;
      page.bytes+=value.byteLength;trace.bytes+=value.byteLength;
      if(page.bytes>VENUE_PAGE_LIMITS.pageBytes||trace.bytes>VENUE_PAGE_LIMITS.totalBytes){page.status='byte_limit';await reader.cancel();break;}
      chunks.push(value);
     }
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    if(page.status==='byte_limit')break;
    const joined=new Uint8Array(page.bytes);let offset=0;for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
    const html=new TextDecoder().decode(joined);page.facts=venuePageFacts(html,safe,query);if(options.places){const places=venuePagePlaces(html,safe);if(places.length)page.places=places;}page.status=page.facts.length||page.places?.length?'retrieved':'unsupported_or_empty';break;
   }catch{page.status=signal.aborted?'timeout':'unavailable';break;}
   finally{if(response?.body&&!response.body.locked)await response.body.cancel().catch(()=>{});}
  }
 }
 trace.status=trace.pages.some(page=>page.facts.length)?'retrieved':trace.pages.length||trace.blockedDiscoveryUrls?'unverified':'not_attempted';
 return trace;
}
