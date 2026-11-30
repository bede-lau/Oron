import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {groceryFixture} from './grocery-basket-fixture.ts';

test('grocery routing asks for a barcode and lets the next bare reply read only that exact product',async t=>{
 const fixture=await groceryFixture();
 t.after(fixture.close);
 Object.assign(env,{MODEL_FIRST_ROUTER:'true',OPENAI_API_KEY:'uk-provider-test'});
 const barcode='3017620422003';
 const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));
  if(url.hostname==='api.openai.com'){
   const request=JSON.parse(String(init?.body));
   assert.deepEqual(request.tools.map((tool:{name:string})=>tool.name).sort(),['clarify_request','read_public_transport_or_groceries']);
   const {message,recentTurns}=JSON.parse(request.input);
   assert.deepEqual(recentTurns,[]);
   calls.push(message);
   const needsInput=message==='Check UK grocery prices';
   assert.ok(needsInput||message===barcode);
   return Response.json({output:[{type:'function_call',name:needsInput?'clarify_request':'read_public_transport_or_groceries',arguments:needsInput?'{"question":"Which grocery item?"}':'{}'}]});
  }
  assert.equal(url.origin,'https://prices.openfoodfacts.org');
  assert.equal(url.pathname,'/api/v1/prices');
  assert.equal(url.searchParams.get('product_code'),barcode);
  assert.equal(init?.method??'GET','GET');
  calls.push('provider');
  return Response.json({items:[{
   id:4321,proof_id:1234,product_code:barcode,product:{code:barcode,product_name:'Example spread'},
   price:3.5,currency:'GBP',date:'2026-01-20',location:{osm_address_country_code:'GB',osm_name:'Example shop'},
  }]});
 });
 const question=await fixture.ask('Check UK grocery prices');
 assert.match(question.summary,/barcode/i);
 assert.doesNotMatch(question.summary,/which grocery item/i);
 assert.deepEqual(calls,['Check UK grocery prices']);
 const answer=await fixture.ask(barcode);
 assert.equal(answer.summary,'Example spread · observed UK prices');
 assert.deepEqual(answer.sources,[{title:'Open Prices observation 4321',url:'https://prices.openfoodfacts.org/api/v1/prices/4321'}]);
 assert.deepEqual(calls,['Check UK grocery prices',barcode,'provider']);
});
