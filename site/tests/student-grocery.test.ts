import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {groceryFixture} from './grocery-basket-fixture.ts';
import type {GroceryView} from '../lib/oron/student-grocery.ts';
import type {GroceryInterpretation} from '../lib/oron/grocery-basket.ts';
const path='/api/student-workspace/grocery',a='student-a',b='student-b';
const items=[{product:'oats',pack:'500g',quantity:2},{product:'yellow',pack:'1kg',quantity:1}];
async function setup(t:import('node:test').TestContext){
 const f=await groceryFixture();t.after(f.close);
 const allow=(...actors:string[])=>Object.assign(env,{STUDENT_GROCERY_PARTICIPANTS:JSON.stringify(actors)});
 const api=async(actor:string|null,body?:object,origin?:string)=>{
  const r=await f.request(actor,path,body?'POST':'GET',body,origin);return {status:r.status,data:await r.json() as GroceryView};
 };
 const review=(version:string|null=null,budget='7.36')=>({operation:'review',items,budget,version,consent:true});
 const open=(version:string|null)=>({operation:'open',version,consent:true});
 return {...f,api,review,open,allow};
}
test('grocery enrollment and explicit consent precede any merchant read, bounded selections and inclusive GBP ceiling',async t=>{
 const f=await setup(t);f.allow(a);assert.equal((await f.api(a)).status,200);assert.equal((await f.landing(a)).props.grocery,true);assert.equal((await f.landing(b)).props.grocery,false);
 for(const actor of [b,'private-owner','outsider',null])assert.ok([401,404].includes((await f.api(actor)).status));
 for(const body of [{...f.review(),consent:false},{...f.review(),budget:'1e3'},{...f.review(),budget:'0.00'},{...f.review(),budget:'1000'},{...f.review(),items:[items[0],items[0]]},{...f.review(),items:[{...items[0],quantity:7}]},{...f.review(),items:[{...items[0],product:'https://shop.example/'}]},{...f.review(),items:[{...items[0],pack:'2kg'}]}]){
  assert.equal((await f.api(a,body)).status,400);
 }
 assert.equal((await f.api(a,f.review(),'https://other.example')).status,403);
 assert.equal(f.requests.length,0);
 const low=await f.api(a,f.review(null,'7.35'));assert.equal(low.status,200);assert.match(low.data.message!,/outside your £7.35/);assert.equal(low.data.review,null);assert.equal(low.data.href,undefined);
 const quote=await f.api(a,f.review(low.data.version));assert.equal(quote.data.review!.budget,'7.36');assert.match(JSON.stringify(quote.data.review!.sections),/SKU OKJO\/500G/);
 assert.equal(quote.data.href,undefined);assert.deepEqual(f.requests,['/api/2026-10/graphql.json','/api/2026-10/graphql.json']);
 const stored=JSON.parse(String(f.sqlite.prepare("SELECT value FROM keys WHERE key GLOB 'student-grocery:*'").get()!.value));
 assert.deepEqual(Object.keys(stored).sort(),['expires','generation','sealed','version']);assert.equal(typeof stored.sealed,'string');assert.doesNotMatch(stored.sealed,/Jumbo Oats|7\.36|"product"/);
});
test('natural text interpretation is private and read-only, keeps unmatched lines and blocks unsupported constraints',async t=>{
 const f=await setup(t);f.allow(a);
 const before=Number(f.sqlite.prepare("SELECT count(*) n FROM keys WHERE key GLOB 'student-grocery:*'").get()!.n);
 const interpreted=await f.api(a,{operation:'interpret',text:'2 bags of oats and lentils, under £10'});
 assert.equal(interpreted.status,200);
 assert.deepEqual(interpreted.data as unknown as GroceryInterpretation,{
  items:[{product:'oats',pack:null,quantity:2}],unmatched:['lentils'],budget:{amount:'10.00',strict:true}
 });
 const multiline=await f.api(a,{operation:'interpret',text:'Milk\nSoy sauce'});
 assert.deepEqual((multiline.data as unknown as GroceryInterpretation).unmatched,['Milk','Soy sauce']);
 for(const text of ['2 x 500g oats, deliver tomorrow','1kg oats, gluten-free','oats at Sainsbury’s','2 x 500g oats, under £abc','2 x 500g oats, under £0']){
  const blocked=await f.api(a,{operation:'interpret',text});
  const data=blocked.data as unknown as GroceryInterpretation;
  assert.equal(blocked.status,200);assert.deepEqual(data.items,[]);assert.ok(data.notice,text);
 }
 assert.deepEqual(f.requests,[]);
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) n FROM keys WHERE key GLOB 'student-grocery:*'").get()!.n),before);
 for(const body of [{operation:'interpret',text:'milk',version:null},{operation:'interpret',text:'x'.repeat(601)}])assert.equal((await f.api(a,body)).status,400);
});
test('strict budget rejects equality, inclusive default remains unchanged, and strict cannot be edited on open or cancel',async t=>{
 const f=await setup(t);f.allow(a);
 const blocked=await f.api(a,{...f.review(null,'7.36'),strict:true});assert.equal(blocked.status,200);assert.match(blocked.data.message!,/outside your £7\.36/);assert.equal(blocked.data.review,null);
 const inclusive=await f.api(a,f.review(blocked.data.version,'7.36'));assert.equal(inclusive.status,200);assert.ok(inclusive.data.review);
 assert.equal((await f.api(a,{...f.review(inclusive.data.version),strict:'true'} as unknown as object)).status,400);
 const saved=await f.api(a,f.review(inclusive.data.version));assert.ok(saved.data.review);
 assert.equal((await f.api(a,{...f.open(saved.data.version),strict:false})).status,400);
 assert.equal((await f.api(a,{operation:'cancel',version:saved.data.version,strict:false})).status,400);
 assert.deepEqual((await f.api(a)).data.review,saved.data.review);
});
test('two independent reviews, real identity guard, concurrent/replayed clicks and unchanged offers',async t=>{
 const f=await setup(t);f.allow(a,b);
 const quote=(await f.api(a,f.review())).data,other=(await f.api(b,{...f.review(null,'5'),items:[items[1]]})).data;
 assert.notEqual(other.version,quote.version);assert.deepEqual((await f.api(a)).data.review,quote.review);assert.equal(other.review!.items.length,1);
 const n=f.requests.length;
 assert.equal((await f.api(b,f.open(quote.version))).status,409);
 assert.equal((await f.api(a,{...f.open(quote.version),items:[items[1]]})).status,400);assert.equal(f.requests.length,n);
 const results=await Promise.all([f.api(a,f.open(quote.version)),f.api(a,f.open(quote.version))]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
 const ready=results.find(r=>r.status===200)!.data;
 assert.equal(ready.href,'https://hodmedods.co.uk/buy/20904720433206:2,11497076677:1?continue_to=%2Fcart');assert.equal((await f.api(a)).data.href,undefined);
 assert.equal((await f.api(a,f.open(quote.version))).status,409);
 assert.deepEqual(f.requests.slice(n),['/api/2026-10/graphql.json','/.well-known/ucp']);
 assert.equal((await f.api(b)).data.version,other.version);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE kind IN ('action','job','message')").get()!.n,0);
});
test('changed price, unavailable pack, changed budget, unsupported handoff, expiry and cancellation withhold the link',async t=>{
 const f=await setup(t);f.allow(a);let now=Date.now();t.mock.method(Date,'now',()=>now);
 const start=async(budget='20')=>(await f.api(a,f.review((await f.api(a)).data.version,budget))).data;
 const pending=await start();f.setPrice('2.00');const changed=(await f.api(a,f.open(pending.version))).data;
 assert.match(changed.message!,/offer changed/i);assert.equal(changed.href,undefined);assert.notEqual(changed.version,pending.version);assert.equal(f.requests.includes('/.well-known/ucp'),false);
 const cancelled=await f.api(a,{operation:'cancel',version:changed.version});assert.equal(cancelled.data.review,null);assert.equal((await f.api(a,f.open(changed.version))).status,409);
 const small=await start('6.00');f.setPrice('3.00');const over=(await f.api(a,f.open(small.version))).data;assert.equal(over.href,undefined);assert.match(over.message!,/outside your £6.00/);
 now+=61_000;const stocked=await start();f.setFlags({availableForSale:false});const out=(await f.api(a,f.open(stocked.version))).data;assert.equal(out.href,undefined);assert.equal(out.review,null);
 f.setFlags({});const unsupported=await start();f.setEndpoint('https://other.example/buy');assert.equal((await f.api(a,f.open(unsupported.version))).data.href,undefined);
 const expiry=await start();now+=600_001;const count=f.requests.length;assert.equal((await f.api(a,f.open(expiry.version))).status,409);assert.equal(f.requests.length,count);
});
test('student route verifies a real public split-pea offer and returns a link without opening it',{skip:process.env.ORON_GROCERY_CATALOGUE_LIVE!=='true'},async t=>{
 const f=await groceryFixture(false);t.after(f.close);Object.assign(env,{STUDENT_GROCERY_PARTICIPANTS:JSON.stringify([a])});
 const network=globalThis.fetch,readPaths:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://hodmedods.co.uk');
  assert.ok(['/api/2026-10/graphql.json','/.well-known/ucp','/products/split-yellow-peas.js'].includes(url.pathname));
  if(url.pathname.endsWith('graphql.json'))assert.match(JSON.parse(String(init?.body)).query,/^query OronGrocery/);
  readPaths.push(url.pathname);return network(input,init);
 });
 const post=async(body:object)=>{
  const response=await f.request(a,path,'POST',body);assert.equal(response.status,200);return response.json() as Promise<GroceryView>;
 };
 const reviewed=await post({operation:'review',version:null,consent:true,budget:'20',items:[{product:'yellow',pack:'500g',quantity:1}]});
 assert.ok(reviewed.review,reviewed.message);assert.equal(reviewed.href,undefined);
 const approved=await post({operation:'open',version:reviewed.version,consent:true});assert.ok(approved.href,approved.message);
 const variant=new URL(approved.href).pathname.match(/^\/buy\/(\d+):1$/)![1];
 const product=await (await fetch('https://hodmedods.co.uk/products/split-yellow-peas.js',{credentials:'omit',redirect:'error'})).json() as {id:number;title:string;variants:{id:number;title:string;available:boolean;price:number;sku:string}[]};
 const pack=product.variants.find(p=>String(p.id)===variant);assert.ok(pack);assert.equal(product.id,456602732);assert.equal(pack.title,'500g');assert.equal(pack.available,true);
 const rows=JSON.stringify(reviewed.review.sections);assert.ok(rows.includes(pack.sku)&&rows.includes('£'+(pack.price/100).toFixed(2)));
 assert.deepEqual(readPaths,['/api/2026-10/graphql.json','/api/2026-10/graphql.json','/.well-known/ucp','/products/split-yellow-peas.js']);
 t.diagnostic(product.title+' '+pack.title+' · '+pack.sku+' · variant '+variant+' · £'+(pack.price/100).toFixed(2)+'. Merchant basket URL was never requested.');
});

test('removal of the workspace grant during offer verification cannot release even a valid merchant link',async t=>{
 const f=await setup(t);f.allow(a);
 const first=(await f.api(a,f.review())).data;const capture=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const response=await capture(input,init);
  if(String(input).endsWith('/graphql.json')){
   const {updateStudentAccess}=await import('../lib/oron/student-workspace.ts');
   assert.equal(await updateStudentAccess('private-owner',a,false,null),true);
  }
  return response;
 };
 const opened=await f.api(a,f.open(first.version));assert.equal(opened.status,404);assert.equal(opened.data.href,undefined);
 assert.equal(f.requests.includes('/.well-known/ucp'),false);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM keys WHERE key GLOB 'student-grocery:*'").get()!.n,0);
 const {studentWorkspaceScope,updateStudentAccess}=await import('../lib/oron/student-workspace.ts');
 const accessKey='student-workspace-access:'+await studentWorkspaceScope('private-owner',a);
 const revision=String(f.sqlite.prepare('SELECT value FROM keys WHERE key=?').get(accessKey)!.value);
 assert.equal(await updateStudentAccess('private-owner',a,true,revision),true);
 assert.equal((await f.api(a)).data.review,null);
 const before=f.requests.length;assert.equal((await f.api(a,f.open(first.version))).status,409);assert.equal(f.requests.length,before);
});
