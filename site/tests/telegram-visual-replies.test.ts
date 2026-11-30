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
const environment:Data={/* These cover the photo/text path, which stays as the opt-out and the fallback; rich replies have their own file. */TELEGRAM_RICH_REPLIES:'off',OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('v'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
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
const {normalizeAssistantReply,normalizeModelReply,renderTelegramReply,renderTelegramVisual,TELEGRAM_CAPTION_UNITS}=await import('../lib/oron/format.ts');
const {safeVenuePhoto,venuePagePlaces}=await import('../lib/oron/venue-public-page.ts');
const {buildVenueCards,cleanVenueLink,isVenueDiscoveryRequest,visualPreference,wantsPlainReply}=await import('../lib/oron/venue-cards.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
const NOW=Date.UTC(2026,10,25,12,0);
const LIVE_INPUT='recommend one inexpensive restaurant in Canary Wharf, with its official link and a photo if available';
const SITE='https://www.pergolacanarywharf.co.uk/';
const PHOTO='https://www.pergolacanarywharf.co.uk/images/terrace.jpg';
const jsonLd=(image:unknown,extra:Data[]=[])=>`<html><head><title>Pergola Canary Wharf</title><script type="application/ld+json">${JSON.stringify([{'@context':'https://schema.org','@type':'Restaurant',name:'Pergola Canary Wharf',address:{'@type':'PostalAddress',streetAddress:'Crossrail Place',addressLocality:'London',postalCode:'E14 5AR'},...(image===undefined?{}:{image})},...extra])}</script></head><body><h1>Pergola Canary Wharf</h1></body></html>`;
const oneVenue={summary:'Pergola Canary Wharf is a good cheap pick: street food stalls on a rooftop, mains around £10',sections:[],sources:[{title:'Pergola Canary Wharf',url:SITE}],followUp:null};

type Options={searchDelayMs?:number;typingFails?:boolean;page?:string|null;pageStatus?:number;pages?:Record<string,string>;synthesis?:Data;sources?:string[];titles?:Record<string,string>;router?:{name:string;arguments:Data};photo?:'ok'|'reject'|'server_error'|'network'|'unreadable'|Response|(()=>Response);message?:'ok'|'reject'|(()=>Response)};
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
   if(method==='sendChatAction'){if(options.typingFails)throw new TypeError('fetch failed');return Response.json({ok:true,result:true});}
   if(method==='sendPhoto'){
    const mode=options.photo??'ok';
    if(typeof mode==='function')return mode();
    if(mode instanceof Response)return mode.clone();
    if(mode==='network')throw new TypeError('fetch failed');
    if(mode==='unreadable')return new Response('<html>',{status:200});
    if(mode==='server_error')return Response.json({ok:false,error_code:502,description:'Bad Gateway'},{status:502});
    if(mode==='reject')return Response.json({ok:false,error_code:400,description:'Bad Request: wrong file identifier/HTTP URL specified'},{status:400});
    return Response.json({ok:true,result:{message_id:telegram.length}});
   }
   if(method==='sendMessage'&&typeof options.message==='function')return options.message();
   if(method==='sendMessage')return options.message==='reject'?Response.json({ok:false,error_code:400,description:'Bad Request'},{status:400}):Response.json({ok:true,result:{message_id:telegram.length}});
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com'){
   models++;
   if((body?.tools as Data[]|undefined)?.some(tool=>tool.type==='web_search')){
    searches++;if(options.searchDelayMs)await new Promise(resolve=>setTimeout(resolve,options.searchDelayMs));const sources=options.sources??[SITE,'https://www.tripadvisor.co.uk/Restaurant_Review-pergola'];
    return Response.json({output:[{type:'web_search_call',action:{sources:sources.map(source=>({title:'Result',url:source}))}},{type:'message',content:[{type:'output_text',text:`Pergola Canary Wharf is an inexpensive street food venue at Crossrail Place, London E14 5AR. ${sources[0]}`,annotations:sources.map(source=>({type:'url_citation',title:options.titles?.[source]??(source===SITE?'Pergola Canary Wharf':'Result'),url:source,start_index:0,end_index:40}))}]}],usage:{input_tokens:20,output_tokens:20}});
   }
   if(body?.tool_choice==='required'&&Array.isArray(body.tools)){const call=options.router??{name:'search_public_web',arguments:{query:String(body.input).slice(0,200)}};return Response.json({output:[{type:'function_call',name:call.name,arguments:JSON.stringify(call.arguments)}],usage:{input_tokens:9,output_tokens:3}});}
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(options.synthesis??oneVenue)}]}],usage:{input_tokens:31,output_tokens:11}});
  }
  if(options.pages&&Object.keys(options.pages).some(page=>new URL(page).hostname===url.hostname)){
   pageRequests.push(url.href);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   const html=options.pages[url.href];
   return html===undefined?new Response('not found',{status:404,headers:{'content-type':'text/html'}}):new Response(html,{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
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
const links=(text:string,entities:Data[])=>entities.filter(entity=>entity.type==='text_link').map(entity=>[text.slice(entity.offset as number,(entity.offset as number)+(entity.length as number)),entity.url]);
const buttons=(body:Data)=>(((body.reply_markup as Data|undefined)?.inline_keyboard as Data[][]|undefined)??[]).flat();
/** Every entity lies inside the text, measured in UTF-16 units as Telegram counts them. */
const assertEntityBounds=(text:string,entities:Data[])=>{for(const entity of entities){assert.ok(Number.isInteger(entity.offset)&&Number.isInteger(entity.length));assert.ok((entity.offset as number)>=0&&(entity.length as number)>0&&(entity.offset as number)+(entity.length as number)<=text.length,JSON.stringify(entity));}};

const place=(name:string,street:string,postcode:string,image?:unknown)=>({'@context':'https://schema.org','@type':'Restaurant',name,address:{'@type':'PostalAddress',streetAddress:street,addressLocality:'London',postalCode:postcode},...(image===undefined?{}:{image})});
const ld=(...nodes:unknown[])=>`<html><head><script type="application/ld+json">${JSON.stringify(nodes)}</script></head><body></body></html>`;

test('restaurant discovery: one photo message with caption, the name linked to the official site, a map button and no reservation flow',async t=>{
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
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]).filter(([label])=>label==='Pergola Canary Wharf'),[['Pergola Canary Wharf',SITE]],'the official link sits on the name');
 const row=buttons(sent.body);
 assert.deepEqual(row.map(button=>button.text),['Map']);
 assert.match(String(row[0].url),/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Pergola\+Canary\+Wharf/);
 assert.match(decodeURIComponent(String(row[0].url)).replace(/\+/g,' '),/Crossrail Place.*E14 5AR/);
 assert.equal(sent.body.parse_mode,undefined,'entities only, never markup parsing');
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

test('no photo on the venue page: one readable text message with the name linked and a map button',async t=>{
 const f=fixture(t,{page:jsonLd(undefined)});
 await handleUpdate(update(3,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.match(String(sent.body.text),/^Pergola Canary Wharf is a good cheap pick/);
 assert.deepEqual(buttons(sent.body).map(button=>button.text),['Map']);
 assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[])[0],['Pergola Canary Wharf',SITE]);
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
  assert.ok(buttons(f.sends()[0].body).every(button=>/^https:\/\/www\.google\.com\/maps\//.test(String(button.url))));
 });
}

test('two addresses declared for the venue on one page are ambiguous: no photo and no map, name link only',async t=>{
 const f=fixture(t,{page:jsonLd(PHOTO,[{'@type':'Restaurant',name:'Pergola Canary Wharf',address:{streetAddress:'1 Other Street',addressLocality:'London',postalCode:'W12 7RH'},image:'https://www.pergolacanarywharf.co.uk/images/other.jpg'}])});
 await handleUpdate(update(5,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.equal(f.sends()[0].body.reply_markup,undefined);
 assert.deepEqual(links(String(f.sends()[0].body.text),f.sends()[0].body.entities as Data[]),[['Pergola Canary Wharf',SITE]]);
});

test('the venue page is unavailable or fails: the answer still goes out as text with the name linked',async t=>{
 const options:Options={page:null};const f=fixture(t,options);
 await handleUpdate(update(6,LIVE_INPUT));
 options.page=undefined;options.pageStatus=500;
 await handleUpdate(update(60,LIVE_INPUT));
 assert.equal(f.sends().length,2);
 for(const sent of f.sends()){assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[['Pergola Canary Wharf',SITE]]);}
});

test('no venue-owned site among the results: plain text, no links, no buttons, no page fetch',async t=>{
 const f=fixture(t,{sources:['https://www.tripadvisor.co.uk/Restaurant_Review-pergola','https://www.timeout.com/london/restaurants/cheap-eats-canary-wharf','https://canarywharf.com/eating-drinking/']});
 await handleUpdate(update(7,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.equal(f.sends()[0].body.reply_markup,undefined);assert.deepEqual(f.pageRequests,[]);
 assert.deepEqual(links(String(f.sends()[0].body.text),f.sends()[0].body.entities as Data[]),[],'the area the owner typed is not linked to the estate site, and a guide is not a venue');
});

/* ---------- Chains: branch page vs home page vs other branches, names mid-sentence ---------- */
const MARUGAME_HOME='https://www.marugame.co.uk/';
const MARUGAME_CW='https://www.marugame.co.uk/restaurants/canary-wharf';
const MARUGAME_OTHER='https://www.marugame.co.uk/restaurants/liverpool-street';
const MARUGAME_PHOTO='https://www.marugame.co.uk/media/canary-wharf-front.jpg';
const liveShape={summary:'For cheaper eats around Canary Wharf, Marugame Udon looks like the best bet: big bowls of udon from about £6 and quick counter service',sections:[],sources:[],followUp:null};
const marugamePages={
 [MARUGAME_HOME]:ld(place('Marugame Udon','1 Head Office Road','EC1A 1AA','https://www.marugame.co.uk/media/brand-hero.jpg')),
 [MARUGAME_CW]:ld(place('Marugame Udon Canary Wharf','Unit 5, Cabot Place','E14 4QT',MARUGAME_PHOTO)),
 [MARUGAME_OTHER]:ld(place('Marugame Udon Liverpool Street','114 Middlesex Street','E1 7HY','https://www.marugame.co.uk/media/liverpool-street.jpg')),
};
const marugameTitles={[MARUGAME_HOME]:'Marugame Udon | Japanese udon and tempura',[MARUGAME_CW]:'Marugame Udon Canary Wharf | Restaurants',[MARUGAME_OTHER]:'Marugame Udon Liverpool Street | Restaurants'};

test('chain, name mid-sentence: the evidence branch page is linked, read and used for photo and map; home and other branches are not',async t=>{
 const f=fixture(t,{synthesis:liveShape,sources:[MARUGAME_OTHER,MARUGAME_HOME,MARUGAME_CW+'?utm_source=google','https://www.timeout.com/london/restaurants/cheap-eats'],titles:{...marugameTitles,[MARUGAME_CW+'?utm_source=google']:marugameTitles[MARUGAME_CW]},pages:marugamePages});
 await handleUpdate(update(20,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,MARUGAME_PHOTO);
 const caption=String(sent.body.caption);assert.equal(caption,liveShape.summary,'the reply text is unchanged');
 assertEntityBounds(caption,sent.body.caption_entities as Data[]);
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]),[['Marugame Udon',MARUGAME_CW]],'the name is linked where it stands, to the branch page, without tracking');
 assert.deepEqual(buttons(sent.body).map(button=>button.text),['Map'],'a branch page is never labelled Book');
 assert.match(decodeURIComponent(String(buttons(sent.body)[0].url)).replace(/\+/g,' '),/Marugame Udon Canary Wharf, Unit 5, Cabot Place, London, E14 4QT/);
 assert.deepEqual(f.pageRequests,[MARUGAME_CW],'only the recommended branch page is read');
});

test('chain with only the home page and another branch in the results: home link, no page read, no photo or map',async t=>{
 const f=fixture(t,{synthesis:liveShape,sources:[MARUGAME_OTHER,MARUGAME_HOME],titles:marugameTitles,pages:marugamePages});
 await handleUpdate(update(21,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
 assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[['Marugame Udon',MARUGAME_HOME]]);
 assert.deepEqual(f.pageRequests,[],'neither the head-office home page nor the wrong branch is read for a photo');
});

test('chain with two matching branch pages is ambiguous: home link only',()=>{
 const reply={...liveShape,summary:'Marugame Udon has two Canary Wharf sites, the Jubilee one is quieter'};
 const built=buildVenueCards({reply,message:LIVE_INPUT,evidence:{urls:[MARUGAME_CW,'https://www.marugame.co.uk/restaurants/jubilee',MARUGAME_HOME],citations:[]}});
 assert.deepEqual({cards:built.cards,readUrl:built.readUrl},{cards:[{name:'Marugame',website:MARUGAME_HOME}],readUrl:null});
});

test('"Try Dishoom" and other sentence shapes: the venue name is found without leading-capital assumptions',()=>{
 const evidence={urls:['https://www.dishoom.com/canary-wharf/','https://www.dishoom.com/'],citations:[{title:'Dishoom Canary Wharf | Bombay comfort food',url:'https://www.dishoom.com/canary-wharf/'}]};
 for(const summary of ['Try Dishoom Canary Wharf, the bacon naan is about £8','try Dishoom: bacon naan from about £8','If you want something cheap, I’d go for Dishoom','Best bet is probably Dishoom (the Canary Wharf one)']){
  const {cards,readUrl}=buildVenueCards({reply:{summary,sections:[],sources:[],followUp:null},message:LIVE_INPUT,evidence});
  assert.equal(cards.length,1,summary);assert.match(cards[0].name,/^Dishoom/);assert.ok(summary.includes(cards[0].name));
  assert.equal(cards[0].website,'https://www.dishoom.com/canary-wharf/',summary);assert.equal(readUrl,'https://www.dishoom.com/canary-wharf/');
  assert.equal(cards[0].booking,undefined,'a branch page is not a booking link');
 }
 // Lower-case mentions and words that merely contain the brand are not names.
 for(const summary of ['The dishoom-style naan at the market is cheap','Dishoomish curries at a market stall'])assert.deepEqual(buildVenueCards({reply:{summary,sections:[],sources:[],followUp:null},message:LIVE_INPUT,evidence}).cards,[],summary);
 // A real booking page is the only thing labelled Book.
 const booked=buildVenueCards({reply:{summary:'Try Dishoom',sections:[],sources:[],followUp:null},message:LIVE_INPUT,evidence:{urls:['https://www.dishoom.com/canary-wharf/','https://www.dishoom.com/reservations/']}});
 assert.equal(booked.cards[0].booking,'https://www.dishoom.com/reservations/');
 assert.deepEqual(renderTelegramVisual({summary:'Try Dishoom',sections:[],sources:[],followUp:null,venueCards:booked.cards}).buttons,[{text:'Book',url:'https://www.dishoom.com/reservations/'}]);
});

test('one of three recommendations verifies: the supported name is linked in place, with no photo and no buttons',async t=>{
 const synthesis={summary:'Three cheap options near Canary Wharf',sections:[{title:'Picks',items:['Wahaca: tacos from £6','Marugame Udon: udon from about £6','Franco Manca: sourdough pizza from £8']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis,sources:[MARUGAME_CW,'https://www.timeout.com/london/restaurants/cheap-eats'],titles:marugameTitles,pages:marugamePages});
 await handleUpdate(update(22,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage','a shortlist is never sent as one venue’s photo');
 assert.equal(sent.body.reply_markup,undefined,'no unnamed buttons');
 const text=String(sent.body.text);assertEntityBounds(text,sent.body.entities as Data[]);
 assert.deepEqual(links(text,sent.body.entities as Data[]),[['Marugame Udon',MARUGAME_CW]]);
 for(const fact of ['Wahaca: tacos from £6','Marugame Udon: udon from about £6','Franco Manca: sourdough pizza from £8'])assert.ok(text.includes(fact));
 // The supported venue's own branch page is read once for the rich reply; this path still shows no photo or buttons.
 assert.deepEqual(f.pageRequests,[MARUGAME_CW]);
});

test('model output cannot carry venue cards: a forged card is dropped before storage and transport',async t=>{
 const forged={...oneVenue,summary:'Here is a place',venueCards:[{name:'place',website:'https://attacker.example/',photo:'https://attacker.example/x.jpg'}]};
 assert.equal(normalizeModelReply(forged).venueCards,undefined);
 assert.equal(normalizeModelReply(JSON.stringify(forged)).venueCards,undefined);
 const f=fixture(t,{synthesis:forged,sources:['https://www.timeout.com/london/restaurants/cheap-eats']});
 await handleUpdate(update(23,LIVE_INPUT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[]);
 assert.doesNotMatch(JSON.stringify(f.telegram),/attacker/);
 assert.equal(((JSON.parse(f.stored()!.data) as Data).content as Data).venueCards,undefined);
 // Stored cards are still bounded: a photo must be an image on the card's own website, a map must be a map search link.
 for(const card of [{name:'Pergola',website:SITE,photo:'https://cdn.example.net/a.jpg'},{name:'Pergola',website:SITE,photo:SITE+'a.jpg?x=1'},{name:'Pergola',website:SITE,photo:SITE+'a.svg'},{name:'Pergola',website:SITE,map:'https://evil.example/maps'},{name:'Pergola',photo:PHOTO,map:'https://www.google.com/maps/search/?api=1&query=x'},{name:'Pergola',website:'http://insecure.example/'},{name:'Pergola',website:'javascript:alert(1)'}])assert.throws(()=>normalizeAssistantReply({...oneVenue,venueCards:[card]}),JSON.stringify(card));
});

/* ---------- Delivery: fallback only after a definite rejection ---------- */
for(const [label,photo] of [['HTTP 400','reject'],['HTTP 200 body with ok:false and a 4xx error_code',()=>Response.json({ok:false,error_code:400,description:'Bad Request'})]] as [string,Options['photo']][])test(`Telegram explicitly rejects the photo (${label}): exactly one text fallback`,async t=>{
 const f=fixture(t,{photo});
 await handleUpdate(update(8,LIVE_INPUT));
 assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto','sendMessage']);
 assert.match(String(f.sends()[1].body.text),/^Pergola Canary Wharf is a good cheap pick/);
 assert.deepEqual(buttons(f.sends()[1].body).map(button=>button.text),['Map']);
 assert.equal(f.status(8),'done');
});

const UNCERTAIN:[string,Options['photo']][]=[
 ['network failure','network'],['unreadable body','unreadable'],['HTTP 502 with ok:false','server_error'],
 ['HTTP 200 with {}',()=>Response.json({})],
 ['HTTP 200 with a result but no ok',()=>Response.json({result:{message_id:5}})],
 ['HTTP 400 with a 5xx error_code',()=>Response.json({ok:false,error_code:502,description:'Bad Gateway'},{status:400})],
 ['HTTP 400 with valid JSON missing ok',()=>Response.json({error_code:400,description:'Bad Request'},{status:400})],
 ['HTTP 500 with a 4xx error_code',()=>Response.json({ok:false,error_code:400},{status:500})],
 ['HTTP 400 with a JSON array',()=>Response.json([],{status:400})],
 ['HTTP 400 with JSON null',()=>Response.json(null,{status:400})],
];
for(const [label,photo] of UNCERTAIN){
 test(`uncertain photo delivery (${label}) is never retried or followed by a text send`,async t=>{
  const f=fixture(t,{photo});
  await handleUpdate(update(9,LIVE_INPUT)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto']);
  assert.equal(f.status(9),'uncertain');
  await handleUpdate(update(9,LIVE_INPUT)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto'],'a redelivered update does not send again');
  assert.equal(f.searches(),1,'and does not regenerate the answer');
 });
}

test('text delivery: only ok:false with a 4xx is a definite rejection; a parseable non-answer is uncertain',async t=>{
 const options:Options={message:'reject'};const f=fixture(t,options);
 const card={...oneVenue,venueCards:[{name:'Pergola Canary Wharf',website:SITE}]};
 await assert.rejects(sendReply('owner',card),(error:unknown)=>error instanceof TelegramDeliveryError&&error.uncertain===false);
 for(const response of [()=>Response.json({}),()=>Response.json({result:{message_id:1}}),()=>Response.json({ok:false,error_code:500},{status:400}),()=>Response.json({description:'Bad Request'},{status:400}),()=>Response.json({ok:false,error_code:429},{status:502})]){
  options.message=response;
  await assert.rejects(sendReply('owner',card),(error:unknown)=>error instanceof TelegramDeliveryError&&error.uncertain===true);
 }
 assert.equal(f.sends().length,6,'one request each, never a second attempt');
});

/* ---------- Layout and opt-outs ---------- */
test('several venues: one text message, names linked by entity, no photo, UTF-16 offsets exact',async t=>{
 const synthesis={summary:'Three cheap spots 🍜 near the station',sections:[{title:'Picks',items:['Pergola Canary Wharf: rooftop street food, mains around £10','Café Ünïcode Wharf: flat whites and toasties','Noodle Bar: no site found']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis,sources:[SITE,'https://cafeunicodewharf.co.uk/?utm_source=google&gclid=abc','https://www.tripadvisor.co.uk/x']});
 await handleUpdate(update(10,'recommend a few cheap restaurants in Canary Wharf'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
 const text=String(sent.body.text),entities=sent.body.entities as Data[];
 assertEntityBounds(text,entities);
 assert.deepEqual(links(text,entities),[['Pergola Canary Wharf',SITE],['Café Ünïcode Wharf','https://cafeunicodewharf.co.uk/']],'the emoji before the names does not shift offsets, and tracking parameters are dropped');
 assert.ok(f.pageRequests.length>=1&&f.pageRequests.length<=3&&new Set(f.pageRequests).size===f.pageRequests.length,'a shortlist reads each supported venue page at most once, three pages at most');
});

for(const [label,message] of [['text only','recommend one inexpensive restaurant in Canary Wharf, text only'],['no links','recommend one inexpensive restaurant in Canary Wharf, no links please'],['without sources','recommend one inexpensive restaurant in Canary Wharf without sources or photos']]){
 test(`owner opts out (${label}): no photo, no buttons, no name link and no Sources footer`,async t=>{
  const f=fixture(t);
  await handleUpdate(update(11,message));
  assert.equal(f.sends().length,1);const sent=f.sends()[0];
  assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
  assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[]);
  assert.doesNotMatch(String(sent.body.text),/Sources|https?:/);
  assert.match(String(sent.body.text),/^Pergola Canary Wharf is a good cheap pick/);
 });
}

test('owner asks for links on a non-venue answer: the Sources footer is still sent as linked labels',async t=>{
 const f=fixture(t,{synthesis:{summary:'The Elizabeth line runs every 5 minutes from Canary Wharf',sections:[],sources:[{title:'Pergola Canary Wharf',url:SITE}],followUp:null}});
 await handleUpdate(update(15,'how often does the Elizabeth line run from Canary Wharf, with links'));
 const sent=f.sends()[0];
 assert.match(String(sent.body.text),/\n\nSources\nPergola Canary Wharf$/);
 assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[['Pergola Canary Wharf',SITE]]);
});

test('non-restaurant structured answer over the transport: bold item titles, duplicate heading dropped, every fact kept, no links by default',async t=>{
 const synthesis={summary:'Canary Wharf events this weekend',sections:[
  {title:'Canary Wharf events this weekend',items:['Winter Lights preview\nSat 28 Nov, 17:00 to 22:00\nJubilee Park','Lunch market\nSun 29 Nov, 11:00 to 15:00\nMontgomery Square']},
  {title:'Getting there',items:['Jubilee line: every 2 minutes','Elizabeth line: every 5 minutes']}],sources:[{title:'Pergola Canary Wharf',url:SITE}],followUp:null};
 const f=fixture(t,{synthesis});
 await handleUpdate(update(12,'what events are on at Canary Wharf this weekend'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);
 const text=String(sent.body.text),entities=sent.body.entities as Data[];
 assert.equal(text,'Canary Wharf events this weekend\n\n• Winter Lights preview\n  Sat 28 Nov, 17:00 to 22:00\n  Jubilee Park\n• Lunch market\n  Sun 29 Nov, 11:00 to 15:00\n  Montgomery Square\n\nGetting there\n• Jubilee line: every 2 minutes\n• Elizabeth line: every 5 minutes');
 assertEntityBounds(text,entities);
 assert.deepEqual(entities.filter(entity=>entity.type==='bold').map(entity=>text.slice(entity.offset as number,(entity.offset as number)+(entity.length as number))),['Winter Lights preview','Lunch market','Getting there']);
 assert.deepEqual(links(text,entities),[]);assert.doesNotMatch(text,/Sources|https?:/);
 assert.deepEqual(f.pageRequests,[]);
 // The web rendering is unchanged: heading kept, no extra bold.
 assert.deepEqual(renderTelegramReply(synthesis),{text,entities});
});

test('a bare greeting over the webhook: one router call, one short text and no typing indicator',async t=>{
 const f=fixture(t,{router:{name:'reply_directly',arguments:{reply:'hey'}}});
 await handleUpdate(update(13,'hi'));
 assert.deepEqual(f.telegram.map(item=>[item.method,item.body.text]),[['sendMessage','hey']]);
 assert.equal(f.modelCalls(),1);
 assert.equal(f.searches(),0);
});

test('renderer: caption bound, plain option, one linked venue only gets buttons and photo',()=>{
 const card={name:'Pergola Canary Wharf',website:SITE,map:'https://www.google.com/maps/search/?api=1&query=Pergola',booking:'https://www.pergolacanarywharf.co.uk/book',photo:PHOTO};
 const short=renderTelegramVisual({...oneVenue,venueCards:[card]});
 assert.equal(short.photo,PHOTO);assert.deepEqual(short.buttons.map(button=>button.text),['Map','Book']);
 assert.deepEqual(links(short.text,short.entities as Data[]),[['Pergola Canary Wharf',SITE]]);
 assert.deepEqual(renderTelegramVisual({...oneVenue,venueCards:[card]},{links:false,photos:false,includeSources:true}),{...renderTelegramReply(oneVenue),buttons:[],photo:null,photoBackup:null});
 // A card whose name is not in the text describes nothing visible: no photo, no buttons.
 const unnamed=renderTelegramVisual({...oneVenue,summary:'Three cheap options',venueCards:[card]});
 assert.equal(unnamed.photo,null);assert.deepEqual(unnamed.buttons,[]);
 // 600 astral characters are 1,200 UTF-16 units: over the caption limit even though under 1,024 code points.
 const astral=renderTelegramVisual({...oneVenue,summary:'Pergola Canary Wharf '+'😀'.repeat(600),venueCards:[card]});
 assert.ok(astral.text.length>TELEGRAM_CAPTION_UNITS);
 assert.throws(()=>renderTelegramVisual({...oneVenue,venueCards:Array.from({length:6},()=>card)}));
});

test('a caption over 1,024 UTF-16 units is sent as text with the map button, not as a photo',async t=>{
 const f=fixture(t,{synthesis:{...oneVenue,summary:'Pergola Canary Wharf is a good cheap pick. '+'Great food 😀 '.repeat(90)}});
 await handleUpdate(update(14,LIVE_INPUT));
 assert.equal(f.sends().length,1);assert.equal(f.sends()[0].method,'sendMessage');
 assert.deepEqual(buttons(f.sends()[0].body).map(button=>button.text),['Map']);
});

test('helpers: photo vetting, link cleaning, discovery and opt-out detection',()=>{
 assert.equal(safeVenuePhoto(PHOTO,SITE),PHOTO);
 assert.equal(safeVenuePhoto('https://cdn.pergolacanarywharf.co.uk/a.webp',SITE),'https://cdn.pergolacanarywharf.co.uk/a.webp');
 for(const bad of ['https://evilpergolacanarywharf.co.uk/a.jpg','https://user:pw@www.pergolacanarywharf.co.uk/a.jpg','https://www.pergolacanarywharf.co.uk:8443/a.jpg','https://www.pergolacanarywharf.co.uk/a.svg','data:image/png;base64,AAAA','//www.pergolacanarywharf.co.uk/a.jpg',42,null,{url:PHOTO,encodingFormat:'image/svg+xml'}])assert.equal(safeVenuePhoto(bad,SITE),null,JSON.stringify(bad));
 assert.deepEqual(venuePagePlaces(jsonLd(PHOTO),SITE),[{url:SITE,name:'Pergola Canary Wharf',address:'Crossrail Place, London, E14 5AR',photo:PHOTO,food:true}]);
 assert.equal(cleanVenueLink('https://example.co.uk/menu?utm_source=a&fbclid=b&page=2'),'https://example.co.uk/menu?page=2');
 assert.equal(cleanVenueLink('http://example.co.uk/'),null);assert.equal(cleanVenueLink('https://10.0.0.1/'),null);
 assert.equal(isVenueDiscoveryRequest(LIVE_INPUT),true);assert.equal(isVenueDiscoveryRequest('how often does the Elizabeth line run'),false);
 assert.equal(wantsPlainReply('cheap ramen near me, no links'),true);assert.equal(wantsPlainReply(LIVE_INPUT),false);
 // A name with no matching result host gets no link.
 assert.deepEqual(buildVenueCards({reply:{summary:'Try these',sections:[{title:'Picks',items:['Noodle Bar: cheap']}],sources:[],followUp:null},message:LIVE_INPUT,evidence:{urls:[SITE]}}).cards,[]);
});

for(const typingFails of [false,true]){
 test(`slow work shows one typing action after the claim and before the answer${typingFails?', and a failed typing action changes nothing':''}`,async t=>{
  const f=fixture(t,{searchDelayMs:1400,typingFails});
  await handleUpdate(update(30,LIVE_INPUT));
  assert.deepEqual(f.telegram.map(item=>item.method),['sendChatAction','sendPhoto'],'first feedback, then the single answer');
  assert.deepEqual(f.telegram[0].body,{chat_id:'7001',action:'typing'});
  assert.equal(f.status(30),'done');
 });
}

/* ---------- Mixed photo and link preferences ---------- */
test('visualPreference separates photo and link opt-outs',()=>{
 const cases:[string,{links:boolean;photos:boolean;plain?:true}][]=[
  [LIVE_INPUT,{links:true,photos:true}],
  ['recommend one cheap restaurant in Canary Wharf, include the website link but no photos',{links:true,photos:false}],
  ['cheap ramen in Canary Wharf, no pics please',{links:true,photos:false}],
  ['cheap ramen in Canary Wharf, no links',{links:false,photos:false}],
  ['cheap ramen in Canary Wharf with a photo but no links',{links:false,photos:true}],
  ['cheap ramen in Canary Wharf, send a picture, don’t include any urls or buttons',{links:false,photos:true}],
  ['cheap ramen in Canary Wharf without sources or photos',{links:false,photos:false}],
  ['cheap ramen in Canary Wharf, no photos, links or buttons',{links:false,photos:false}],
  ['cheap ramen in Canary Wharf with a photo, text only',{links:false,photos:false,plain:true}],
 ];
 for(const [message,expected] of cases)assert.deepEqual(visualPreference(message),expected,message);
});

test('"include the website link but no photos": text with the name linked and the map button, no photo',async t=>{
 const f=fixture(t);
 await handleUpdate(update(40,'recommend one inexpensive restaurant in Canary Wharf, include the website link but no photos'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendMessage');
 assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[['Pergola Canary Wharf',SITE]]);
 assert.deepEqual(buttons(sent.body).map(button=>button.text),['Map']);
 assert.doesNotMatch(JSON.stringify(f.telegram),/terrace\.jpg/);
});

test('"a photo but no links": the vetted photo with a plain caption, no link entity, no button, no footer',async t=>{
 const f=fixture(t);
 await handleUpdate(update(41,'recommend one inexpensive restaurant in Canary Wharf with a photo but no links'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,PHOTO);
 assert.equal(sent.body.reply_markup,undefined);
 assert.deepEqual(links(String(sent.body.caption),sent.body.caption_entities as Data[]),[]);
 assert.doesNotMatch(String(sent.body.caption),/Sources|https?:/);
 assert.match(String(sent.body.caption),/^Pergola Canary Wharf is a good cheap pick/);
});

test('"no links" without asking for a photo, and "no photos, links or buttons": plain text only',async t=>{
 const f=fixture(t);
 await handleUpdate(update(42,'recommend one inexpensive restaurant in Canary Wharf, no links'));
 await handleUpdate(update(43,'recommend one inexpensive restaurant in Canary Wharf, no photos, links or buttons'));
 assert.equal(f.sends().length,2);
 for(const sent of f.sends()){assert.equal(sent.method,'sendMessage');assert.equal(sent.body.reply_markup,undefined);assert.deepEqual(links(String(sent.body.text),sent.body.entities as Data[]),[]);assert.doesNotMatch(String(sent.body.text),/Sources|https?:/);}
});

/* ---------- Booking and branch link exactness ---------- */
test('Book and the venue link never point at another branch, a review page or an invented URL',()=>{
 const reply={summary:'Try Dishoom Canary Wharf, the bacon naan is about £8',sections:[],sources:[],followUp:null};
 const cards=(urls:string[],summary=reply.summary)=>buildVenueCards({reply:{...reply,summary},message:LIVE_INPUT,evidence:{urls}}).cards;
 // Another branch's reservation page is not this branch's booking link.
 assert.deepEqual(cards(['https://www.dishoom.com/canary-wharf/','https://www.dishoom.com/covent-garden/reservations/']),[{name:'Dishoom',website:'https://www.dishoom.com/canary-wharf/'}]);
 // This branch's own reservation page, or a site-wide one, is.
 assert.equal(cards(['https://www.dishoom.com/canary-wharf/','https://www.dishoom.com/canary-wharf/reservations/','https://www.dishoom.com/'])[0].booking,'https://www.dishoom.com/canary-wharf/reservations/');
 // A review page whose path names the venue is never Book; a reservation platform page is.
 assert.deepEqual(cards(['https://www.dishoom.com/','https://www.tripadvisor.co.uk/Restaurant_Review-Dishoom-London.html'],'Try Dishoom'),[{name:'Dishoom',website:'https://www.dishoom.com/'}]);
 assert.equal(cards(['https://www.dishoom.com/','https://www.opentable.co.uk/r/dishoom-london'],'Try Dishoom')[0].booking,'https://www.opentable.co.uk/r/dishoom-london');
 // A branch chosen by query string keeps it; tracking parameters are still removed.
 assert.deepEqual(cards(['https://www.dishoom.com/locations?branch=canary-wharf&utm_source=google']),[{name:'Dishoom',website:'https://www.dishoom.com/locations?branch=canary-wharf'}],'the returned page keeps its branch selector');
 assert.deepEqual(cards(['https://www.dishoom.com/canary-wharf?menu=lunch&utm_source=google']),[{name:'Dishoom',website:'https://www.dishoom.com/canary-wharf?menu=lunch'}]);
 // Only another branch in the results and no home page: no link at all rather than a guessed address.
 assert.deepEqual(cards(['https://www.dishoom.com/covent-garden/']),[]);
});
