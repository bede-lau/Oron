// HTTP surface for shopping: owner routes (/api/shopping/*), paired-browser actions, and Oron's own test shop.
import {fixtureMerchant,shopFixture} from './shop-fixture';
import {normalizeAssistantReply,type AssistantReply} from './format';
import {captureFromHtml,formatMoney,type ShopMerchant} from './shopping';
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
export function shoppingApi(database:D1Database,siteOrigin:string,overrides:ShoppingDeps={}){
 const fixture=shopFixture(database,{origin:siteOrigin,base:SHOP_FIXTURE_BASE,skin:'standard',name:SHOP_FIXTURE_NAME});
 const testShop=fixtureMerchant(siteOrigin,SHOP_FIXTURE_BASE,'standard',SHOP_FIXTURE_NAME,'oron-test-shop');
 const inProcess=async(url:string,owner:string)=>{
  let current=url,response=await fixture.handle(owner,new Request(current));
  for(let hop=0;hop<3&&response.status>=300&&response.status<400;hop++){current=new URL(response.headers.get('location')??'/',current).href;response=await fixture.handle(owner,new Request(current));}
  return captureFromHtml(current,await response.text(),response.status);
 };
 const storeWithFixture=shoppingStore(database,{
  publicSearch:domainScopedSearch,...overrides,merchants:[testShop,...(overrides.merchants??[])],
  read:async(url,merchant,owner)=>{if(merchant.id===testShop.id)return inProcess(url,owner);if(overrides.read)return overrides.read(url,merchant,owner);return defaultRead(url,merchant,owner);},
  fixtureOrders:async(owner,merchant)=>merchant.id===testShop.id?fixture.orders(owner):overrides.fixtureOrders?overrides.fixtureOrders(owner,merchant):[],
 });
 async function defaultRead(url:string,merchant:ShopMerchant,owner:string){void owner;return (await import('./shopping-store')).networkRead(url,merchant);}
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
 return {ownerRequest,deviceRequest,store:shop,fixture,testShop};
}
/** The chat reply for a shopping search: short, grounded, with the real link. Exact evidence stays in the Shopping page. */
export function shoppingReply(view:ShopSessionView):AssistantReply{
 const offers=view.offers,best=offers.find(item=>item.id===view.ranking.cheapestId),known=offers.find(item=>item.id===view.ranking.cheapestKnownTotalId);
 const label=(offer:typeof offers[number])=>`${offer.title}${offer.selected.length?` (${offer.selected.map(item=>item.value).join(', ')})`:''} on ${offer.merchantName}: ${offer.rank?.note??formatMoney(offer.price)}`;
 const sections:AssistantReply['sections']=[],sources:AssistantReply['sources']=[];
 let summary:string;
 if(best){
  summary=`Cheapest verified match of the ${view.ranking.inspected} I read: ${label(best)}`;sources.push({title:best.title,url:best.url});
  if(known&&known.id!==best.id){sections.push({title:'Cheapest with a known delivery cost',items:[label(known)]});sources.push({title:known.title,url:known.url});}
  const others=view.ranking.ranked.slice(1,4).map(row=>offers.find(item=>item.id===row.offerId)).filter((item):item is typeof offers[number]=>!!item&&item.id!==known?.id);
  if(others.length){sections.push({title:'Also suitable',items:others.map(label)});for(const item of others)sources.push({title:item.title,url:item.url});}
 }else summary=offers.length?`I read ${offers.length} listing(s) but could not confirm any as a match`:'I could not read any product page for that';
 const notes:string[]=[];
 const rejected=offers.filter(item=>item.verdict.status!=='suitable').length;
 if(best&&rejected)notes.push(`${rejected} other listing(s) were ruled out or could not be confirmed`);
 for(const merchant of view.merchants)if(merchant.state==='needs_browser')notes.push(`${merchant.name} needs your paired browser: open the Oron companion and press Run shopping steps`);else if(merchant.state!=='read')notes.push(`${merchant.name}: nothing verified (${merchant.state==='blocked'?'it asked for a sign-in or verification, which I leave to you':'no readable product pages'})`);
 if(notes.length)sections.push({title:'Not verified',items:notes});
 return normalizeAssistantReply({summary,sections,sources,followUp:best?'Pick one in Shopping and I’ll recheck the price before anything goes in a basket':null});
}
