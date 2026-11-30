// Shopping sessions: discovery, product reads, the browser task queue, selection and the checkout state machine.
// One record per session, changed only by compare-and-swap. Oron reads; the owner approves the one cart change;
// payment, sign-in and merchant challenges are always the owner's.
import {SHOP_LIMITS,type ShopCapture,type ShopOption} from '../../browser-companion/shopping.mjs';
import {assessOffer,catalogOffer,CATALOG_PRICE_NOTE,genericMerchant,knownMerchantForHost,publicStoreHost,sameStoreHost,canonicalProductUrl,isProductUrl,captureFromHtml,formatMoney,interpretCapture,applyIntent,parseShoppingRequest,rankOffers,tokens,type Money,type Offer,type OfferVariant,type Ranking,type ShopMerchant,type ShopRequest,type Verdict} from './shopping';

export class ShoppingError extends Error{readonly status:number;readonly code:string;constructor(status:number,message:string,code='shopping_error'){super(message);this.status=status;this.code=code;}}
export type ShopCandidate={id:string;merchantId:string;url:string;title:string;source:'merchant_search'|'public_search'|'catalog'|'owner_link'|'owner_opened';state:'pending'|'read'|'failed'|'blocked'|'needs_browser';note:string;attempts:number};
export type ShopOffer={id:string;candidateId:string;offer:Offer;verdict:Verdict};
export type ShopSelect={kind:ShopOption['kind'];control:string;value:string;url:string;name:string;label:string};
export type ShopTask={id:string;kind:'search'|'read'|'recheck'|'add_to_cart'|'cart';merchantId:string;url:string;candidateId?:string;/** A public catalogue page: its priced cards are kept as listing prices. */catalog?:boolean;state:'queued'|'claimed'|'acting'|'done'|'failed'|'blocked';attempts:number;leaseUntil:number;deviceId?:string;note:string;select?:ShopSelect[];createdAt:number};
export type ShopReview={url:string;itemId:string;title:string;price:Money;variant:OfferVariant[];delivery:Offer['delivery'];availability:Offer['availability'];checkedAt:number};
export type ShopCheckout={state:'rechecking'|'awaiting_approval'|'changed'|'approved'|'adding'|'in_cart'|'cart_mismatch'|'cart_rechecking'|'cart_unverified'|'manual_cart'|'blocked'|'failed'|'ordered_test';offerId:string;expected:{title:string;itemId:string;price:Money|null;variant:OfferVariant[]};review:ShopReview|null;changes:string[];/** What the basket page did not show, so it could not be confirmed. */unknowns:string[];approval:{price:Money;expiresAt:number}|null;cart:{title:string;price:Money|null;quantity:number|null;variant:string}[]|null;handoffUrl:string;note:string;order:{id:string;total:string;status:string}|null;/** Set only when the basket holds exactly the approved item, option and quantity and differs in price alone: the owner may approve this observed price. Nothing is added again. */priceReview?:{title:string;variant:string;approved:Money;basket:Money;observedAt:number}|null;/** The basket price the owner approved after a price-only difference. Used once, for one re-read of the basket. */basketApproval?:{price:Money;expiresAt:number}|null};
export type ShopMerchantState={id:string;name:string;host:string;limitation:string;discovery:string;state:'read'|'needs_browser'|'blocked'|'empty'|'error'};
export type ShopSession={id:string;revision:number;conversationId:string;request:ShopRequest;status:'ready'|'needs_browser'|'empty'|'closed';merchants:ShopMerchantState[];candidates:ShopCandidate[];offers:ShopOffer[];tasks:ShopTask[];ranking:Ranking;checkout:ShopCheckout|null;steps:{at:number;text:string}[];createdAt:number;updatedAt:number};
export type ShoppingDeps={
 /** Reads one merchant page without a browser. Throws only for transport failures. */
 read?:(url:string,merchant:ShopMerchant,owner:string)=>Promise<ShopCapture>;
 /** Domain-scoped public web search returning addresses on that merchant. null turns it off. */
 publicSearch?:((query:string,merchant:ShopMerchant)=>Promise<{urls:string[];note?:string}>)|null;
 /** Extra merchants the owner can name (the simulated shops). */
 merchants?:ShopMerchant[];
 /** Confirms a receipt against the simulated shop's own records. */
 fixtureOrders?:(owner:string,merchant:ShopMerchant)=>Promise<{id:string;total:number;status:string}[]>;
 /**
  * Reads a descriptive request ("a towel for the gym that dries quickly, no cotton") into structured intent with
  * Oron's interpretation model. One bounded call per search; any failure leaves the offline reading in place.
  */
 intent?:((description:string)=>Promise<unknown>)|null;
 now?:()=>number;
};
const KIND='shopping-session',READS_PER_MERCHANT=4,LEASE_MS=90_000,MAX_ATTEMPTS=3,APPROVAL_MS=10*60_000,STALE_MS=30*60_000;
const fail=(status:number,message:string,code?:string):never=>{throw new ShoppingError(status,message,code);};
const text=(value:unknown,max:number)=>typeof value==='string'?value.replace(/[\u0000-\u0008\u000b-\u001f]/g,' ').slice(0,max):'';
/** Device input is untrusted: keep only the known fields, bounded. */
export function normalizeCapture(raw:unknown):ShopCapture{
 if(!raw||typeof raw!=='object')fail(400,'Send a page reading.','invalid_capture');
 const input=raw as Record<string,unknown>,list=(value:unknown,max:number)=>Array.isArray(value)?value.slice(0,max):[];
 let url='';try{const parsed=new URL(String(input.url));if(!/^https?:$/.test(parsed.protocol)||parsed.username||parsed.password)throw Error();parsed.hash='';url=parsed.href;}catch{fail(400,'That page address is not supported.','invalid_capture');}
 const record=(value:unknown,max:number)=>Object.fromEntries(Object.entries(value&&typeof value==='object'?value as Record<string,unknown>:{}).slice(0,40).map(([key,item])=>[text(key,60),text(item,max)]));
 const order=input.order&&typeof input.order==='object'?input.order as Record<string,unknown>:null;
 const full:ShopCapture={url,title:text(input.title,300),h1:text(input.h1,300),canonical:text(input.canonical,2000),slots:record(input.slots,SHOP_LIMITS.slot),hasAddToCart:input.hasAddToCart===true,meta:record(input.meta,600),
  microdata:list(input.microdata,40).map(item=>({prop:text(item?.prop,40),value:text(item?.value,200),struck:item?.struck===true})),struckPrices:list(input.struckPrices,8).map(item=>text(item,60)),
  jsonLd:list(input.jsonLd,SHOP_LIMITS.jsonLd).map(item=>text(item,SHOP_LIMITS.jsonLdChars)),text:text(input.text,SHOP_LIMITS.text),
  results:list(input.results,SHOP_LIMITS.results).map(item=>({url:text(item?.url,2000),title:text(item?.title,300),priceText:text(item?.priceText,40),sponsored:item?.sponsored===true})),
  links:list(input.links,SHOP_LIMITS.links).map(item=>({url:text(item?.url,2000),text:text(item?.text,220),priceText:text(item?.priceText,40)})),
  options:list(input.options,SHOP_LIMITS.options).map(option=>({name:text(option?.name,80),kind:option?.kind==='radio'||option?.kind==='link'?option.kind:'select',control:text(option?.control,120),values:list(option?.values,SHOP_LIMITS.optionValues).map(value=>({label:text(value?.label,120),value:text(value?.value,200),url:text(value?.url,2000),selected:value?.selected===true,available:value?.available!==false}))})),
  cart:list(input.cart,SHOP_LIMITS.cartLines).map(line=>({title:text(line?.title,300),priceText:text(line?.priceText,40),quantity:text(line?.quantity,6),variant:text(line?.variant,160),ref:text(line?.ref,60)})),
  cartTotal:text(input.cartTotal,60),order:order&&text(order.id,60)?{id:text(order.id,60),status:text(order.status,40),total:text(order.total,40)}:null,
  blockers:list(input.blockers,6).map(item=>text(item,20)).filter(item=>['challenge','login','payment','refused'].includes(item)),capturedAt:Date.now()};
 // The companion already strips these pages. Enforce it again here so no other client can send more.
 const bare:ShopCapture={...full,url:(()=>{const parsed=new URL(url);return parsed.origin+parsed.pathname;})(),title:'',h1:'',canonical:'',slots:{},hasAddToCart:false,meta:{},microdata:[],struckPrices:[],jsonLd:[],text:'',results:[],links:[],options:[],cart:[],cartTotal:'',order:null};
 if(full.blockers.length)return bare;
 if(full.cart.length||/\/(?:cart|basket|bag)(?:[/.]|$)/i.test(new URL(url).pathname))return {...bare,cart:full.cart,cartTotal:full.cartTotal};
 return full;
}
const sameMoney=(a:Money|null,b:Money|null)=>!!a&&!!b&&a.currency===b.currency&&Math.abs(a.amount-b.amount)<0.005;
const variantText=(variant:OfferVariant[])=>variant.map(item=>`${item.name}: ${item.value}`).join(', ');
const titleMatches=(a:string,b:string)=>{const left=new Set(tokens(a)),right=tokens(b);if(!left.size||!right.length)return false;const shared=right.filter(word=>left.has(word)).length;return shared/Math.min(left.size,new Set(right).size)>=0.7;};

/** Reads at most `limit` bytes of a response body, then stops the download. */
async function boundedText(response:Response,limit:number):Promise<string>{
 const reader=response.body?.getReader();if(!reader)return '';
 const decoder=new TextDecoder();let text='',size=0;
 for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;text+=decoder.decode(value,{stream:true});if(size>=limit){await reader.cancel().catch(()=>{});break;}}
 return (text+decoder.decode()).slice(0,limit);
}
/** Plain server read of one merchant page: https only, same host only, honest user agent, no cookies. */
export async function networkRead(url:string,merchant:ShopMerchant,signal?:AbortSignal):Promise<ShopCapture>{
  let current=url;
  for(let hop=0;hop<4;hop++){
   const parsed=new URL(current);
   // Only the store's own host is read. A redirect the store itself makes between its bare and www name is followed; any other site is not.
   if(parsed.protocol!=='https:'||parsed.port||!sameStoreHost(parsed.host,merchant.host)||(!merchant.profile&&!publicStoreHost(parsed.host)))return {...captureFromHtml(current,'',200,Date.now()),blockers:[]};
   const timeout=AbortSignal.timeout(12_000);
   const response=await fetch(current,{redirect:'manual',signal:signal?AbortSignal.any([signal,timeout]):timeout,headers:{'User-Agent':'OronShoppingReader/1.0 (personal shopping assistant; read-only)','Accept':'text/html,application/xhtml+xml','Accept-Language':'en-GB,en;q=0.8'}});
   if(response.status>=300&&response.status<400&&response.headers.get('location')){current=new URL(response.headers.get('location')!,current).href;await response.body?.cancel();continue;}
   const html=await boundedText(response,2_500_000);
   const capture=captureFromHtml(current,html,response.status,Date.now());
   if(response.status===404||response.status===410)return {...capture,title:capture.title||'Not found',status:response.status};
   return capture;
  }
  return {...captureFromHtml(current,'',200,Date.now()),blockers:['challenge']};
 }

export function shoppingStore(database:D1Database,deps:ShoppingDeps={}){
 const clock=deps.now??Date.now,extra=deps.merchants??[];
 const merchantOf=(session:ShopSession,id:string)=>session.request.merchants.find(item=>item.id===id)??fail(409,'That store is not part of this search.');
 const step=(session:ShopSession,message:string)=>{session.steps=[...session.steps,{at:clock(),text:message}].slice(-60);};
 async function row(owner:string,id:string){const found=typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)?await database.prepare(`SELECT data FROM records WHERE owner=? AND kind='${KIND}' AND id=?`).bind(owner,id).first<{data:string}>():null;if(!found)fail(404,'Shopping search not found.','not_found');return {raw:found!.data,session:JSON.parse(found!.data) as ShopSession};}
 async function save(owner:string,previous:string|null,session:ShopSession){
  session.revision+=1;session.updatedAt=clock();const data=JSON.stringify(session);
  if(previous===null){await database.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(session.id,owner,KIND,data,clock(),clock()).run();return;}
  const changed=await database.prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='${KIND}' AND id=? AND data=?`).bind(data,clock(),owner,session.id,previous).run();
  if(!changed.meta.changes)fail(409,'That search just changed. Check the latest version.','conflict');
 }
 /** Applies a change to the latest stored session, retrying when another writer got there first. */
 async function mutate<T>(owner:string,id:string,change:(session:ShopSession)=>Promise<T>|T):Promise<{session:ShopSession;result:T}>{
  for(let attempt=0;;attempt++){
   const {raw,session}=await row(owner,id);const result=await change(session);
   // A change that touched nothing is not a write: it must not bump the revision or reorder recent searches.
   if(JSON.stringify(session)===raw)return {session,result};
   try{await save(owner,raw,session);return {session,result};}catch(error){if(!(error instanceof ShoppingError)||error.code!=='conflict'||attempt>=4)throw error;}
  }
 }
 const read=async(url:string,merchant:ShopMerchant,owner:string)=>deps.read?deps.read(url,merchant,owner):networkRead(url,merchant);
 const recompute=(session:ShopSession)=>{
  session.offers=session.offers.map(item=>({...item,verdict:assessOffer(item.offer,session.request)}));
  const waiting=session.tasks.some(task=>task.state==='queued'||task.state==='claimed'||task.state==='acting');
  for(const merchant of session.merchants){
   const offers=session.offers.filter(item=>item.offer.merchantId===merchant.id).length,pending=session.tasks.some(task=>task.merchantId===merchant.id&&(task.state==='queued'||task.state==='claimed')&&(task.kind==='search'||task.kind==='read'));
   const blocked=session.tasks.some(task=>task.merchantId===merchant.id&&task.state==='blocked'&&(task.kind==='search'||task.kind==='read'))||session.candidates.some(candidate=>candidate.merchantId===merchant.id&&candidate.state==='blocked');
   merchant.state=pending?'needs_browser':offers?'read':blocked?'blocked':merchant.state==='error'?'error':'empty';
  }
  // Anything not read is a reason not to call the best known total the cheapest.
  const gaps=session.merchants.flatMap(merchant=>merchant.state==='needs_browser'?[`${merchant.name} is waiting for your paired browser`]:merchant.state==='blocked'?[`${merchant.name} asked for a sign-in or verification`]:merchant.state==='read'?[]:[`nothing on ${merchant.name} could be read`]);
  const failed=session.candidates.filter(candidate=>candidate.state==='failed'&&candidate.attempts>0&&!/not a (?:readable )?product page/.test(candidate.note)).length;
  if(failed)gaps.push(`${failed} listing(s) could not be opened`);
  const unread=session.candidates.filter(candidate=>(candidate.state==='needs_browser'||candidate.state==='blocked')&&session.merchants.some(merchant=>merchant.id===candidate.merchantId&&merchant.state==='read')).length;
  if(unread)gaps.push(`${unread} listing(s) were found but not read`);
  const cards=session.offers.filter(item=>item.offer.priceSource==='catalog_card').length;
  if(cards)gaps.push(`${cards} catalogue lead(s) still need an item-page recheck`);
  session.ranking=rankOffers(session.offers,session.request,gaps);
  if(session.status!=='closed')session.status=waiting&&!session.checkout?'needs_browser':session.offers.length?'ready':waiting?'needs_browser':'empty';
 };
 const queue=(session:ShopSession,task:Pick<ShopTask,'kind'|'merchantId'|'url'>&Partial<ShopTask>)=>{
  if(session.tasks.some(item=>item.kind===task.kind&&item.url===task.url&&(item.state==='queued'||item.state==='claimed')))return;
  const created:ShopTask={id:crypto.randomUUID(),state:'queued',attempts:0,leaseUntil:0,note:'',createdAt:clock(),...task};session.tasks=[...session.tasks,created].slice(-80);
 };
 const addCandidates=(session:ShopSession,merchant:ShopMerchant,found:{url:string;title:string}[],source:ShopCandidate['source'])=>{
  const want=[...session.request.want.product,...session.request.want.materials.flatMap(name=>tokens(name))];
  const scored=found.map(item=>{const url=canonicalProductUrl(merchant,item.url);let title=item.title;if(!title){try{title=decodeURIComponent(new URL(url).pathname.split('/').filter(part=>part.length>8).sort((a,b)=>b.length-a.length)[0]??'').replace(/[-_+]+/g,' ').replace(/\.html?$/,'').trim();}catch{title='';}}const words=new Set(tokens(title));return {url,title,score:session.request.want.product.filter(word=>words.has(word)).length*10+want.filter(word=>words.has(word)).length};})
   .filter(item=>item.url&&((source!=='merchant_search'&&source!=='catalog')||item.score>=10*Math.min(1,session.request.want.product.length)||!item.title));
  scored.sort((a,b)=>b.score-a.score);const added:ShopCandidate[]=[];
  for(const item of scored){if(session.candidates.some(candidate=>candidate.url===item.url)||(source!=='owner_link'&&session.candidates.filter(candidate=>candidate.merchantId===merchant.id).length>=12))continue;const candidate:ShopCandidate={id:crypto.randomUUID(),merchantId:merchant.id,url:item.url,title:item.title.slice(0,240),source,state:'pending',note:'',attempts:0};session.candidates.push(candidate);added.push(candidate);}
  return added;
 };
 const upsertOffer=(session:ShopSession,candidate:ShopCandidate,offer:Offer)=>{
  candidate.state='read';candidate.title=offer.title;candidate.note='';
  const existing=session.offers.find(item=>item.candidateId===candidate.id||item.offer.url===offer.url);
  const entry:ShopOffer={id:existing?.id??crypto.randomUUID(),candidateId:candidate.id,offer,verdict:assessOffer(offer,session.request)};
  session.offers=existing?session.offers.map(item=>item===existing?entry:item):[...session.offers,entry];return entry;
 };
 // The companion can only be given access to the stores it lists, so a generic store's page is never queued for it: the owner opens the page and asks for a reading.
 const browserRead=(session:ShopSession,merchant:ShopMerchant,candidate:ShopCandidate)=>{
  if(merchant.id.startsWith('store:')){candidate.note=`${candidate.note} Open it yourself and press "Read this shop page" in the Oron companion.`.trim();return;}
  queue(session,{kind:'read',merchantId:merchant.id,url:candidate.url,candidateId:candidate.id});
 };
 /** Reads one candidate without a browser. A page that hides its price or refuses the read goes to the paired browser. */
 async function readCandidate(owner:string,session:ShopSession,merchant:ShopMerchant,candidate:ShopCandidate,depth=0){
  candidate.attempts+=1;
  let capture:ShopCapture;
  try{capture=await read(candidate.url,merchant,owner);}
  catch{try{capture=await read(candidate.url,merchant,owner);candidate.attempts+=1;}catch{candidate.state='failed';candidate.note='The page could not be reached after two tries.';return;}}
  if(capture.status===404||capture.status===410){candidate.state='failed';candidate.note='Bad link: the store says this page does not exist.';return;}
  if(capture.status&&capture.status>=500){candidate.state='failed';candidate.note=`The store returned an error (${capture.status}).`;return;}
  const reading=interpretCapture(capture,merchant,'direct',clock());
  if(reading.kind==='product'&&reading.offer&&reading.variantUrls.length&&depth<1){
   // The listing prices each option separately and publishes their addresses: read each option as its own offer.
   const options=addCandidates(session,merchant,reading.variantUrls.map(url=>({url,title:reading.offer!.title})),candidate.source);
   if(options.length){candidate.state='read';candidate.note='Read as separate options.';await Promise.all(options.slice(0,READS_PER_MERCHANT).map(option=>readCandidate(owner,session,merchant,option,depth+1)));return;}
  }
  if(reading.kind==='product'&&reading.offer&&(reading.offer.price||reading.offer.priceNote)){upsertOffer(session,candidate,reading.offer);return;}
  if(reading.kind==='product'&&reading.offer){
   // The item exists but its page shows no price to a plain read. Keep it grounded as unpriced and ask for a browser reading.
   upsertOffer(session,candidate,reading.offer);candidate.state='needs_browser';candidate.note='The item page is public but shows no price to a plain read. Open it in your paired browser for a price.';browserRead(session,merchant,candidate);return;
  }
  if(reading.kind==='blocked'){candidate.state='needs_browser';candidate.note=reading.note;browserRead(session,merchant,candidate);return;}
  candidate.state='failed';candidate.note=reading.note||'This page is not a product page.';
 }
 async function discover(owner:string,session:ShopSession,merchant:ShopMerchant){
  const state=session.merchants.find(item=>item.id===merchant.id)!,notes:string[]=[];
  let found:ShopCandidate[]=[];
  if(merchant.searchUrl){
   const url=merchant.searchUrl.replace('{query}',encodeURIComponent(session.request.query));
   try{
    const reading=interpretCapture(await read(url,merchant,owner),merchant,'direct',clock());
    if(reading.kind==='search'){found=addCandidates(session,merchant,reading.results,'merchant_search');notes.push(`Store search returned ${reading.results.length} product link(s).`);}
    else if(reading.kind==='blocked')notes.push(`Store search was not readable directly: ${reading.note}`);
    else notes.push('Store search returned no readable product links.');
   }catch{notes.push('Store search could not be reached.');state.state='error';}
  }else notes.push('No store search address is known for this store.');
  if(!found.length&&deps.publicSearch!==null&&deps.publicSearch){
   try{
    const result=await deps.publicSearch(session.request.query,merchant);
    const urls=result.urls.filter(url=>{try{return new URL(url).host===merchant.host;}catch{return false;}});
    found=addCandidates(session,merchant,urls.map(url=>({url,title:''})),'public_search').filter(candidate=>isProductUrl(merchant,candidate.url));
    session.candidates=session.candidates.filter(candidate=>candidate.source!=='public_search'||candidate.merchantId!==merchant.id||found.includes(candidate));
    notes.push(result.note||`Public web search limited to ${merchant.host} returned ${found.length} item link(s).`);
   }catch{notes.push('Public web search was unavailable.');}
  }else if(!found.length)notes.push('Public web search is not available here.');
  // A store whose search is closed may still publish category pages. Their cards are read in the paired browser, two pages at most.
  const wanted=new Set([...session.request.want.product,...session.request.want.materials.flatMap(name=>tokens(name))]);
  const pages=(merchant.profile?.catalog??[]).filter(page=>page.terms.every(term=>wanted.has(term))).slice(0,2);
  for(const page of pages)queue(session,{kind:'search',merchantId:merchant.id,url:page.url,catalog:true});
  if(pages.length)notes.push(`Queued ${pages.length} public ${merchant.name} catalogue page(s) for your paired browser.`);
  else if(!found.length&&merchant.searchUrl){queue(session,{kind:'search',merchantId:merchant.id,url:merchant.searchUrl.replace('{query}',encodeURIComponent(session.request.query))});notes.push('Queued the store search for your paired browser.');}
  state.discovery=notes.join(' ');
  await Promise.all(found.slice(0,READS_PER_MERCHANT).map(candidate=>readCandidate(owner,session,merchant,candidate)));
 }
 const blank=():Ranking=>({ranked:[],cheapestId:null,cheapestKnownTotalId:null,lowestListingId:null,lowestItemPriceId:null,winner:'none',caveats:[],summary:'',inspected:0,suitable:0});
 async function start(owner:string,input:{message?:unknown;conversationId?:unknown;assume?:unknown}){
  let request=typeof input.message==='string'?parseShoppingRequest(input.message,extra,{assume:input.assume===true}):null,intentNote='';
  if(request?.descriptive&&deps.intent){
   try{const refined=applyIntent(request,await deps.intent(request.raw.slice(0,600)));intentNote=refined.want.intent==='model'?'':'The description could not be read in more detail, so I used its plain words.';request=refined;}
   catch{intentNote='The description could not be read in more detail, so I used its plain words.';}
  }
  if(!request)fail(400,'Say what to buy and which stores to check, for example: find cheap cotton bath towels on Amazon or Temu','not_a_shopping_request');
  const session:ShopSession={id:crypto.randomUUID(),revision:0,conversationId:typeof input.conversationId==='string'?input.conversationId.slice(0,200):'',request:request!,status:'empty',merchants:request!.merchants.map(merchant=>({id:merchant.id,name:merchant.name,host:merchant.host,limitation:merchant.limitation,discovery:'',state:'empty'})),candidates:[],offers:[],tasks:[],ranking:blank(),checkout:null,steps:[],createdAt:clock(),updatedAt:clock()};
  step(session,`Looking for ${request!.query} on ${request!.merchants.map(item=>item.name).join(', ')}`);if(intentNote)step(session,intentNote);
  await Promise.all(request!.merchants.map(merchant=>discover(owner,session,merchant)));
  recompute(session);step(session,session.ranking.summary);
  await save(owner,null,session);return view(session);
 }
 async function addLink(owner:string,input:{id?:unknown;url?:unknown}){
  const {session}=await mutate(owner,String(input.id),async session=>{
   let host='';try{host=new URL(String(input.url)).host;}catch{fail(400,'Send the full product address.','invalid_url');}
   let merchant=session.request.merchants.find(item=>item.host===host)??session.request.merchants.find(item=>sameStoreHost(item.host,host));
   if(!merchant){
    // A product link on another public store joins the comparison as a generic store, read at the address given.
    if(!publicStoreHost(host))fail(400,'That address is not a public store page I can read.','invalid_url');
    if(session.request.merchants.length>=6)fail(400,'This search already has as many stores as I can compare. Start a new search for that link.','too_many_stores');
    merchant=knownMerchantForHost(host)??genericMerchant(host);session.request.merchants=[...session.request.merchants,merchant];
    session.merchants=[...session.merchants,{id:merchant.id,name:merchant.name,host:merchant.host,limitation:merchant.limitation,discovery:'Added from a link you pasted.',state:'empty'}];
   }
   {const parsed=new URL(String(input.url));if(parsed.username||parsed.password||(parsed.origin!==merchant.origin&&(parsed.protocol!=='https:'||parsed.port)))fail(400,'That address is not a public store page I can read.','invalid_url');}
   const [candidate]=addCandidates(session,merchant,[{url:String(input.url),title:''}],'owner_link');
   const target=candidate??session.candidates.find(item=>item.url===canonicalProductUrl(merchant,String(input.url)))!;
   await readCandidate(owner,session,merchant,target);recompute(session);step(session,`Read the link you added on ${merchant.name}`);
  });return view(session);
 }
 // ----- checkout -----
 async function select(owner:string,input:{id?:unknown;revision?:unknown;offerId?:unknown;options?:unknown}){
  const {session}=await mutate(owner,String(input.id),async session=>{
   if(input.revision!==session.revision)fail(409,'That list changed. Check the latest version before choosing.','stale_revision');
   const chosen=session.offers.find(item=>item.id===input.offerId)??fail(404,'That offer is not in this search.');
   const offer=chosen.offer,merchant=merchantOf(session,offer.merchantId);
   if(offer.availability==='out_of_stock')fail(409,'That one is out of stock.','out_of_stock');
   const wanted=Array.isArray(input.options)?(input.options as {name?:unknown;label?:unknown}[]).slice(0,10):[];
   const selects:ShopSelect[]=[];
   for(const pick of wanted){
    const option=offer.options.find(item=>item.name===pick.name)??fail(400,'That option is not on the page I read.','invalid_option');
    const value=option.values.find(item=>item.label===pick.label)??fail(400,'That option is not on the page I read.','invalid_option');
    if(!value.available)fail(409,`${value.label} is not available.`,'out_of_stock');
    if(!value.selected)selects.push({kind:option.kind,control:option.control,value:value.value,url:value.url??'',name:option.name,label:value.label});
   }
   const variant=offer.options.map(option=>{const pick=wanted.find(item=>item.name===option.name);return {name:option.name,value:String(pick?.label??option.values.find(value=>value.selected)?.label??'')};}).filter(item=>item.value);
   if(!selects.length&&!offer.price)fail(409,'There is no confirmed price for that one yet.','no_price');
   session.tasks=session.tasks.map(task=>(task.kind==='recheck'||task.kind==='add_to_cart'||task.kind==='cart')&&task.state!=='done'?{...task,state:'failed',note:'Replaced by a newer choice.'}:task);
   session.checkout={state:'rechecking',offerId:chosen.id,expected:{title:offer.title,itemId:selects.some(item=>item.kind==='link')?'':offer.itemId,price:selects.length?null:offer.price,variant},review:null,changes:[],unknowns:[],approval:null,cart:null,handoffUrl:'',note:'',order:null};
   const link=selects.find(item=>item.kind==='link'&&item.url);
   const url=link?.url||offer.url;
   step(session,`You chose ${offer.title} on ${merchant.name}. Rechecking the price${variant.length?` for ${variantText(variant)}`:''}`);
   if(!merchant.canAddToCart&&offer.via==='direct'&&!selects.some(item=>item.kind!=='link')){
    try{applyRecheck(session,merchant,interpretCapture(await read(url,merchant,owner),merchant,'direct',clock()));}catch{queue(session,{kind:'recheck',merchantId:merchant.id,url,select:selects});}
   }else queue(session,{kind:'recheck',merchantId:merchant.id,url,select:selects.filter(item=>item.kind!=='link')});
   recompute(session);
  });return view(session);
 }
 function applyRecheck(session:ShopSession,merchant:ShopMerchant,reading:ReturnType<typeof interpretCapture>){
  const checkout=session.checkout!,chosen=session.offers.find(item=>item.id===checkout.offerId)!;
  if(reading.kind==='blocked'){checkout.state='blocked';checkout.note=`${reading.note} Open the page yourself, then ask me to recheck.`;step(session,checkout.note);return;}
  const offer=reading.offer;
  if(reading.kind!=='product'||!offer){checkout.state='failed';checkout.note='The product page is no longer readable, so nothing was added. It may have been removed.';step(session,checkout.note);return;}
  const changes:string[]=[];
  if(!titleMatches(checkout.expected.title,offer.title))changes.push(`the page now shows a different item: ${offer.title}`);
  for(const want of checkout.expected.variant){const now=offer.selected.find(item=>item.name===want.name);if(now&&now.value!==want.value)changes.push(`${want.name} is ${now.value}, not ${want.value}`);else if(!now&&offer.options.some(option=>option.name===want.name))changes.push(`${want.name} is not selected on the page`);}
  if(offer.availability==='out_of_stock')changes.push('it is now out of stock');
  if(!offer.price)changes.push('the page no longer shows a payable price');
  else if(checkout.expected.price&&!sameMoney(checkout.expected.price,offer.price))changes.push(`the price changed from ${formatMoney(checkout.expected.price)} to ${formatMoney(offer.price)}`);
  // The reread is now the freshest evidence for this listing.
  session.offers=session.offers.map(item=>item===chosen?{...item,offer:{...offer,via:offer.via},verdict:assessOffer(offer,session.request)}:item);
  if(!offer.price||offer.availability==='out_of_stock'||changes.some(change=>/different item|not selected|, not /.test(change))){checkout.state='failed';checkout.changes=changes;checkout.review=null;checkout.note=`I stopped: ${changes.join('; ')}. Nothing was added.`;step(session,checkout.note);return;}
  checkout.review={url:offer.url,itemId:offer.itemId,title:offer.title,price:offer.price,variant:offer.selected,delivery:offer.delivery,availability:offer.availability,checkedAt:offer.checkedAt};
  checkout.changes=changes;checkout.state=changes.length?'changed':'awaiting_approval';
  checkout.note=changes.length?`Heads up, ${changes.join('; ')}. Approve the new price if you still want it.`:'';
  if(!merchant.canAddToCart){checkout.state=changes.length?'changed':'manual_cart';checkout.handoffUrl=offer.url;if(!changes.length)checkout.note=`Price rechecked at ${formatMoney(offer.price)}. ${merchant.name} is a read-only store for Oron: add it to the basket and pay there yourself.`;}
  step(session,changes.length?checkout.note:`Rechecked: ${formatMoney(offer.price)}, ${offer.availability==='in_stock'?'in stock':'stock not stated'}`);
 }
 async function approve(owner:string,input:{id?:unknown;revision?:unknown;price?:unknown}){
  const {session}=await mutate(owner,String(input.id),session=>{
   const checkout=session.checkout??fail(409,'Choose an offer first.');
   if(input.revision!==session.revision)fail(409,'That review changed. Check the latest version before approving.','stale_revision');
   if(checkout.state!=='awaiting_approval'&&checkout.state!=='changed'||!checkout.review)fail(409,'There is nothing waiting for your approval.','not_awaiting');
   const review=checkout.review!,merchant=merchantOf(session,session.offers.find(item=>item.id===checkout.offerId)!.offer.merchantId);
   if(typeof input.price!=='number'||Math.abs(input.price-review.price.amount)>=0.005)fail(409,`The price to approve is ${formatMoney(review.price)}.`,'price_mismatch');
   if(review.checkedAt+APPROVAL_MS<clock())fail(409,'That price check is too old. Choose the offer again to recheck it.','stale_review');
   checkout.expected={title:review.title,itemId:review.itemId,price:review.price,variant:review.variant};checkout.changes=[];
   if(!merchant.canAddToCart){checkout.state='manual_cart';checkout.handoffUrl=review.url;checkout.note=`Approved at ${formatMoney(review.price)}. Add it to the basket and pay on ${merchant.name} yourself.`;step(session,checkout.note);return;}
   checkout.state='approved';checkout.approval={price:review.price,expiresAt:clock()+APPROVAL_MS};checkout.note='';
   queue(session,{kind:'add_to_cart',merchantId:merchant.id,url:review.url,select:[]});
   step(session,`You approved adding it to the ${merchant.name} basket at ${formatMoney(review.price)}`);recompute(session);
  });return view(session);
 }
 /**
  * The owner accepts the price the basket itself showed, after a price-only difference. Nothing is added:
  * the existing basket is read once more and is verified only if item, option, quantity, currency and this price all match.
  */
 async function approveBasketPrice(owner:string,input:{id?:unknown;revision?:unknown;price?:unknown}){
  const {session}=await mutate(owner,String(input.id),session=>{
   const checkout=session.checkout??fail(409,'Choose an offer first.');
   if(input.revision!==session.revision)fail(409,'That review changed. Check the latest version before approving.','stale_revision');
   const review=checkout.priceReview;
   if(checkout.state!=='cart_mismatch'||!review)fail(409,'There is no basket price waiting for your approval.','not_awaiting');
   if(typeof input.price!=='number'||Math.abs(input.price-review!.basket.amount)>=0.005)fail(409,`The basket price to approve is ${formatMoney(review!.basket)}.`,'price_mismatch');
   if(review!.observedAt+APPROVAL_MS<clock()){checkout.priceReview=null;checkout.note='That basket reading is too old to approve. Check the basket yourself before paying.';fail(409,checkout.note,'stale_review');}
   const merchant=merchantOf(session,session.offers.find(item=>item.id===checkout.offerId)!.offer.merchantId);
   checkout.priceReview=null;checkout.basketApproval={price:review!.basket,expiresAt:clock()+APPROVAL_MS};checkout.state='cart_rechecking';checkout.changes=[];checkout.note='';
   queue(session,{kind:'cart',merchantId:merchant.id,url:merchant.cartUrl});
   step(session,`You approved the ${merchant.name} basket price of ${formatMoney(review!.basket)}. Reading the basket again; nothing is being added`);recompute(session);
  });return view(session);
 }
 async function cancel(owner:string,input:{id?:unknown}){
  const {session}=await mutate(owner,String(input.id),session=>{session.tasks=session.tasks.map(task=>task.state==='queued'||task.state==='claimed'?{...task,state:'failed',note:'Cancelled.'}:task);if(session.checkout&&!['in_cart','ordered_test'].includes(session.checkout.state))session.checkout=null;step(session,'Cancelled the pending steps');recompute(session);});
  return view(session);
 }
 // ----- paired browser: one observation in, at most one action out -----
 const openSessions=async(owner:string)=>((await database.prepare(`SELECT data FROM records WHERE owner=? AND kind='${KIND}' ORDER BY updated_at DESC LIMIT 12`).bind(owner).all<{data:string}>()).results??[]).map(item=>JSON.parse(item.data) as ShopSession).filter(session=>session.status!=='closed'&&session.updatedAt+24*3600_000>clock());
 async function deviceNext(owner:string,deviceId:string,input:{sessionId?:unknown}){
  for(const candidate of await openSessions(owner)){
   if(typeof input.sessionId==='string'&&input.sessionId!==candidate.id)continue;
   let claimed:ShopTask|null=null;
   try{
    const {session}=await mutate(owner,candidate.id,session=>{
     claimed=null;
     for(const task of session.tasks){
      if(task.state==='acting'&&task.leaseUntil<clock()){
       // The click may or may not have landed. Never click again: read the basket instead.
       task.state='failed';task.note='The add-to-basket step did not report back, so it was not repeated.';const merchant=merchantOf(session,task.merchantId);
       if(session.checkout){session.checkout.state='adding';session.checkout.approval=null;}queue(session,{kind:'cart',merchantId:merchant.id,url:merchant.cartUrl});step(session,task.note+' Reading the basket to see what is there.');
      }
      if(task.state==='claimed'&&task.leaseUntil<clock())task.state=task.attempts>=MAX_ATTEMPTS?'failed':'queued';
      if(task.state==='failed'&&task.attempts>=MAX_ATTEMPTS&&!task.note){task.note='The paired browser did not finish this step after three tries.';if(task.candidateId){const item=session.candidates.find(entry=>entry.id===task.candidateId);if(item&&item.state!=='read'){item.state='failed';item.note=task.note;}}}
     }
     const next=session.tasks.find(task=>task.state==='queued');
     if(next){
      if(next.kind==='add_to_cart'&&(session.checkout?.state!=='approved'||!session.checkout.approval||session.checkout.approval.expiresAt<clock())){next.state='failed';next.note='The approval expired before the basket step ran.';if(session.checkout){session.checkout.state='failed';session.checkout.note='Your approval expired before I could add it. Choose the offer again.';}}
      else{next.state='claimed';next.attempts+=1;next.leaseUntil=clock()+LEASE_MS;next.deviceId=deviceId;claimed={...next};}
     }
     recompute(session);
    });
    if(claimed){const task=claimed as ShopTask,merchant=merchantOf(session,task.merchantId);return {task:{id:task.id,sessionId:session.id,kind:task.kind,url:task.url,origin:merchant.origin,merchant:merchant.name,profile:merchant.profile,limits:SHOP_LIMITS,select:task.select??[]}};}
   }catch(error){if(!(error instanceof ShoppingError)||error.code!=='conflict')throw error;}
  }
  return {task:null};
 }
 async function deviceReport(owner:string,deviceId:string,input:{sessionId?:unknown;taskId?:unknown;capture?:unknown;phase?:unknown;error?:unknown}){
  const capture=input.error?null:normalizeCapture(input.capture);
  let act:{type:'add_to_cart';selectors:string[];cartUrl:string}|null=null,summary='';
  const {session}=await mutate(owner,String(input.sessionId),session=>{
   act=null;
   const task=session.tasks.find(item=>item.id===input.taskId)??fail(404,'That step is not part of this search.');
   if(task.deviceId!==deviceId)fail(403,'That step belongs to another browser.');
   // A repeated report for a finished step changes nothing.
   if(task.state==='done'||task.state==='failed'||task.state==='blocked'){summary=task.note||'Already recorded.';return;}
   const merchant=merchantOf(session,task.merchantId);
   if(!capture&&task.kind==='add_to_cart'&&task.state==='acting'&&input.phase!=='post'){
    // The click was allowed and nothing was reported after it, so it may have landed. Never click again: read the basket instead.
    task.state='failed';task.note='The add-to-basket step did not report back, so it was not repeated.';
    if(session.checkout){session.checkout.state='adding';session.checkout.approval=null;}
    queue(session,{kind:'cart',merchantId:merchant.id,url:merchant.cartUrl});step(session,task.note+' Reading the basket to see what is there.');summary=task.note;recompute(session);return;
   }
   if(!capture){task.state=task.attempts>=MAX_ATTEMPTS||task.kind==='add_to_cart'?'failed':'queued';task.note=text(input.error,200)||'The page could not be read.';if(task.state==='failed'&&session.checkout&&task.kind!=='search'&&task.kind!=='read'){session.checkout.state='failed';session.checkout.note=`${task.note} Nothing was confirmed in the basket.`;}summary=task.note;recompute(session);return;}
   const reading=interpretCapture(capture,merchant,'companion',clock());
   const blocked=()=>{task.state='blocked';task.note=reading.note;summary=reading.note;};
   if(task.kind==='search'){
    const state=session.merchants.find(item=>item.id===merchant.id)!;
    // A first signed-out visit to a public catalogue page can land on the sign-in page. It is opened once more, as a shopper would, and never a third time.
    if(reading.kind==='blocked'&&task.catalog&&reading.blocker==='login'&&task.attempts<2){task.state='queued';task.note='The catalogue page went to a sign-in on the first visit, so it is opened once more.';summary=task.note;}
    else if(reading.kind==='blocked'){blocked();state.discovery+=` In your browser: ${reading.note}`;}
    else if(task.catalog){
     const added=addCandidates(session,merchant,reading.results,'catalog');let priced=0;
     // A listing seen earlier without a price (another catalogue page, or a public-search lead) takes the price of its own card here.
     const unpriced=session.candidates.filter(candidate=>candidate.merchantId===merchant.id&&!added.includes(candidate)&&!session.offers.some(item=>item.candidateId===candidate.id&&item.offer.price)&&reading.results.some(item=>item.card&&item.url===candidate.url&&item.priceText));
     for(const candidate of [...added,...unpriced]){
      // Only the store's own result card counts: a price found near a loose link may belong to another item.
      const card=reading.results.find(item=>item.card&&item.url===candidate.url),offer=card?catalogOffer(merchant,card,clock()):null;
      if(offer){upsertOffer(session,candidate,offer);candidate.note=CATALOG_PRICE_NOTE;priced+=1;}
      else if(added.includes(candidate)){candidate.state='needs_browser';candidate.note='Listed on the catalogue page with no readable price. Open it yourself and press "Read this shop page" in the Oron companion.';}
     }
     task.state='done';summary=`Read ${priced} priced listing(s) from a public ${merchant.name} catalogue page. They are leads, not confirmed matches: the item pages were not read.`;task.note=summary;state.discovery+=` In your browser: ${summary}`;
    }
    else{const added=addCandidates(session,merchant,reading.results,'merchant_search');task.state='done';summary=`Found ${added.length} product link(s) on ${merchant.name}.`;task.note=summary;for(const candidate of added.slice(0,READS_PER_MERCHANT)){candidate.state='needs_browser';queue(session,{kind:'read',merchantId:merchant.id,url:candidate.url,candidateId:candidate.id});}session.merchants.find(item=>item.id===merchant.id)!.discovery+=` In your browser: store search returned ${reading.results.length} product link(s).`;}
   }else if(task.kind==='read'){
    const candidate=session.candidates.find(item=>item.id===task.candidateId);
    if(reading.kind==='blocked'){blocked();if(candidate){candidate.state='blocked';candidate.note=reading.note;}}
    else if(reading.kind==='product'&&reading.offer&&candidate){upsertOffer(session,candidate,reading.offer);task.state='done';summary=`Read ${reading.offer.title}: ${formatMoney(reading.offer.price)}.`;task.note=summary;}
    else{task.state='done';task.note='That page is not a readable product page.';summary=task.note;if(candidate){candidate.state='failed';candidate.note=task.note;}}
   }else if(task.kind==='recheck'){
    if(!session.checkout){task.state='failed';return;}
    applyRecheck(session,merchant,reading);task.state=reading.kind==='blocked'?'blocked':'done';task.note=session.checkout.note;summary=session.checkout.note||'Price rechecked.';
   }else if(task.kind==='add_to_cart'&&input.phase!=='post'){
    const checkout=session.checkout,approval=checkout?.approval;
    if(!checkout||checkout.state!=='approved'||!approval||approval.expiresAt<clock()){task.state='failed';task.note='The approval is no longer valid. Nothing was added.';summary=task.note;if(checkout){checkout.state='failed';checkout.note=task.note;}}
    else if(reading.kind==='blocked'){blocked();checkout.state='blocked';checkout.note=`${reading.note} Nothing was added.`;}
    else{
     const offer=reading.offer,problems:string[]=[];
     if(reading.kind!=='product'||!offer)problems.push('the product page is not readable');
     else{
      if(!titleMatches(checkout.expected.title,offer.title))problems.push('the page shows a different item');
      if(!sameMoney(approval.price,offer.price))problems.push(`the price is now ${formatMoney(offer.price)}, not the ${formatMoney(approval.price)} you approved`);
      if(offer.availability==='out_of_stock')problems.push('it is out of stock');
      for(const want of checkout.expected.variant){const now=offer.selected.find(item=>item.name===want.name);if(!now||now.value!==want.value)problems.push(`${want.name} is not ${want.value}`);}
      if(!offer.hasAddToCart)problems.push('the page has no add-to-basket button I can use');
     }
     if(problems.length){task.state='failed';task.note=`Stopped before adding: ${problems.join('; ')}.`;summary=task.note;checkout.state='failed';checkout.approval=null;checkout.note=`${task.note} Nothing was added. Choose the offer again to recheck.`;step(session,checkout.note);}
     else{task.state='acting';task.leaseUntil=clock()+LEASE_MS;checkout.state='adding';checkout.approval=null;act={type:'add_to_cart',selectors:merchant.profile?.slots.addToCart??[],cartUrl:merchant.cartUrl};summary='Adding to basket.';step(session,'The page still matches what you approved. Adding one to the basket');}
    }
   }else{
    // Basket readback, after the click or on its own.
    const checkout=session.checkout;task.state='done';
    if(!checkout){summary='No choice is waiting on this basket.';}
    else if(reading.kind==='blocked'){task.state='blocked';task.note=reading.note;summary=reading.note;checkout.state='blocked';checkout.basketApproval=null;checkout.priceReview=null;checkout.note=`${reading.note} I could not read the basket, so I cannot confirm what is in it.`;}
    else verifyCart(session,merchant,reading);
    summary=summary||checkout?.note||'';task.note=summary;
   }
   recompute(session);
  });
  return {ok:true,summary,act,session:{id:session.id,status:session.status,checkout:session.checkout?.state??null}};
 }
 /**
  * Confirms the basket against what was approved. Fails closed: the line must be identified without ambiguity, and
  * its price, quantity and every chosen option must be shown and equal. Anything the basket does not show is unknown.
  */
 function verifyCart(session:ShopSession,merchant:ShopMerchant,reading:ReturnType<typeof interpretCapture>){
  const checkout=session.checkout!,expected=checkout.expected,lines=reading.cart;
  const basketApproval=checkout.basketApproval??null;checkout.basketApproval=null;checkout.priceReview=null;
  checkout.cart=lines.map(line=>({title:line.title,price:line.price,quantity:line.quantity,variant:line.variant}));checkout.handoffUrl=merchant.cartUrl;checkout.changes=[];checkout.unknowns=[];
  if(reading.kind!=='cart'&&!lines.length){checkout.state='cart_unverified';checkout.unknowns=['the basket page was not readable'];checkout.note='I could not read the basket, so I cannot confirm what is in it. Check it yourself before paying.';step(session,checkout.note);return;}
  const problems:string[]=[],unknowns:string[]=[],has=(line:typeof lines[number],value:string)=>line.variant.toLowerCase().includes(value.toLowerCase());
  // Identify the line by the store's own item id when both sides have one, otherwise by title.
  const byId=expected.itemId?lines.filter(line=>line.ref&&line.ref===expected.itemId):[];
  let matches=byId.length?byId:lines.filter(line=>(!expected.itemId||!line.ref)&&titleMatches(expected.title,line.title));
  // Same listing in several options: only the chosen option counts.
  if(matches.length>1&&expected.variant.length){const exact=matches.filter(line=>expected.variant.every(want=>has(line,want.value)));if(exact.length)matches=exact;}
  const line=matches.length===1?matches[0]:null;
  if(!matches.length)problems.push('the item is not in the basket');
  else if(!line)unknowns.push(`the basket has ${matches.length} lines that could be this item and I cannot tell them apart`);
  else{
   if(!byId.length&&expected.itemId&&line.ref&&line.ref!==expected.itemId)problems.push('the basket line is a different listing');
   if(!line.price)unknowns.push('the basket does not show a price for it');
   else if(!expected.price)unknowns.push('there is no approved price to compare with');
   else if(basketApproval&&basketApproval.expiresAt>=clock()&&sameMoney(basketApproval.price,line.price)){/* The owner approved exactly this basket price. */}
   else if(basketApproval&&sameMoney(basketApproval.price,line.price))problems.push('your approval of the basket price expired before the basket was read again');
   else if(basketApproval)problems.push(`the basket price is now ${formatMoney(line.price)}, not the ${formatMoney(basketApproval.price)} you approved`);
   else if(!sameMoney(expected.price,line.price))problems.push(`the basket price is ${formatMoney(line.price)}, not ${formatMoney(expected.price)}`);
   if(line.quantity===null)unknowns.push('the basket does not show the quantity');
   else if(line.quantity!==1)problems.push(`the basket has ${line.quantity} of them, not 1`);
   for(const want of expected.variant){
    if(!line.variant)unknowns.push(`the basket does not show the ${want.name.toLowerCase()} (${want.value} was chosen)`);
    else if(!has(line,want.value))problems.push(`the basket shows ${line.variant}, not ${want.value}`);
   }
  }
  const others=line?lines.length-1:0,extra=others?` The basket also holds ${others} other item(s).`:'';
  // Price alone differs, on exactly the approved item, option and quantity, in the same currency: the owner may approve the price the basket shows. Offered once.
  const priceOnly=!basketApproval&&!!line&&!!line.price&&!!expected.price&&problems.length===1&&!unknowns.length&&line.price.currency===expected.price.currency&&!sameMoney(expected.price,line.price);
  if(priceOnly){
   const price=line!.price!,limit=session.request.want.maxPrice,delivery=checkout.review?.delivery,extraCost=delivery&&(delivery.state==='known'||delivery.state==='from')&&delivery.amount?delivery.amount:0;
   const over=!!limit&&(limit.currency!==price.currency||price.amount+extraCost>limit.amount+0.004);
   checkout.state='cart_mismatch';checkout.changes=problems;
   if(over)checkout.note=`The ${merchant.name} basket shows ${line!.title} at ${formatMoney(price)}, not the ${formatMoney(expected.price!)} you approved, and that is over your ${formatMoney(limit!)} limit. Remove it on ${merchant.name} or choose another offer.`;
   else{checkout.priceReview={title:line!.title,variant:line!.variant,approved:expected.price!,basket:price,observedAt:clock()};checkout.note=`The ${merchant.name} basket holds one ${line!.title}${line!.variant?` (${line!.variant})`:''}, but at ${formatMoney(price)}, not the ${formatMoney(expected.price!)} you approved. Some stores add tax or other charges only in the basket; the page does not say why. You can approve ${formatMoney(price)} and I will read the basket again without adding anything.${extra}`;}
  }
  else if(problems.length){checkout.state='cart_mismatch';checkout.changes=problems;checkout.unknowns=unknowns;checkout.note=`The basket does not match what you approved: ${problems.join('; ')}. Fix or empty it on ${merchant.name} before paying.`;}
  else if(unknowns.length){checkout.state='cart_unverified';checkout.unknowns=unknowns;checkout.note=`I could not confirm the basket: ${unknowns.join('; ')}. Check it on ${merchant.name} yourself before paying.`;}
  else{checkout.state='in_cart';if(basketApproval)checkout.expected={...expected,price:line!.price};checkout.note=`In your ${merchant.name} basket at ${formatMoney(line!.price)}${line!.variant?` (${line!.variant})`:''}, quantity 1.${extra} Open the basket and pay there yourself.`;}
  step(session,checkout.note);
 }
 /** A page the owner opened themselves in the paired browser and asked Oron to read. */
 async function deviceRead(owner:string,_deviceId:string,input:{capture?:unknown;sessionId?:unknown}){
  const capture=normalizeCapture(input.capture);const host=new URL(capture.url).host;
  const target=(await openSessions(owner)).find(session=>(typeof input.sessionId!=='string'||session.id===input.sessionId)&&session.request.merchants.some(merchant=>merchant.host===host));
  if(!target)return {ok:false,summary:'This page is not on a store in any of your open shopping searches. Start a search in Oron first.'};
  let summary='';
  const {session}=await mutate(owner,target.id,async session=>{
   const merchant=session.request.merchants.find(item=>item.host===host)!,reading=interpretCapture(capture,merchant,'owner_opened',clock());
   if(reading.kind==='blocked'){summary=`${reading.note} Nothing was read.`;return;}
   if(reading.kind==='order'&&reading.order){
    const checkout=session.checkout,orders=deps.fixtureOrders?await deps.fixtureOrders(owner,merchant).catch(()=>[]):[];
    const order=orders.find(item=>item.id===reading.order!.id);
    if(!checkout||!['in_cart','cart_mismatch','cart_unverified','manual_cart'].includes(checkout.state)){summary='There is no basket step waiting for a receipt.';return;}
    if(checkout.state!=='in_cart'&&merchantOf(session,merchant.id).canAddToCart&&checkout.state!=='manual_cart'){summary='The basket was never confirmed to match what you approved, so I am not recording this receipt.';return;}
   if(!order){summary='I only record receipts from Oron’s simulated shop, where I can check the order record. For real stores, your order confirmation stays with the store.';return;}
    checkout.state='ordered_test';checkout.order={id:order.id,total:formatMoney({amount:order.total,currency:'GBP'}),status:order.status};checkout.note=`Test order ${order.id} is confirmed in the simulated shop for ${checkout.order.total}. No payment was taken.`;summary=checkout.note;step(session,checkout.note);return;
   }
   if(reading.kind==='cart'){if(session.checkout&&['adding','manual_cart','cart_mismatch','cart_rechecking','cart_unverified','in_cart','failed'].includes(session.checkout.state)){verifyCart(session,merchant,reading);summary=session.checkout.note;}else summary='Read the basket, but no choice is waiting on it.';return;}
   if(reading.kind==='search'){const added=addCandidates(session,merchant,reading.results,'merchant_search');for(const candidate of added.slice(0,READS_PER_MERCHANT)){candidate.state='needs_browser';queue(session,{kind:'read',merchantId:merchant.id,url:candidate.url,candidateId:candidate.id});}summary=`Found ${added.length} new product link(s) on this page.`;step(session,`${summary} (${merchant.name}, opened by you)`);recompute(session);return;}
   if(reading.kind!=='product'||!reading.offer){summary='This does not look like a product page.';return;}
   const url=reading.offer.url;
   const candidate=session.candidates.find(item=>item.url===url)??(()=>{const created:ShopCandidate={id:crypto.randomUUID(),merchantId:merchant.id,url,title:reading.offer!.title,source:'owner_opened',state:'pending',note:'',attempts:0};session.candidates.push(created);return created;})();
   const entry=upsertOffer(session,candidate,reading.offer);
   session.tasks=session.tasks.map(task=>task.kind==='read'&&task.url===url&&(task.state==='queued'||task.state==='claimed')?{...task,state:'done',note:'Read from the page you opened.'}:task);
   recompute(session);summary=`Read ${reading.offer.title}: ${formatMoney(reading.offer.price)}${entry.verdict.status==='suitable'?'':`, ${entry.verdict.status} (${entry.verdict.reasons.join('; ')})`}.`;step(session,`${summary} (${merchant.name}, opened by you)`);
  });
  return {ok:true,summary,session:{id:session.id,status:session.status}};
 }
 function view(session:ShopSession){
  const now=clock();
  return {id:session.id,revision:session.revision,status:session.status,query:session.request.query,want:session.request.want,currency:session.request.currency,currencySource:session.request.currencySource,storesDefaulted:session.request.storesDefaulted,merchants:session.merchants,
   offers:session.offers.map(item=>({id:item.id,...item.offer,/** Whether Oron can add this to the store's basket after approval. False means the owner adds it. */addsToBasket:merchantOf(session,item.offer.merchantId).canAddToCart,verdict:item.verdict,stale:item.offer.checkedAt+STALE_MS<now,rank:session.ranking.ranked.find(row=>row.offerId===item.id)??null,source:session.candidates.find(candidate=>candidate.id===item.candidateId)?.source??'merchant_search'})),
   unread:session.candidates.filter(candidate=>candidate.state!=='read'&&candidate.state!=='pending'&&!session.offers.some(item=>item.candidateId===candidate.id)).map(candidate=>({id:candidate.id,merchantId:candidate.merchantId,url:candidate.url,title:candidate.title,state:candidate.state,note:candidate.note,source:candidate.source})),
   notInspected:session.candidates.filter(candidate=>candidate.state==='pending').length,ranking:session.ranking,checkout:session.checkout,pendingBrowser:session.tasks.filter(task=>task.state==='queued'||task.state==='claimed'||task.state==='acting').map(task=>({id:task.id,kind:task.kind,merchantId:task.merchantId,url:task.url,origin:merchantOf(session,task.merchantId).origin})),
   blockedBrowser:session.tasks.filter(task=>task.state==='blocked').map(task=>({kind:task.kind,merchantId:task.merchantId,url:task.url,note:task.note})),steps:session.steps,createdAt:session.createdAt,updatedAt:session.updatedAt};
 }
 const get=async(owner:string,id:string)=>view((await row(owner,id)).session);
 const list=async(owner:string)=>({sessions:(await openSessions(owner)).map(session=>({id:session.id,query:session.request.query,status:session.status,merchants:session.merchants.map(item=>item.name),summary:session.ranking.summary,checkout:session.checkout?.state??null,updatedAt:session.updatedAt}))});
 const latestFor=async(owner:string,conversationId:string)=>{const session=(await openSessions(owner)).find(item=>item.conversationId===conversationId);return session?view(session):null;};
 return {start,get,list,addLink,select,approve,approveBasketPrice,cancel,deviceNext,deviceReport,deviceRead,latestFor};
}
export type ShopSessionView=ReturnType<ReturnType<typeof shoppingStore>['get']> extends Promise<infer T>?T:never;
