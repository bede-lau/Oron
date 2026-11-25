import {DatabaseSync} from 'node:sqlite';
import {shopFixture,fixtureMerchant} from '../lib/oron/shop-fixture.ts';
import {shoppingStore} from '../lib/oron/shopping-store.ts';
import {captureFromHtml} from '../lib/oron/shopping.ts';

/** In-memory D1 with the production records schema. */
export function memoryD1(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 const prepare=(sql,values=[])=>({bind:(...v)=>prepare(sql,v),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 return {sqlite,database:{prepare}};
}
/**
 * Simulated shops reachable in-process: `Test Shop` (standard), `Amazonia` (Amazon-style) and `Temuu` (Temu-style),
 * all on one synthetic origin. `browser` reads send the header a real navigation sends.
 */
export function shoppingWorld(options={}){
 const {sqlite,database}=options.d1??memoryD1(),origin=options.origin??'https://shops.test';
 const shops={standard:{base:'/shop',name:'Test Shop'},amazon:{base:'/amz',name:'Amazonia'},temu:{base:'/uk',name:'Temuu'}};
 const fixtures={},merchants=[];
 for(const [skin,{base,name}] of Object.entries(shops)){fixtures[skin]=shopFixture(database,{origin,base,skin,name});merchants.push(fixtureMerchant(origin,base,skin,name));}
 const fixtureFor=url=>Object.entries(shops).find(([,shop])=>new URL(url).pathname.startsWith(shop.base))?.[0];
 const shopper=owner=>`shopper:${owner}`;
 const stats={reads:[],searches:[]};
 /** Follows redirects like a reader does and returns the final page as a capture. */
 const fetchPage=async(owner,url,{browser=false,cookie='',method='GET',body}={})=>{
  let current=url,response;
  for(let hop=0;hop<5;hop++){
   response=await fixtures[fixtureFor(current)].handle(shopper(owner),new Request(current,{method:hop?'GET':method,headers:{...(browser?{'sec-fetch-dest':'document'}:{}),...(cookie?{cookie}:{}),...(body&&!hop?{'content-type':'application/x-www-form-urlencoded'}:{})},...(body&&!hop?{body}:{})}));
   if(response.status>=300&&response.status<400){current=new URL(response.headers.get('location'),current).href;continue;}
   break;
  }
  return {url:current,status:response.status,html:await response.text()};
 };
 const read=async(url,merchant,owner)=>{stats.reads.push(url);if(options.readFails?.(url))throw new Error('network down');const page=await fetchPage(owner,url);return captureFromHtml(page.url,page.html,page.status);};
 const publicSearch=options.publicSearch===null?null:options.publicSearch??(async(query,merchant)=>{stats.searches.push({query,host:merchant.host,id:merchant.id});const skin=merchant.id.split(':')[1];const page=await fetchPage('index',`${origin}${shops.standard.base}/?q=${encodeURIComponent(query)}`);const skus=[...page.html.matchAll(/\/p\/([A-Z0-9]{10})/g)].map(match=>match[1]);const {FIXTURE_CATALOG}=await import('../lib/oron/shop-fixture.ts');const slug=title=>title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');return {urls:[...new Set(skus)].map(sku=>{const product=FIXTURE_CATALOG.find(item=>item.sku===sku);return skin==='temu'?`${origin}/uk/${slug(product.title)}-g-${product.goods}.html`:skin==='amazon'?`${origin}/amz/${slug(product.title)}/dp/${sku}`:`${origin}/shop/p/${sku}`;}).concat([`${origin}/uk/login.html`,'https://elsewhere.test/p/1'])};});
 const store=shoppingStore(database,{read,publicSearch,merchants,fixtureOrders:async(owner,merchant)=>fixtures[merchant.id.split(':')[1]].orders(shopper(owner)),...(options.now?{now:options.now}:{})});
 const scenario=(owner,skin,value)=>fixtures[skin].handle(shopper(owner),new Request(`${origin}${shops[skin].base}/scenario`,{method:'POST',body:JSON.stringify(value)}));
 return {sqlite,database,origin,store,merchants,fixtures,stats,fetchPage,scenario,shopper,shops};
}
