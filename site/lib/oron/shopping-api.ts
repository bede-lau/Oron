// HTTP surface for shopping: owner routes (/api/shopping/*), paired-browser actions, and Oron's own test shop.
import {fixtureMerchant,shopFixture} from './shop-fixture';
import {normalizeAssistantReply,type AssistantReply} from './format';
import {INTENT_INSTRUCTIONS,INTENT_SCHEMA,captureFromHtml,formatMoney,interpretCapture,isProductUrl,knownMerchantForHost,sameStoreHost,type ShopMerchant} from './shopping';
import {shoppingStore,ShoppingError,type ShoppingDeps,type ShopSessionView} from './shopping-store';

export const SHOP_FIXTURE_BASE='/shop-fixture';
export const SHOP_FIXTURE_NAME='Oron test shop';
/** Existing public web search, limited to one merchant's domain. It only proposes addresses; every one is then read. */
async function domainScopedSearch(query:string,merchant:ShopMerchant){
 const {runtime}=await import('./store');
 if(!runtime().OPENAI_API_KEY)return {urls:[],note:'Public web search is not configured, so no items could be found that way.'};
 const {researchWeb}=await import('./web-research');
 const host=merchant.host.replace(/^www\./,'');
 const found=await researchWeb(`Search site:${host} for individual product pages selling: ${query}. List up to 8 exact product page addresses on ${host}, one per line. Only item pages, no category, search or help pages.`,undefined,undefined,{maxTotalToolCalls:2,timeoutMs:45_000});
 const urls=[...(found.searchSourceUrls??[]),...found.urls,...(found.content.match(/https?:\/\/[^\s)\]>"']+/g)??[])].map(url=>url.replace(/[.,;]+$/,'').replace(/[?&]utm_source=[^&]+/,''));
 return {urls:[...new Set(urls)].filter(url=>{try{return new URL(url).host.replace(/^www\./,'')===host;}catch{return false;}}).slice(0,20)};
}
/** One short call to the interpretation model (role `shopping_intent`). Skipped without a key; errors fall back offline. */
async function describedIntent(description:string):Promise<unknown>{
 const {runtime}=await import('./store');
 if(!runtime().OPENAI_API_KEY)return null;
 const {callInterpretation}=await import('./interpretation-model');
 const {data}=await callInterpretation({role:'shopping_intent',timeoutMs:12_000,body:{max_output_tokens:500,reasoning:{effort:'low'},instructions:INTENT_INSTRUCTIONS,input:JSON.stringify({description}),text:{format:{type:'json_schema',name:'shopping_intent',strict:true,schema:INTENT_SCHEMA}}}});
 const output=Array.isArray((data as {output?:unknown}).output)?(data as {output:{content?:{text?:string}[]}[]}).output:[];
 const text=typeof (data as {output_text?:unknown}).output_text==='string'?(data as {output_text:string}).output_text:output.flatMap(item=>item.content??[]).map(part=>part.text??'').join('');
 return JSON.parse(text);
}
export function shoppingApi(database:D1Database,siteOrigin:string,overrides:ShoppingDeps={}){
 const fixture=shopFixture(database,{origin:siteOrigin,base:SHOP_FIXTURE_BASE,skin:'standard',name:SHOP_FIXTURE_NAME});
 const testShop=fixtureMerchant(siteOrigin,SHOP_FIXTURE_BASE,'standard',SHOP_FIXTURE_NAME,'oron-test-shop');
 const inProcess=async(url:string,owner:string)=>{
  let current=url,response=await fixture.handle(owner,new Request(current));
  for(let hop=0;hop<3&&response.status>=300&&response.status<400;hop++){current=new URL(response.headers.get('location')??'/',current).href;response=await fixture.handle(owner,new Request(current));}
  return captureFromHtml(current,await response.text(),response.status);
 };
 const storeWithFixture=shoppingStore(database,{
  publicSearch:domainScopedSearch,intent:describedIntent,...overrides,merchants:[testShop,...(overrides.merchants??[])],
  read:async(url,merchant,owner)=>{if(merchant.id===testShop.id)return inProcess(url,owner);if(overrides.read)return overrides.read(url,merchant,owner);return defaultRead(url,merchant,owner);},
  fixtureOrders:async(owner,merchant)=>merchant.id===testShop.id?fixture.orders(owner):overrides.fixtureOrders?overrides.fixtureOrders(owner,merchant):[],
 });
 async function defaultRead(url:string,merchant:ShopMerchant,owner:string){void owner;return (await import('./shopping-store')).networkRead(url,merchant);}

 /** Independently read a single registered product without starting a comparison or using the model. */
 async function readComputerProduct(owner:string,site:string,href:string,signal:AbortSignal){
  const address=new URL(href);
  const fixturePage=address.origin===testShop.origin&&address.pathname.startsWith(SHOP_FIXTURE_BASE+'/');
  const merchant=fixturePage?testShop:knownMerchantForHost(address.host);
  if(!merchant||!sameStoreHost(address.hostname,site)||!isProductUrl(merchant,href))return null;
  signal.throwIfAborted();
  const capture=fixturePage?await inProcess(href,owner):await (overrides.read?.(href,merchant,owner)??(await import('./shopping-store')).networkRead(href,merchant,signal));
  signal.throwIfAborted();
  const reading=interpretCapture(capture,merchant);
  return reading.kind==='product'&&reading.offer?{observedUrl:capture.url,offer:reading.offer}:null;
 }
 const shop=storeWithFixture;
 const body=async(request:Request)=>{const raw=await request.text();if(raw.length>400_000)throw new ShoppingError(413,'That request is too large.');try{return JSON.parse(raw||'{}');}catch{throw new ShoppingError(400,'Use a JSON request.');}};
 async function ownerRequest(owner:string,request:Request,action:string){
  const url=new URL(request.url);
  if(request.method==='GET'&&action==='sessions')return shop.list(owner);
  if(request.method==='GET'&&action==='session')return shop.get(owner,url.searchParams.get('id')??'');
  if(request.method!=='POST')throw new ShoppingError(405,'Use a supported shopping operation.');
  const input=await body(request);
  if(action==='start')return shop.start(owner,input);
  if(action==='link')return shop.addLink(owner,input);
  if(action==='select')return shop.select(owner,input);
  if(action==='approve')return shop.approve(owner,input);
  if(action==='approve-basket-price')return shop.approveBasketPrice(owner,input);
  if(action==='cancel')return shop.cancel(owner,input);
  throw new ShoppingError(404,'Shopping operation not found.');
 }
 /** Called by browserApi after it has authenticated the paired device. */
 async function deviceRequest(owner:string,deviceId:string,action:string,input:Record<string,unknown>){
  if(action==='shop-next')return shop.deviceNext(owner,deviceId,input);
  if(action==='shop-report')return shop.deviceReport(owner,deviceId,input);
  if(action==='shop-read')return shop.deviceRead(owner,deviceId,input);
  throw new ShoppingError(404,'Shopping operation not found.');
 }
 return {ownerRequest,deviceRequest,store:shop,fixture,testShop,readComputerProduct};
}
/** The chat reply for a shopping search: short, grounded, with the real link. Exact evidence stays in the Shopping page. */
export function shoppingReply(view:ShopSessionView):AssistantReply{
 const offers=view.offers,ranking=view.ranking,best=offers.find(item=>item.id===(ranking.cheapestKnownTotalId??ranking.lowestItemPriceId));
 const label=(offer:typeof offers[number])=>`${offer.title}${offer.selected.length?` (${offer.selected.map(item=>item.value).join(', ')})`:''} on ${offer.merchantName}: ${offer.rank?.note??formatMoney(offer.price)}`;
 const sections:AssistantReply['sections']=[],sources:AssistantReply['sources']=[];
 let summary:string;
 if(best){
  summary=`${ranking.winner==='verified'?`Cheapest verified match of the ${ranking.inspected} I read`:ranking.winner==='provisional'?'Cheapest with a known delivered total so far':'No match has a fully known delivered total. Lowest item price'}: ${label(best)}`;sources.push({title:best.title,url:best.url});
  if(ranking.winner==='provisional')sections.push({title:'Not confirmed as the cheapest',items:ranking.caveats});
  const others=ranking.ranked.filter(row=>row.offerId!==best.id).slice(0,3).map(row=>offers.find(item=>item.id===row.offerId)).filter((item):item is typeof offers[number]=>!!item);
  if(others.length){sections.push({title:'Also suitable',items:others.map(label)});for(const item of others)sources.push({title:item.title,url:item.url});}
 }else if(ranking.lowestListingId){
  const lead=offers.find(item=>item.id===ranking.lowestListingId)!;summary=`No confirmed match yet. Lowest catalogue listing price: ${formatMoney(lead.price)} for ${lead.title} on ${lead.merchantName}. Options, stock, delivery and purchase price are pending an item-page recheck`;sources.push({title:lead.title,url:lead.url});
 }else summary=offers.length?`I read ${offers.length} listing(s) but could not confirm any as a match`:'I could not read any product page for that';
 const notes:string[]=[];
 if(view.want.ignored)notes.push(`I did not use this part of your description: ${view.want.ignored}`);
 if(view.storesDefaulted)notes.push('You named no store, so I checked Amazon UK and Temu');
 if(view.currencySource!=='store_default')notes.push(`Compared in ${view.currency} only; other currencies are listed but not converted`);
 const rejected=offers.filter(item=>item.verdict.status!=='suitable').length;
 if(best&&rejected)notes.push(`${rejected} other listing(s) were ruled out or could not be confirmed`);
 for(const merchant of view.merchants)if(merchant.state==='needs_browser')notes.push(`${merchant.name} needs your paired browser: open the Oron companion and press Run shopping steps`);else if(merchant.state!=='read')notes.push(`${merchant.name}: nothing verified (${merchant.state==='blocked'?'it asked for a sign-in or verification, which I leave to you':'no readable product pages'})`);
 if(notes.length)sections.push({title:'Worth knowing',items:notes});
 return normalizeAssistantReply({summary,sections,sources,followUp:best?'Pick one in Shopping and I’ll recheck the price before anything goes in a basket':null});
}
