import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
const path='/api/student-workspace/shoe-comparison',base='https://swishbasketball.co.uk';
type Variant={id:string;selectedOptions:{name:string;value:string}[];availableForSale:boolean;currentlyNotInStock:boolean;price:{amount:string;currencyCode:string}};
const variant=(id:string,size='9',price='50.00'):Variant=>({id:'gid://shopify/ProductVariant/'+id,selectedOptions:[{name:'UK Shoe Size',value:size}],availableForSale:true,currentlyNotInStock:false,price:{amount:price,currencyCode:'GBP'}});
const product=(id:string,price='50.00')=>({id:'gid://shopify/Product/'+id,title:'Example Basketball Shoe '+id,handle:'example-'+id,onlineStoreUrl:base+'/products/example-'+id,productType:'Footwear - Mens',variants:{nodes:[variant(id,'9',price)]}});
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);const allow=(ids:string[])=>Object.assign(env,{STUDENT_SHOE_COMPARISON_PARTICIPANTS:JSON.stringify(ids)});
 const calls:{url:string;body:string}[]=[];let mode='good';let onRead:()=>Promise<void>=async()=>{};
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(String(input),base+'/api/2026-10/graphql.json');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');
  const body=String(init?.body);calls.push({url:String(input),body});assert.doesNotMatch(body,/mutation|checkout|cart/i);assert.doesNotMatch(body,/capPence|\b80\.00\b|"size"/);
  await onRead();if(mode==='down')return new Response(null,{status:503});if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.example/'}});
  const now=Date.now();const date=new Date(now-(mode==='stale'?600_000:0)).toUTCString();
  const json=JSON.parse(body) as {query:string;variables:{id?:string}};
  if(json.query.includes('OronShoes'))return Response.json({data:{localization:{country:{isoCode:mode==='region'?'US':'GB'}},collection:{handle:'mens-basketball-performance',products:{pageInfo:{hasNextPage:false},nodes:mode==='empty'?[]:[product('10'),product('11','80.00')]}}}},{headers:{Date:date}});
  const id=json.variables.id!.split('/').at(-1)!;const p=product(id,id==='11'?'80.00':'50.00');const v={...p.variants.nodes[0],...(mode==='stock'?{availableForSale:false}:{}),...(mode==='price'?{price:{amount:'45.00',currencyCode:'GBP'}}:{}),...(mode==='wrong-size'?{selectedOptions:[{name:'UK Shoe Size',value:'8'}]}:{}),...(mode==='wrong-id'?{id:'gid://shopify/ProductVariant/999'}:{}),product:{id:p.id,title:p.title,handle:p.handle,onlineStoreUrl:p.onlineStoreUrl,productType:p.productType},__typename:'ProductVariant'};
  return Response.json({data:{localization:{country:{isoCode:'GB'}},node:v}},{headers:{Date:date}});
 });
 const post=async(actor:string,body:object)=>{const r=await f.request(actor,path,'POST',body);return {status:r.status,data:await r.json() as {status:string;offers:{title:string;pence:number;size:string;url:string;availability:string}[];message:string;scope:string}};};
 return {...f,allow,calls,post,mode:(v:string)=>{mode=v;},onRead:(fn:typeof onRead)=>{onRead=fn;}};
}
test('signed students independently compare only current exact UK variants under the requested cap',async t=>{
 const f=setup(t),input={size:'9',capPence:8000,inclusive:false};assert.equal((await f.post('student-a',input)).status,404);f.allow(['student-a','student-b']);
 assert.equal((await f.post('outsider',input)).status,404);assert.equal((await f.post('private-owner',input)).status,404);
 for(const bad of [{...input,size:'0'},{...input,size:'US 9'},{...input,capPence:0},{...input,capPence:1.5},{...input,inclusive:'yes'}])assert.equal((await f.post('student-a',bad)).status,400);
 assert.equal(f.calls.length,0);const a=await f.post('student-a',input);assert.equal(a.status,200);assert.equal(a.data.status,'complete');
 assert.deepEqual(a.data.offers.map(o=>[o.pence,o.size,o.availability,o.url]),[[5000,'UK 9','in_stock',base+'/products/example-10?variant=10']]);
 assert.match(a.data.scope,/First 32/);assert.match(a.data.message,/Delivery and the final total are unverified/);
 const b=await f.post('student-b',{...input,inclusive:true});assert.deepEqual(b.data.offers.map(o=>o.pence),[5000,8000]);
 const records=JSON.stringify(f.sqlite.prepare('SELECT * FROM records').all());const keys=JSON.stringify(f.sqlite.prepare('SELECT * FROM keys').all());assert.doesNotMatch(records+keys,/example-10|8000|shoe-comparison/);
});
for(const mode of ['down','stale','region','stock','price','wrong-size','wrong-id','redirect','empty'])test('comparison handles '+mode+' without claiming unverified offers',async t=>{
 const f=setup(t);f.allow(['student-a']);f.mode(mode);const result=await f.post('student-a',{size:'9',capPence:8000,inclusive:true});
 assert.equal(result.status,200);assert.deepEqual(result.data.offers,[]);assert.equal(result.data.status,mode==='empty'?'complete':'incomplete');
 assert.match(result.data.message,mode==='empty'?/No matching/:/could not (?:be )?verif/i);
});
test('revocation during a public read suppresses all results and further provider calls',async t=>{
 const f=setup(t);f.allow(['student-a']);let first=true;f.onRead(async()=>{if(first){first=false;assert.equal((await f.request('private-owner','/api/student-workspace-access','POST',{actor:'student-a',active:false,generation:null})).status,200);}});
 const result=await f.post('student-a',{size:'9',capPence:8000,inclusive:false});assert.equal(result.status,404);assert.equal(result.data.offers,undefined);assert.equal(f.calls.length,1);
});
