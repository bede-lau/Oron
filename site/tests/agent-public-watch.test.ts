import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store';

const environment: Data = { OPENAI_API_KEY:'fixture-key', MODEL_FIRST_ROUTER:'false' };
(globalThis as unknown as Data).__oronPublicWatchAgentEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url:'oron-public-watch-agent:env', shortCircuit:true };
    if (specifier === '@/app/chatgpt-auth') return { url:'oron-public-watch-agent:identity', shortCircuit:true };
    if (specifier.startsWith('@/')) return { url:new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit:true };
    if (specifier.startsWith('./') && !/\.[A-Za-z0-9]+$/.test(specifier)) return next(`${specifier}.ts`, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-public-watch-agent:env') return { format:'module', source:'export const env=globalThis.__oronPublicWatchAgentEnv;', shortCircuit:true };
    if (url === 'oron-public-watch-agent:identity') return { format:'module', source:'export async function getChatGPTUser(){return null;}', shortCircuit:true };
    return next(url, context);
  },
});

const { ask } = await import('../lib/oron/agent.ts');
const { executeTurn } = await import('../lib/oron/turns.ts');

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T>() => Promise<T | null>;
  all: <T>() => Promise<{ results:T[] }>;
  run: () => Promise<{ meta:{ changes:number } }>;
};
function fixture(t:{after:(callback:()=>void)=>void}) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);');
  t.after(()=>sqlite.close());
  const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({
    bind:(...bound)=>prepare(sql,bound),
    first:async<T,>()=>(sqlite.prepare(sql).get(...values) as T|undefined)??null,
    all:async<T,>()=>({results:sqlite.prepare(sql).all(...values) as T[]}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}}),
  });
  environment.DB={prepare,batch:async(statements:Statement[])=>{
    sqlite.exec('BEGIN');
    try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec('COMMIT');return results;}
    catch(error){sqlite.exec('ROLLBACK');throw error;}
  }};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(async(input)=>{throw new Error(`Unexpected fetch while confirming a deferred public search: ${String(input)}`);}) as typeof fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run('current','owner','conversation',JSON.stringify({title:'New chat',preview:'',messageCount:0}),Date.now(),Date.now());
  const run=(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
  return {sqlite,run};
}

test('safe Instagram and retailer URLs become explicit confirmed topic watches without fetching', {concurrency:false}, async t=>{
  const {sqlite,run}=fixture(t);
  const requests:{message:string;host:string;queryTerms?:string[]}[]=[
    {message:'Monitor https://www.instagram.com/explore/tags/studenthousing/ for London student rental posts daily',host:'instagram.com'},
    {message:'Watch https://www.nike.com/gb/w/new-shoes for Nike shoe price drops weekly',host:'nike.com'},
    {message:'Watch https://www.nike.com/gb/w/basketball-shoes for basketball shoes UK 9 under £80 weekly',host:'nike.com',queryTerms:['basketball shoes','UK 9','under £80']},
  ];
  for(const [index,request] of requests.entries()){
    const proposal=await run(`proposal-${index}`,request.message);
    assert.equal(proposal.kind,'completed');
    if(proposal.kind==='completed'){
      assert.match(proposal.result.reply.followUp||'',/confirm watch/i);
      assert.match(proposal.result.reply.summary,/public web sources|public search/i);
    }
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,index,'a URL proposal must not start its watch');
    const confirmation=await run(`confirm-${index}`,'confirm watch');
    assert.equal(confirmation.kind,'completed');
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,index+1);
    const watch=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='watch' ORDER BY created_at DESC LIMIT 1").get()?.data));
    assert.equal(watch.condition,'topic_watch');
    assert.equal(watch.baselinePending,true);
    assert.match(watch.query,new RegExp(request.host.replace('.','\\.')));
    if(request.queryTerms)for(const term of request.queryTerms)assert.ok(watch.query.toLocaleLowerCase('en-GB').includes(term.toLocaleLowerCase('en-GB')),`retailer query retains qualifier: ${term}`);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='source' AND json_extract(data,'$.provider')='web-search-watch'").get()?.n,index+1);
  }
});

test('model selection prepares a public watch, keeps its exact review through clarification, and cannot approve it', {concurrency:false},async t=>{
  const {run,sqlite}=fixture(t);
  const {conversationStore}=await import('../lib/oron/conversations.ts');
  const {db}=await import('../lib/oron/store.ts');
  await conversationStore(db()).append('owner','current','PRIVATE_FIXTURE_ONLY: draft a confidential note',
    {summary:'Draft note ready for review',sections:[],sources:[],followUp:null},{deferMemoryJob:true});
  environment.MODEL_FIRST_ROUTER='true';
  t.after(()=>{environment.MODEL_FIRST_ROUTER='false';});
  const choices:Array<{expected:string;tool:string;args:Data}>=[];
  let calls=0;
  globalThis.fetch=async(input,init)=>{
    assert.equal(new URL(String(input)).hostname,'api.openai.com','the deferred watch cannot fetch the public target before scheduling');
    const choice=choices.shift();
    assert.ok(choice);
    calls++;
    const body=JSON.parse(String(init?.body));
    assert.deepEqual(JSON.parse(body.input).recentTurns,[]);
    assert.doesNotMatch(body.input,/PRIVATE_FIXTURE_ONLY/);
    assert.deepEqual(body.tools.map((tool:Data)=>tool.name).sort(),['clarify_request',choice.expected].sort());
    return Response.json({output:[{type:'function_call',name:choice.tool,arguments:JSON.stringify(choice.args)}]});
  };
  const request='Watch https://www.nike.com/gb/w/new-shoes for Nike shoe price drops weekly';
  const count=()=>sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n;
  choices.push({expected:'prepare_public_watch',tool:'confirm_public_watch',args:{}});
  await assert.rejects(ask('owner',request,false,undefined,'current',{deferMemoryJob:true}),/choose one tool/i);
  assert.equal(count(),0);
  choices.push({expected:'prepare_public_watch',tool:'prepare_public_watch',args:{}});
  const prepared=await run('typed-watch-proposal',request);
  assert.equal(prepared.kind,'completed');
  assert.equal(count(),0);
  const original=sqlite.prepare("SELECT id,data FROM records WHERE kind='message' AND json_extract(data,'$.watchProposal') IS NOT NULL").get()!;
  assert.ok(original.id);
  choices.push({expected:'confirm_public_watch',tool:'clarify_request',args:{question:'Start this weekly watch?'}});
  const question=await run('typed-watch-clarify','confirm watch');
  assert.ok(question.kind==='completed');
  assert.equal(question.result.reply.summary,'Start this weekly watch?');
  assert.equal(count(),0);
  const copied=sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.watchProposalMessageId')=?").get(original.id as string);
  assert.deepEqual(JSON.parse(String(copied?.data)).watchProposal,JSON.parse(String(original.data)).watchProposal);
  choices.push({expected:'confirm_public_watch',tool:'confirm_public_watch',args:{}});
  assert.equal((await run('typed-watch-confirm','confirm watch')).kind,'completed');
  assert.equal(count(),1);
  await run('typed-watch-confirm','confirm watch');
  assert.equal(count(),1);
  choices.push({expected:'prepare_public_watch',tool:'clarify_request',args:{question:'Which page should I watch?'}});
  const waiting=await run('typed-watch-needs-link','Watch this page for changes every day');
  assert.equal(waiting.kind,'completed');
  choices.push({expected:'prepare_public_watch',tool:'prepare_public_watch',args:{}});
  const byLink=await run('typed-watch-link','https://www.gov.uk/example');
  assert.ok(byLink.kind==='completed');
  assert.match(byLink.result.reply.followUp??'',/confirm watch/i);
  assert.equal(count(),1,'supplying a requested link only makes a draft');
  assert.equal(calls,6);
});

test('student shopping chat asks for UK size and returns only the verified size-specific merchant handoff', {concurrency:false},async t=>{
  const {run,sqlite}=fixture(t);
  let requests=0;
  globalThis.fetch=async(input,init)=>{
    requests++;
    assert.equal(String(input),'https://swishbasketball.co.uk/api/2026-10/graphql.json');
    assert.match(String(init?.body),/query OronShoes/);
    assert.doesNotMatch(String(init?.body),/mutation|cartCreate|checkout/);
    return Response.json({data:{localization:{country:{isoCode:'GB'}},collection:{handle:'mens-basketball-performance',products:{pageInfo:{hasNextPage:false},nodes:[
      {title:'Nike Giannis Zoom Freak 3 Basketball Shoe',handle:'nike-giannis',onlineStoreUrl:'https://swishbasketball.co.uk/products/nike-giannis',productType:'Footwear - Mens',variants:{nodes:[
        {id:'gid://shopify/ProductVariant/12',selectedOptions:[{name:'UK Shoe Size',value:'9'}],availableForSale:true,currentlyNotInStock:false,price:{amount:'56.50',currencyCode:'GBP'}},
        {id:'gid://shopify/ProductVariant/11',selectedOptions:[{name:'UK Shoe Size',value:'8'}],availableForSale:true,currentlyNotInStock:false,price:{amount:'45.00',currencyCode:'GBP'}},
      ]}},
    ]}}}});
  };
  const initial=await run('retail-initial','Find Nike basketball shoes under £80');
  assert.ok(initial.kind==='completed');assert.match(initial.result.reply.summary,/UK shoe size/);assert.equal(requests,0);
  const found=await run('retail-typed-size','UK 9');
  assert.ok(found.kind==='completed');assert.equal(requests,1);
  assert.equal(found.result.reply.sources[0].url,'https://swishbasketball.co.uk/products/nike-giannis?variant=12');
  assert.match(found.result.reply.sections[0].items[0],/UK 9 · £56.50 GBP/);
  assert.match(found.result.reply.summary,/Delivery cost and arrival are unverified/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind IN ('action','watch')").get()?.n,0);
});

test('normal hotel chat distinguishes a real property handoff and an explicitly chosen dated vendor demonstration',{concurrency:false},async t=>{
  let clock=Date.parse('2026-11-25T16:00:00Z');
  t.mock.method(Date,'now',()=>++clock);
  const {run,sqlite}=fixture(t);
  const real=await run('hotel-real',"Check hotel availability at Premier Inn London King's Cross from 2027-06-03 to 2027-06-05 for 2 adults");
  assert.ok(real.kind==='completed');assert.match(real.result.reply.summary,/remain unverified/);
  assert.match(real.result.reply.sources[0].url,/premierinn.com.*london-kings-cross/);
  const asked=await run('hotel-ask','Check HotelDruid demo availability');
  assert.ok(asked.kind==='completed');assert.match(asked.result.reply.summary,/check-in and check-out dates/);
  const links:string[]=[];
  globalThis.fetch=async(input,init)=>{
    links.push(String(input));assert.equal(String(input),'https://www.hoteldruid.com/demo/dati/availability_tpl.php');
    const chosen={inizioperiodo1:'2027-06-03',fineperiodo1:'2027-06-05',numero_tariffa1:'1',cat0_numpers1:'2',cat1_numpers1:'',cat2_numpers1:'',num_app_tipo_richiesti1:'1'};
    const hidden=(name:string,value:string)=>'<input type="hidden" name="'+name+'" value="'+value+'">';
    if(init?.method==='GET')return new Response('<form id="dates_form" method="post" action="availability_tpl.php#action_anchor">'+Object.entries(chosen).map(([k,v])=>'<select name="'+k+'"><option value="'+v+'">'+(k==='numero_tariffa1'?'2 p.':v)+'</option></select>').join('')+hidden('num_categorie_persone','3')+hidden('numcostiagg1','2')+hidden('num_tipologie','1')+'<input type="submit" name="contr_disp" value="Check availability"></form>',{headers:{'content-type':'text/html'}});
    assert.equal(init?.method,'POST');assert.doesNotMatch(String(init?.body),/name=|email=|book=|reserve=/);
    return new Response('There is not availability anymore in the requested period for type 2 p..'+Object.entries(chosen).map(([k,v])=>hidden(k,v)).join(''),{headers:{'content-type':'text/html'}});
  };
  const result=await run('hotel-dates','2027-06-03 to 2027-06-05 for 2 adults');assert.ok(result.kind==='completed');
  assert.match(result.result.reply.summary,/no demo room/);assert.equal(links.length,2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind IN ('action','watch')").get()?.n,0);
});

test('a private IP or query-bearing URL is rejected without creating a proposal or watch', {concurrency:false}, async t=>{
  const {sqlite,run}=fixture(t);
  const rejected=await run('unsafe-url','Monitor https://127.0.0.1/search?filter=private for new results daily');
  assert.equal(rejected.kind,'completed');
  if(rejected.kind==='completed') assert.equal(rejected.result.reply.followUp,null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='watch'").get()?.n,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE owner='owner' AND kind='source'").get()?.n,0);
});
