import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import type {AssistantReply} from '../lib/oron/format.ts';
const {db}=await import('../lib/oron/store.ts'),{conversationStore}=await import('../lib/oron/conversations.ts');
const host='https://hodmedods.co.uk';
const products=[
 {id:'2223503769654',handle:'jumbo-oats-organic',title:'Jumbo Oats, Organic',variant:'20904720433206',sku:'OKJO/500G',pack:'500g',price:'1.89'},
 {id:'456602732',handle:'split-yellow-peas',title:'Split Yellow Peas',variant:'11497076677',sku:'NSYP/1K',pack:'1kg - SAVE 10%',price:'3.58'},
 {id:'15757633257846',handle:'speckled-green-lentils',title:'Speckled Green Lentils',variant:'53277251629414',sku:'SGL/1K',pack:'1kg',price:'4.49'}
];
export async function groceryFixture(mock=true){
 const f=studentFixture(),network=globalThis.fetch,room=await conversationStore(db()).create('private-owner');
 const requests:string[]=[];let price:string|undefined,flags:Record<string,unknown>={},region='GB',endpoint=host+'/buy';
 if(mock)globalThis.fetch=async(input,init)=>{
  const u=new URL(String(input));requests.push(u.pathname);assert.equal(u.origin,host);assert.equal(init?.credentials,'omit');assert.equal(init.redirect,'manual');
  assert.equal(new Headers(init.headers).has('Cookie'),false);assert.equal(new Headers(init.headers).has('Authorization'),false);
  if(u.pathname==='/.well-known/ucp'){
   assert.equal(init.method,'GET');return Response.json({ucp:{capabilities:{'dev.ucp.shopping.permalink':[{version:'2026-08-25',config:{endpoint}}]}}});
  }
  assert.equal(u.pathname,'/api/2026-10/graphql.json');assert.equal(init.method,'POST');const body=JSON.parse(String(init.body));
  assert.match(body.query,/^query OronGrocery/);assert.doesNotMatch(body.query,/mutation|cartCreate|checkout/i);
  const rows=body.variables.ids.map((gid:string)=>{
   const p=products.find(p=>gid==='gid://shopify/Product/'+p.id);assert.ok(p);
   const variant={id:'gid://shopify/ProductVariant/'+p.variant,sku:p.sku,title:p.pack,selectedOptions:[{name:'Size - buy more & save',value:p.pack}],
    price:{currencyCode:'GBP',amount:price??p.price},availableForSale:true,currentlyNotInStock:false,quantityRule:{minimum:1,maximum:null,increment:1},...flags};
   return {id:gid,title:p.title,handle:p.handle,onlineStoreUrl:host+'/products/'+p.handle,requiresSellingPlan:false,variants:{pageInfo:{hasNextPage:false},nodes:[variant]}};
  });
  return Response.json({data:{localization:{country:{isoCode:region}},nodes:rows}});
 };
 const api=(message:string,thread=room.id,actor='private-owner')=>f.request(actor,'/api/chat','POST',{message,conversationId:thread,requestId:crypto.randomUUID()});
 const ask=async(message:string,thread=room.id)=>{
  const res=await api(message,thread),data=await res.json() as {reply:AssistantReply};assert.equal(res.status,200,JSON.stringify(data));return data.reply;
 };
 return {...f,room,requests,api,ask,setPrice:(p:string)=>{price=p;},setFlags:(v:Record<string,unknown>)=>{flags=v;},
  setRegion:(v:string)=>{region=v;},setEndpoint:(v:string)=>{endpoint=v;},close:()=>{globalThis.fetch=network;f.close();}};
}
