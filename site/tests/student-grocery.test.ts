import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {groceryFixture} from './grocery-basket-fixture.ts';
import type {GroceryFollowUpResult,GroceryView} from '../lib/oron/student-grocery.ts';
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
 const allowFollowUps=(...actors:string[])=>{allow(...actors);f.allowGoals(actors);};
 const followUp=async(actor:string,body:object)=>{
  const response=await f.request(actor,'/api/student-workspace/grocery','POST',body);
  return {status:response.status,data:await response.json() as GroceryFollowUpResult};
 };
 return {...f,api,review,open,allow,allowFollowUps,followUp};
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
test('a reviewed basket can create one exact private follow-up with read-only status and no merchant work',async t=>{
 const f=await setup(t);const now=Date.parse('2026-12-01T12:00:00Z');t.mock.method(Date,'now',()=>now);
 f.allow(a,b);f.allowGoals([a]);
 const quote=await f.api(a,f.review(null,'20.00'));assert.equal(quote.status,200);assert.ok(quote.data.review);assert.equal(quote.data.followUpAvailable,true);
 assert.equal((await f.api(b)).data.followUpAvailable,undefined,'grocery-only participant is not offered study reminders');
 const afterQuote=f.requests.length;
 const intent={operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-03',time:'15:30',timeZone:'Europe/London'};
 const review=await f.followUp(a,intent);assert.equal(review.status,200);assert.equal(review.data.phase,'review');
 if(review.data.phase!=='review')throw new Error('expected follow-up review');
 assert.deepEqual(review.data.task,{title:'Check whether I completed my reviewed grocery basket',date:'2026-12-03',time:'15:30',timeZone:'Europe/London',nextDueAt:Date.parse('2026-12-03T15:30:00Z')});
 assert.equal(f.requests.length,afterQuote,'follow-up review makes no retailer calls');
 assert.equal((await f.followUp(a,{operation:'followUpStatus',token:review.data.token})).data.phase,'reviewable');
 assert.equal((await f.followUp(a,{operation:'confirmFollowUp',token:review.data.token})).status,400,'approval must be explicit');
 const saved=await f.followUp(a,{operation:'confirmFollowUp',token:review.data.token,approved:true});assert.equal(saved.status,200);assert.equal(saved.data.phase,'saved');
 if(saved.data.phase!=='saved')throw new Error('expected a saved follow-up receipt');
 assert.equal(saved.data.reminder.id,quote.data.version);assert.equal(saved.data.reminder.date,'2026-12-03');assert.equal(saved.data.reminder.time,'15:30');
 assert.equal((await f.followUp(a,{operation:'confirmFollowUp',token:review.data.token,approved:true})).data.phase,'saved','same quote/time retry acknowledges the actual saved goal');
 const status=await f.followUp(a,{operation:'followUpStatus',token:review.data.token});assert.equal(status.data.phase,'saved');
 const goals=await f.request(a,'/api/student-workspace/study-goals');assert.equal(goals.status,200);
 const list=await goals.json() as {goals:{id:string;title:string;nextStep:string;status:string;workspaceOnly?:true;commitment?:{person:string|null};schedule:{type:string;date:string;time:string};timeZone:string;telegram?:unknown}[]};
 assert.equal(list.goals.length,1);assert.equal(list.goals[0].id,quote.data.version);assert.equal(list.goals[0].title,'Check whether I completed my reviewed grocery basket');assert.equal(list.goals[0].nextStep,list.goals[0].title);
 assert.equal(list.goals[0].status,'active');assert.equal(list.goals[0].workspaceOnly,true);assert.deepEqual(list.goals[0].commitment,{person:null});assert.equal(list.goals[0].schedule.type,'once');assert.equal(list.goals[0].timeZone,'Europe/London');assert.equal(list.goals[0].telegram,undefined);
 assert.equal(f.requests.length,afterQuote,'confirmation and status are local signed reads/writes only');
});

test('one quote cannot claim two follow-up times; conflict status shows actual schedule after edits',async t=>{
 const f=await setup(t);const now=Date.parse('2026-12-01T12:00:00Z');t.mock.method(Date,'now',()=>now);f.allowFollowUps(a);
 const quote=await f.api(a,f.review(null,'20.00'));assert.ok(quote.data.review);
 const first=await f.followUp(a,{operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-03',time:'15:30',timeZone:'Europe/London'});
 const second=await f.followUp(a,{operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-04',time:'16:00',timeZone:'Europe/London'});
 assert.equal(first.data.phase,'review');assert.equal(second.data.phase,'review');
 if(first.data.phase!=='review'||second.data.phase!=='review')throw new Error('expected two competing local reviews');
 assert.equal((await f.followUp(a,{operation:'confirmFollowUp',token:first.data.token,approved:true})).data.phase,'saved');
 const conflict=await f.followUp(a,{operation:'confirmFollowUp',token:second.data.token,approved:true});assert.equal(conflict.status,200);assert.equal(conflict.data.phase,'conflict');
 if(conflict.data.phase!=='conflict')throw new Error('expected actual schedule conflict');
 assert.equal(conflict.data.reminder.date,'2026-12-03');assert.equal(conflict.data.reminder.time,'15:30');
 const goalResponse=await f.request(a,'/api/student-workspace/study-goals');const goal=(await goalResponse.json() as {goals:{id:string;version:string;title:string;timeZone:string;commitment:object;status:string;schedule:{type:string;date:string;time:string}}[]}).goals[0];
 const edit=await f.request(a,'/api/student-workspace/day','POST',{operation:'review-commitment-change',action:'edit',id:goal.id,version:goal.version,fields:{task:goal.title,person:'',personState:'none',date:'2026-12-03',time:'17:00',timeZone:'Europe/London'}});
 assert.equal(edit.status,200);const editReview=await edit.json() as {id:string;version:string;review:string;token:string};
 const applied=await f.request(a,'/api/student-workspace/day','POST',{operation:'confirm-commitment-change',id:editReview.id,version:editReview.version,review:editReview.review,token:editReview.token});assert.equal(applied.status,200);
 const status=await f.followUp(a,{operation:'followUpStatus',token:second.data.token});assert.equal(status.data.phase,'conflict');
 if(status.data.phase==='conflict'){assert.equal(status.data.reminder.date,'2026-12-03');assert.equal(status.data.reminder.time,'17:00');}
 const reReview=await f.followUp(a,{operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-04',time:'16:00',timeZone:'Europe/London'});
 assert.equal(reReview.data.phase,'conflict','an edited reminder is reported as its current receipt, not overwritten');
});

test('follow-up tokens are private, source-bound, expire at the due time, and cannot revive a forgotten commitment',async t=>{
 const f=await setup(t);let now=Date.parse('2026-12-01T12:00:00Z');t.mock.method(Date,'now',()=>now);f.allowFollowUps(a,b);
 const quote=await f.api(a,f.review(null,'20.00'));assert.ok(quote.data.review);
 const reviewed=await f.followUp(a,{operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-03',time:'15:30',timeZone:'Europe/London'});
 assert.equal(reviewed.data.phase,'review');if(reviewed.data.phase!=='review')throw new Error('expected review');
 assert.equal((await f.followUp(b,{operation:'followUpStatus',token:reviewed.data.token})).status,409);
 const reads=f.requests.length;now=reviewed.data.expires+1;
 assert.equal((await f.followUp(a,{operation:'followUpStatus',token:reviewed.data.token})).data.phase,'expired');
 assert.equal((await f.followUp(a,{operation:'confirmFollowUp',token:reviewed.data.token,approved:true})).status,409);
 assert.equal(f.requests.length,reads,'status/confirm expiry checks do not call the retailer');
});

test('a confirmed follow-up stays acknowledged after basket change and forgetting leaves a non-revivable tombstone',async t=>{
 const f=await setup(t);const now=Date.parse('2026-12-01T12:00:00Z');t.mock.method(Date,'now',()=>now);f.allowFollowUps(a);
 const quote=await f.api(a,f.review(null,'20.00'));assert.ok(quote.data.review);
 const review=await f.followUp(a,{operation:'reviewFollowUp',version:quote.data.version,date:'2026-12-03',time:'15:30',timeZone:'Europe/London'});
 if(review.data.phase!=='review')throw new Error('expected review');
 const saved=await f.followUp(a,{operation:'confirmFollowUp',token:review.data.token,approved:true});assert.equal(saved.data.phase,'saved');
 const changed=await f.api(a,{operation:'cancel',version:quote.data.version});assert.equal(changed.status,200);
 assert.equal((await f.followUp(a,{operation:'followUpStatus',token:review.data.token})).data.phase,'saved','committed receipt is checked before the quote version/expiry');
 const goals=await f.request(a,'/api/student-workspace/study-goals'),goal=(await goals.json() as {goals:{id:string;version:string;title:string}[]}).goals[0];
 const forgetting=await f.request(a,'/api/student-workspace/day','POST',{operation:'review-commitment-change',action:'forget',id:goal.id,version:goal.version});assert.equal(forgetting.status,200);
 const forget=await forgetting.json() as {id:string;version:string;review:string;token:string};
 assert.equal((await f.request(a,'/api/student-workspace/day','POST',{operation:'confirm-commitment-change',id:forget.id,version:forget.version,review:forget.review,token:forget.token})).status,200);
 assert.equal((await f.followUp(a,{operation:'followUpStatus',token:review.data.token})).data.phase,'removed');
 assert.equal((await f.followUp(a,{operation:'confirmFollowUp',token:review.data.token,approved:true})).data.phase,'removed');
 const tombstone=f.sqlite.prepare('SELECT kind,data FROM records WHERE id=?').get(quote.data.version) as {kind:string;data:string};
 assert.equal(tombstone.kind,'student-study-goal-removed');assert.deepEqual(Object.keys(JSON.parse(tombstone.data)).sort(),['commitmentReceipt','receiptGeneration']);
 assert.equal(f.sqlite.prepare("SELECT count(*) n FROM records WHERE owner LIKE 'student%' AND kind='student-study-goal'").get()!.n,0);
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
