import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {contactsApi,googleFixture} from './student-google-calendar-fixture.ts';

const a='student-a',b='student-b',sa='fixture-contact-confirm-a',sb='fixture-contact-confirm-b';
const exact=(id:string,name:string,emails:string[]=[])=>(
 {resourceName:'people/'+id,names:[{displayName:name,metadata:{source:{type:'CONTACT'}}}],emailAddresses:emails.map(value=>({value,metadata:{source:{type:'CONTACT'}}}))}
);
function setup(t:TestContext){
 const f=googleFixture();t.after(f.close);f.enableContacts();
 const wait=globalThis.setTimeout;let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 t.mock.method(globalThis,'setTimeout',(fn:(...args:unknown[])=>void,ms?:number,...args:unknown[])=>wait(fn,ms===3000?0:ms,...args));
 const op=(actor:string,body:object)=>f.request(actor,contactsApi,'POST',body);
 const connect=async(actor:string,sub:string)=>{
  const start=await op(actor,{operation:'start'});assert.equal(start.status,200);
  const callback=f.approvalPath(new URL((await start.json() as {url:string}).url),sub);
  assert.equal((await f.request(actor,callback)).status,303);
  const pending=await (await f.request(actor,contactsApi)).json() as {phase:string;version:string};
  assert.equal(pending.phase,'review');
  assert.equal((await op(actor,{operation:'confirm',version:pending.version})).status,200);
  return (await (await f.request(actor,contactsApi)).json() as {version:string}).version;
 };
 return {...f,op,connect,now:()=>now,advance:(ms:number)=>{now+=ms;}};
}

test('explicit search proof confirms one current contact without exposing its provider ID or reading hidden email',async t=>{
 const f=setup(t),version=await f.connect(a,sa);let emailReads=0;
 f.peopleResponse(url=>Response.json(url.searchParams.get('query')?{results:[{person:exact('single','Maya Chen',['maya@example.test'])}]}:{}));
 f.peopleGetResponse((url,sub)=>{
  assert.equal(sub,sa);assert.equal(url.pathname,'/v1/people/single');assert.equal(url.searchParams.get('sources'),'READ_SOURCE_TYPE_CONTACT');
  assert.equal(url.searchParams.get('personFields'),'names,metadata');assert.doesNotMatch(url.searchParams.get('fields')??'',/emailAddresses/);emailReads++;
  return Response.json({resourceName:'people/single',names:[{displayName:'Maya Chen',metadata:{source:{type:'CONTACT'}}}],metadata:{sources:[{type:'CONTACT',id:'single'}]}});
 });
 const originalResponse=await f.op(a,{operation:'search',version,name:'Maya Chen',includeEmail:false});assert.equal(originalResponse.status,200,await originalResponse.clone().text());
 const original=await originalResponse.json() as {matches:{name:string;selection?:string}[]};
 assert.deepEqual(original.matches,[{name:'Maya Chen'}],'legacy searches do not gain a token or change their shape');
 const searched=await f.op(a,{operation:'search',version,name:'Maya Chen',includeEmail:false,includeSelection:true});
 assert.equal(searched.status,200);const results=await searched.json() as {matches:{name:string;selection?:string}[]};
 assert.equal(results.matches.length,1);const token=results.matches[0].selection;
 assert.equal(typeof token,'string');assert.ok(token!.length<3000);assert.doesNotMatch(token!,/people\/single|maya@example/);
 const confirmed=await f.op(a,{operation:'confirmMatch',version,selection:token!});
 assert.equal(confirmed.status,200);assert.deepEqual(await confirmed.json(),{checkedAt:f.now(),match:{name:'Maya Chen'}});assert.equal(emailReads,1);
 assert.equal(f.peopleGetCalls.length,1);assert.equal(f.inserts.length,0,'contact confirmation is read-only');
});

test('duplicate names require an explicitly disclosed unique email; ties and search caps yield no proof',async t=>{
 const f=setup(t),version=await f.connect(a,sa);
 let scenario='Hidden';
 f.peopleResponse(url=>{
  const query=url.searchParams.get('query');if(!query)return Response.json({});
  const email=url.searchParams.get('readMask')?.includes('emailAddresses');
  if(scenario==='Hidden'||scenario==='Capped'||scenario==='Tie'){
   if(scenario==='Capped')return Response.json({results:[{person:exact('chosen','Maya Chen')},...Array.from({length:9},(_,i)=>({person:exact('other'+i,'Maya '+i)}))]});
   if(scenario==='Tie')return Response.json({results:[{person:exact('tie-one','Maya Chen',['SAME@example.test'])},{person:exact('tie-two','Maya Chen',['same@EXAMPLE.test'])}]});
   return Response.json({results:[{person:exact('hidden-one','Maya Chen')},{person:exact('hidden-two','Maya Chen')}]});
  }
  if(scenario==='Unique')return Response.json({results:[
   {person:exact('unique-one','Maya Chen',email?['shared@example.test','maya.one@example.test']:[])},
   {person:exact('unique-two','Maya Chen',email?['SHARED@EXAMPLE.TEST']:[])},
  ]});
  if(scenario==='ManyEmails')return Response.json({results:[{person:exact('many-emails','Maya Chen',Array.from({length:50},(_,i)=>`maya-${i}@example.test`))}]});
  return Response.json({});
 });
 const search=async(includeEmail:boolean)=>{const response=await f.op(a,{operation:'search',version,name:'Maya Chen',includeEmail,includeSelection:true});assert.equal(response.status,200,await response.clone().text());return await response.json() as {atLimit:boolean;matches:{name:string;emails?:string[];selection?:string}[]};};
 const hidden=await search(false);assert.equal(hidden.matches.length,2);assert.ok(hidden.matches.every(row=>!row.selection));
 scenario='Unique';const unique=await search(true);assert.ok(unique.matches[0].selection);assert.equal(unique.matches[1].selection,undefined,'an email shared with another candidate is not enough to distinguish it');
 scenario='Tie';const tie=await search(true);assert.ok(tie.matches.every(row=>!row.selection),'case-insensitive email ties remain ambiguous');
 scenario='Capped';const capped=await search(false);assert.equal(capped.atLimit,true);assert.equal(capped.matches.length,1);assert.equal(capped.matches[0].selection,undefined,'a ten-result search cannot claim a unique match');
 scenario='ManyEmails';const many=await search(true);assert.equal(many.matches[0].emails?.length,50);assert.ok((many.matches[0].selection?.length??4000)<3000,'proof remains bounded for the provider maximum email list');assert.doesNotMatch(many.matches[0].selection!,/maya-\d+@example\.test/);
});

test('confirmation is scope/version/expiry bound and refuses changed, non-Contact, redirected or disconnected results',async t=>{
 const f=setup(t),av=await f.connect(a,sa),bv=await f.connect(b,sb);
 const record=exact('current','Maya Chen',['maya@example.test']);
 f.peopleResponse(url=>Response.json(url.searchParams.get('query')?{results:[{person:record}]}:{}));
 let response:Response|undefined,disconnect=false;
 f.peopleGetResponse(async(url,sub)=>{
  assert.equal(sub,sa);
  if(disconnect){disconnect=false;const result=await f.op(a,{operation:'disconnect',version:av});assert.equal(result.status,200);}
  return response??Response.json({resourceName:record.resourceName,names:record.names,emailAddresses:record.emailAddresses,metadata:{sources:[{type:'CONTACT',id:'current'}]}});
 });
 const query=async()=>await f.op(a,{operation:'search',version:av,name:'Maya Chen',includeEmail:true,includeSelection:true});
 const token=async()=>((await (await query()).json()) as {matches:{selection?:string}[]}).matches[0].selection!;
 const noRead=f.peopleGetCalls.length;
 const peerProof=await f.op(b,{operation:'confirmMatch',version:bv,selection:'not-a-proof'});assert.equal(peerProof.status,409,await peerProof.clone().text());
 assert.equal((await f.op(a,{operation:'confirmMatch',version:'wrong-version',selection:'not-a-proof'})).status,409);
 assert.equal(f.peopleGetCalls.length,noRead,'invalid proofs are rejected before Google');

 const expired=await token();f.advance(5*60_000);
 assert.equal((await f.op(a,{operation:'confirmMatch',version:av,selection:expired})).status,409);
 assert.equal(f.peopleGetCalls.length,noRead,'expired proofs do not read Google');
 f.advance(-5*60_000);

 const changedName=await token();response=Response.json({resourceName:'people/current',names:[{displayName:'Maya Lee',metadata:{source:{type:'CONTACT'}}}],emailAddresses:record.emailAddresses,metadata:{sources:[{type:'CONTACT',id:'current'}]}});
 let result=await f.op(a,{operation:'confirmMatch',version:av,selection:changedName});assert.equal(result.status,409);assert.doesNotMatch(await result.text(),/Maya Lee|maya@example/);
 response=Response.json({resourceName:'people/current',names:record.names,emailAddresses:[{value:'new@example.test',metadata:{source:{type:'CONTACT'}}}],metadata:{sources:[{type:'CONTACT',id:'current'}]}});
 const changedEmail=await token();result=await f.op(a,{operation:'confirmMatch',version:av,selection:changedEmail});
 assert.equal(result.status,409,'a newly searched proof must bind the current visible email snapshot');

 response=Response.json({resourceName:'people/current',names:record.names,emailAddresses:record.emailAddresses,metadata:{sources:[{type:'PROFILE',id:'current'}]}});
 const wrongSource=await token();result=await f.op(a,{operation:'confirmMatch',version:av,selection:wrongSource});assert.equal(result.status,409);
 response=new Response(null,{status:302,headers:{Location:'https://attacker.example/contact'}});
 const redirected=await token();result=await f.op(a,{operation:'confirmMatch',version:av,selection:redirected});assert.equal(result.status,502);

 response=undefined;disconnect=true;const revoked=await token();
 result=await f.op(a,{operation:'confirmMatch',version:av,selection:revoked});assert.equal(result.status,409);assert.doesNotMatch(await result.text(),/Maya Chen|maya@example/);
 assert.equal(f.peopleGetCalls.at(-1)?.sub,sa);assert.equal(f.inserts.length,0);
});
