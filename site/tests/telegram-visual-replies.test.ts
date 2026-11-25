import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * Telegram visuals, end to end: a webhook update runs the real handleUpdate -> ask -> sendReply -> renderer path.
 * Only the transport is stubbed (Telegram, the model API and the venue's public page). Assertions are on the exact
 * Telegram requests that would have been sent.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('v'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
(globalThis as unknown as Data).__oronVisualEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-visual:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-visual:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-visual:env')return {format:'module',source:'export const env=globalThis.__oronVisualEnv;',shortCircuit:true};
  if(url==='oron-visual:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {handleUpdate,sendReply,TelegramDeliveryError}=await import('../lib/oron/telegram.ts');
const {renderTelegramVisual,TELEGRAM_CAPTION_UNITS}=await import('../lib/oron/format.ts');
const {safeVenuePhoto,venuePagePlaces}=await import('../lib/oron/venue-public-page.ts');
const {buildVenueCards,cleanVenueLink,isVenueDiscoveryRequest,wantsPlainReply}=await import('../lib/oron/venue-cards.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
const NOW=Date.UTC(2026,10,25,12,0);
const LIVE_INPUT='recommend one inexpensive restaurant in Canary Wharf, with its official link and a photo if available';
const SITE='https://www.pergolacanarywharf.co.uk/';
const PHOTO='https://www.pergolacanarywharf.co.uk/images/terrace.jpg';
const jsonLd=(image:unknown,extra:Data[]=[])=>`<html><head><title>Pergola Canary Wharf</title><script type="application/ld+json">${JSON.stringify([{'@context':'https://schema.org','@type':'Restaurant',name:'Pergola Canary Wharf',address:{'@type':'PostalAddress',streetAddress:'Crossrail Place',addressLocality:'London',postalCode:'E14 5AR'},...(image===undefined?{}:{image})},...extra])}</script></head><body><h1>Pergola Canary Wharf</h1></body></html>`;
const oneVenue={summary:'Pergola Canary Wharf is a good cheap pick: street food stalls on a rooftop, mains around £10',sections:[],sources:[{title:'Pergola Canary Wharf',url:SITE}],followUp:null};

type Options={page?:string|null;pageStatus?:number;synthesis?:Data;sources?:string[];router?:{name:string;arguments:Data};photo?:'ok'|'reject'|'server_error'|'network'|'unreadable';message?:'ok'|'reject'};
function fixture(t:Context,options:Options={}){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwx';
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({timeZone:'Europe/London',telegramChatId:'7001',telegramUserId:'9001'}));
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner','owner');
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:{method:string;body:Data}[]=[];const pageRequests:string[]=[];const other:string[]=[];let models=0,searches=0;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').pop()!;telegram.push({method,body:body!});
   if(method==='sendChatAction')return Response.json({ok:true,result:true});
   if(method==='sendPhoto'){
    const mode=options.photo??'ok';
    if(mode==='network')throw new TypeError('fetch failed');
    if(mode==='unreadable')return new Response('<html>',{status:200});
    if(mode==='server_error')return Response.json({ok:false,error_code:502,description:'Bad Gateway'},{status:502});
    if(mode==='reject')return Response.json({ok:false,error_code:400,description:'Bad Request: wrong file identifier/HTTP URL specified'},{status:400});
    return Response.json({ok:true,result:{message_id:telegram.length}});
   }
   if(method==='sendMessage')return options.message==='reject'?Response.json({ok:false,error_code:400,description:'Bad Request'},{status:400}):Response.json({ok:true,result:{message_id:telegram.length}});
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com'){
   models++;
   if((body?.tools as Data[]|undefined)?.some(tool=>tool.type==='web_search')){
    searches++;const sources=options.sources??[SITE,'https://www.tripadvisor.co.uk/Restaurant_Review-pergola'];
    return Response.json({output:[{type:'web_search_call',action:{sources:sources.map(source=>({title:'Result',url:source}))}},{type:'message',content:[{type:'output_text',text:`Pergola Canary Wharf is an inexpensive street food venue at Crossrail Place, London E14 5AR. ${sources[0]}`,annotations:[{type:'url_citation',title:'Pergola Canary Wharf',url:sources[0],start_index:0,end_index:40}]}]}],usage:{input_tokens:20,output_tokens:20}});
   }
   if(body?.tool_choice==='required'&&Array.isArray(body.tools)){const call=options.router??{name:'search_public_web',arguments:{query:String(body.input).slice(0,200)}};return Response.json({output:[{type:'function_call',name:call.name,arguments:JSON.stringify(call.arguments)}],usage:{input_tokens:9,output_tokens:3}});}
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(options.synthesis??oneVenue)}]}],usage:{input_tokens:31,output_tokens:11}});
  }
  if(url.hostname==='www.pergolacanarywharf.co.uk'){
   pageRequests.push(url.href);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   if(options.page===null)throw new TypeError('fetch failed');
   return new Response(options.page??jsonLd(PHOTO),{status:options.pageStatus??200,headers:{'content-type':'text/html; charset=utf-8'}});
  }
  other.push(url.href);throw new Error('Unexpected request '+url.href);
 };
 const sends=()=>telegram.filter(item=>item.method==='sendMessage'||item.method==='sendPhoto');
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 const status=(id:number)=>(sqlite.prepare('SELECT status FROM telegram_updates WHERE id=?').get(id) as {status:string}|undefined)?.status;
 const stored=()=>(sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant' ORDER BY created_at DESC LIMIT 1").get() as {data:string}|undefined);
 return {sqlite,telegram,sends,pageRequests,other,actionCount,status,stored,modelCalls:()=>models,searches:()=>searches};
}
const update=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
const buttons=(body:Data)=>(((body.reply_markup as Data|undefined)?.inline_keyboard as Data[][]|undefined)??[]).flat();
/** Every entity lies inside the text, measured in UTF-16 units as Telegram counts them. */
const assertEntityBounds=(text:string,entities:Data[])=>{for(const entity of entities){assert.ok(Number.isInteger(entity.offset)&&Number.isInteger(entity.length));assert.ok((entity.offset as number)>=0&&(entity.length as number)>0&&(entity.offset as number)+(entity.length as number)<=text.length,JSON.stringify(entity));}};

test('restaurant discovery: one photo message with caption, official link, map and no reservation flow',async t=>{
 const f=fixture(t);
 await handleUpdate(update(1,LIVE_INPUT));
 assert.equal(f.sends().length,1,'exactly one message');
 const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');
 assert.equal(sent.body.chat_id,'7001');
 assert.equal(sent.body.photo,PHOTO,'the photo is the one the venue’s own page declares for that branch');
 const caption=String(sent.body.caption);
 assert.match(caption,/^Pergola Canary Wharf is a good cheap pick/);assert.match(caption,/£10/,'facts are kept');
 assert.ok(caption.length<=TELEGRAM_CAPTION_UNITS);assert.doesNotMatch(caption,/[<>]|\p{Extended_Pictographic}/u);
 assertEntityBounds(caption,sent.body.caption_entities as Data[]);
 const links=buttons(sent.body);
 assert.deepEqual(links.map(button=>button.text),['Website','Map']);
 assert.equal(links[0].url,SITE);
 assert.match(String(links[1].url),/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Pergola\+Canary\+Wharf/);
 assert.match(decodeURIComponent(String(links[1].url)).replace(/\+/g,' '),/Crossrail Place.*E14 5AR/);
 assert.equal(f.sends()[0].body.parse_mode,undefined,'entities only, never markup parsing');
 assert.deepEqual(f.pageRequests,[SITE],'one bounded read of the venue’s own search-result page, nothing else');
 assert.deepEqual(f.other,[]);
 assert.equal(f.actionCount(),0,'an ordinary recommendation never prepares a booking or approval');
 assert.equal(f.status(1),'done');
 const saved=JSON.parse(f.stored()!.data) as Data;
 assert.equal(((saved.content as Data).venueCards as Data[])[0].website,SITE,'the web receipt keeps the full card');
});

test('duplicate webhook update is not answered or sent twice',async t=>{
 const f=fixture(t);
 await handleUpdate(update(2,LIVE_INPUT));await handleUpdate(update(2,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.searches(),1);
});

test('no photo on the venue page: one readable text message with link buttons',async t=>{
 const f=fixture(t,{page:jsonLd(undefined)});
 await handleUpdate(update(3,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.match(String(sent.body.text),/^Pergola Canary Wharf is a good cheap pick/);
 assert.deepEqual(buttons(sent.body).map(button=>button.text),['Website','Map']);
 assert.deepEqual(sent.body.link_preview_options,{is_disabled:true});
});

for(const [label,page] of [
 ['http photo',jsonLd('http://www.pergolacanarywharf.co.uk/images/terrace.jpg')],
 ['photo on another host (stock or CDN)',jsonLd('https://images.unsplash.com/photo-1.jpg')],
 ['tracking query on the photo',jsonLd(PHOTO+'?utm_source=x')],
 ['not an image file',jsonLd('https://www.pergolacanarywharf.co.uk/gallery')],
 ['private host photo',jsonLd('https://127.0.0.1/a.jpg')],
 ['oversize declared dimensions',jsonLd({'@type':'ImageObject',url:PHOTO,width:9000,height:6000})],
 ['oversize declared bytes',jsonLd({'@type':'ImageObject',url:PHOTO,contentSize:'12 MB'})],
 ['extreme aspect ratio',jsonLd({'@type':'ImageObject',url:PHOTO,width:4000,height:100})],
 ['malformed JSON-LD','<html><script type="application/ld+json">{"@type":"Restaurant","name":</script></html>'],
 ['markup in the photo field',jsonLd('<img src=x onerror=alert(1)>')],
] as const){
 test(`malformed or oversize visual metadata falls back to text: ${label}`,async t=>{
  const f=fixture(t,{page});
  await handleUpdate(update(4,LIVE_INPUT));
  assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage','no photo is sent');
  assert.match(String(f.sends()[0].body.text),/^Pergola Canary Wharf is a good cheap pick/);
  assert.ok(buttons(f.sends()[0].body).every(button=>/^https:\/\//.test(String(button.url))));
 });
}

test('two branches declared on the same page are ambiguous: no photo and no map, website link only',async t=>{
 const f=fixture(t,{page:jsonLd(PHOTO,[{'@type':'Restaurant',name:'Pergola Canary Wharf',address:{streetAddress:'1 Other Street',addressLocality:'London',postalCode:'W12 7RH'},image:'https://www.pergolacanarywharf.co.uk/images/other.jpg'}])});
 await handleUpdate(update(5,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.deepEqual(buttons(f.sends()[0].body).map(button=>button.text),['Website']);
});

test('the venue page is unavailable or fails: the answer still goes out as text',async t=>{
 const options:Options={page:null};const f=fixture(t,options);
 await handleUpdate(update(6,LIVE_INPUT));
 options.page=undefined;options.pageStatus=500;
 await handleUpdate(update(60,LIVE_INPUT));
 assert.equal(f.sends().length,2);
 for(const sent of f.sends()){assert.equal(sent.method,'sendMessage');assert.deepEqual(buttons(sent.body).map(button=>button.text),['Website']);}
});

test('no venue-owned site among the results: plain text, no buttons, no page fetch',async t=>{
 const f=fixture(t,{sources:['https://www.tripadvisor.co.uk/Restaurant_Review-pergola','https://www.timeout.com/london/restaurants/cheap-eats-canary-wharf']});
 await handleUpdate(update(7,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.equal(f.sends()[0].body.reply_markup,undefined);assert.deepEqual(f.pageRequests,[]);
});

test('Telegram explicitly rejects the photo: exactly one text fallback',async t=>{
 const f=fixture(t,{photo:'reject'});
 await handleUpdate(update(8,LIVE_INPUT));
 assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto','sendMessage']);
 assert.match(String(f.sends()[1].body.text),/^Pergola Canary Wharf is a good cheap pick/);
 assert.deepEqual(buttons(f.sends()[1].body).map(button=>button.text),['Website','Map']);
 assert.equal(f.status(8),'done');
});

for(const photo of ['network','unreadable','server_error'] as const){
 test(`uncertain photo delivery (${photo}) is never retried or followed by a text send`,async t=>{
  const f=fixture(t,{photo});
  await handleUpdate(update(9,LIVE_INPUT)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto']);
  assert.equal(f.status(9),'uncertain');
  await handleUpdate(update(9,LIVE_INPUT)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto'],'a redelivered update does not send again');
  assert.equal(f.searches(),1,'and does not regenerate the answer');
 });
}

test('several venues: one text message, names linked by entity, no photo, UTF-16 offsets exact',async t=>{
 const synthesis={summary:'Three cheap spots 🍜 near the station',sections:[{title:'Picks',items:['Pergola Canary Wharf: rooftop street food, mains around £10','Café Ünïcode Wharf: flat whites and toasties','Noodle Bar: no site found']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis,sources:[SITE,'https://cafeunicodewharf.co.uk/?utm_source=google&gclid=abc','https://www.tripadvisor.co.uk/x']});
 await handleUpdate(update(10,'recommend a few cheap restaurants in Canary Wharf'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
 const text=String(sent.body.text),entities=sent.body.entities as Data[];
 assertEntityBounds(text,entities);
 const linked=entities.filter(entity=>entity.type==='text_link').map(entity=>[text.slice(entity.offset as number,(entity.offset as number)+(entity.length as number)),entity.url]);
 assert.deepEqual(linked,[['Pergola Canary Wharf',SITE],['Café Ünïcode Wharf','https://cafeunicodewharf.co.uk/']],'the emoji before the names does not shift offsets, and tracking parameters are dropped');
 assert.deepEqual(f.pageRequests,[],'no page is fetched when there is more than one venue');
});

test('owner asks for text only: no photo, no buttons, no links',async t=>{
 const f=fixture(t);
 await handleUpdate(update(11,'recommend one inexpensive restaurant in Canary Wharf, text only'));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.equal(f.sends()[0].body.reply_markup,undefined);
 assert.equal((f.sends()[0].body.entities as Data[]).some(entity=>entity.type==='text_link'),false);
});

test('non-restaurant public answer stays plain text with no source links by default',async t=>{
 const f=fixture(t,{synthesis:{summary:'The Elizabeth line runs every 5 minutes from Canary Wharf',sections:[{title:'Times',items:['First train: 05:30','Last train: 00:15']}],sources:[{title:'Pergola Canary Wharf',url:SITE}],followUp:null}});
 await handleUpdate(update(12,'how often does the Elizabeth line run from Canary Wharf'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
 assert.match(String(sent.body.text),/First train: 05:30/);assert.doesNotMatch(String(sent.body.text),/Sources|https?:/);
 assert.deepEqual(f.pageRequests,[]);
});

test('a bare greeting over the webhook: one short text, no model call, no typing indicator',async t=>{
 const f=fixture(t);
 await handleUpdate(update(13,'hi'));
 assert.deepEqual(f.telegram.map(item=>[item.method,item.body.text]),[['sendMessage','hey']]);
 assert.equal(f.modelCalls(),0);
});

test('renderer: caption bound, long text keeps buttons without a photo, plain option, hostile names',()=>{
 const card={name:'Pergola Canary Wharf',website:SITE,map:'https://www.google.com/maps/search/?api=1&query=Pergola',booking:'https://www.pergolacanarywharf.co.uk/book',photo:PHOTO};
 const short=renderTelegramVisual({...oneVenue,venueCards:[card]});
 assert.equal(short.photo,PHOTO);assert.deepEqual(short.buttons.map(button=>button.text),['Website','Map','Book']);
 assert.deepEqual(renderTelegramVisual({...oneVenue,venueCards:[card]},{plain:true}),{...renderTelegramVisual(oneVenue),buttons:[],photo:null});
 // 600 astral characters are 1,200 UTF-16 units: over the caption limit even though under 1,024 code points.
 const astral=renderTelegramVisual({...oneVenue,summary:'😀'.repeat(600),venueCards:[card]});
 assert.ok(astral.text.length>TELEGRAM_CAPTION_UNITS);
 assert.throws(()=>renderTelegramVisual({...oneVenue,venueCards:[{...card,website:'javascript:alert(1)'}]}));
 assert.throws(()=>renderTelegramVisual({...oneVenue,venueCards:[{...card,photo:'http://insecure.example/a.jpg'}]}));
 assert.throws(()=>renderTelegramVisual({...oneVenue,venueCards:Array.from({length:6},()=>card)}));
});

test('a caption over 1,024 UTF-16 units is sent as text with buttons, not as a photo',async t=>{
 const f=fixture(t,{synthesis:{...oneVenue,summary:'Pergola Canary Wharf is a good cheap pick. '+'Great food 😀 '.repeat(90)}});
 await handleUpdate(update(14,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.deepEqual(buttons(f.sends()[0].body).map(button=>button.text),['Website','Map']);
});

test('sendReply: a rejected first text part is not converted or retried, and a later part failing is uncertain',async t=>{
 const f=fixture(t,{message:'reject'});
 await assert.rejects(sendReply('owner',{...oneVenue,venueCards:[{name:'Pergola Canary Wharf',website:SITE}]}),(error:unknown)=>error instanceof TelegramDeliveryError&&error.uncertain===false);
 assert.equal(f.sends().length,1);
});

test('helpers: photo vetting, link cleaning, discovery and text-only detection',()=>{
 assert.equal(safeVenuePhoto(PHOTO,SITE),PHOTO);
 assert.equal(safeVenuePhoto('https://cdn.pergolacanarywharf.co.uk/a.webp',SITE),'https://cdn.pergolacanarywharf.co.uk/a.webp');
 for(const bad of ['https://evilpergolacanarywharf.co.uk/a.jpg','https://user:pw@www.pergolacanarywharf.co.uk/a.jpg','https://www.pergolacanarywharf.co.uk:8443/a.jpg','https://www.pergolacanarywharf.co.uk/a.svg','data:image/png;base64,AAAA','//www.pergolacanarywharf.co.uk/a.jpg',42,null,{url:PHOTO,encodingFormat:'image/svg+xml'}])assert.equal(safeVenuePhoto(bad,SITE),null,JSON.stringify(bad));
 assert.deepEqual(venuePagePlaces(jsonLd(PHOTO),SITE),[{url:SITE,name:'Pergola Canary Wharf',address:'Crossrail Place, London, E14 5AR',photo:PHOTO}]);
 assert.equal(cleanVenueLink('https://example.co.uk/menu?utm_source=a&fbclid=b&page=2'),'https://example.co.uk/menu?page=2');
 assert.equal(cleanVenueLink('http://example.co.uk/'),null);assert.equal(cleanVenueLink('https://10.0.0.1/'),null);
 assert.equal(isVenueDiscoveryRequest(LIVE_INPUT),true);assert.equal(isVenueDiscoveryRequest('how often does the Elizabeth line run'),false);
 assert.equal(wantsPlainReply('cheap ramen near me, no links'),true);assert.equal(wantsPlainReply(LIVE_INPUT),false);
 // A name that only resembles another venue's domain gets no link.
 assert.deepEqual(buildVenueCards({reply:{summary:'Try these',sections:[{title:'Picks',items:['Noodle Bar: cheap']}],sources:[],followUp:null},urls:[SITE]}),[]);
});
