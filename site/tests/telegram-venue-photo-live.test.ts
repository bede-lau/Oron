import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * Live regression (2026-11-26): three real Telegram replies about Brasserie Zédel went out as raw Markdown links
 * with no native photo. The webhook runs the real handleUpdate -> ask -> sendReply -> renderer path; only the
 * transport is stubbed. The page fixture holds just the metadata fragments that matter, shaped like the public
 * pages: one JSON-LD Restaurant whose declared image is gone (404), Open Graph title and image, and same-site
 * navigation pages that are not branches. No page text is copied.
 */
const environment:Data={/* These cover the photo/text path, which stays as the opt-out and the fallback; rich replies have their own file. */TELEGRAM_RICH_REPLIES:'off',OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('z'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
(globalThis as unknown as Data).__oronVenuePhotoEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-venue-photo:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-venue-photo:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-venue-photo:env')return {format:'module',source:'export const env=globalThis.__oronVenuePhotoEnv;',shortCircuit:true};
  if(url==='oron-venue-photo:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {handleUpdate}=await import('../lib/oron/telegram.ts');
const {normalizeAssistantReply,renderTelegramVisual,TELEGRAM_CAPTION_UNITS}=await import('../lib/oron/format.ts');
const {venuePagePlaces,VENUE_PAGE_LIMITS}=await import('../lib/oron/venue-public-page.ts');
const {buildVenueCards,isVenueDiscoveryRequest,visualPreference}=await import('../lib/oron/venue-cards.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
const NOW=Date.UTC(2026,10,26,3,30);
const HOME='https://www.brasseriezedel.com/';
const DETAIL='https://www.brasseriezedel.com/brasserie-zedel/';
const BOOK='https://www.brasseriezedel.com/reservations/';
const NAV=['https://www.brasseriezedel.com/bar-americain/','https://www.brasseriezedel.com/crazy-coqs/','https://www.brasseriezedel.com/our-menus/'];
const DEAD='https://www.brasseriezedel.com/wp-content/uploads/2020/02/bg-hero-3.jpg';
const OG_HOME='https://www.brasseriezedel.com/wp-content/uploads/2021/05/Brasserie-Zedel.jpg';
const OG_DETAIL='https://www.brasseriezedel.com/wp-content/uploads/2025/09/4.png';
/** Measured page sizes on 2026-11-26; the fixture is padded to them so the real byte limits are exercised. */
const HOME_BYTES=269_869,DETAIL_BYTES=261_146;
const restaurant={'@context':'https://schema.org','@type':'Restaurant',name:'Brasserie Zédel',url:HOME,'@id':HOME+'#restaurant',image:DEAD,logo:'https://www.brasseriezedel.com/wp-content/uploads/2020/02/about-card-logo-1.svg',address:{'@type':'PostalAddress',streetAddress:'20 Sherwood St',addressLocality:'London',postalCode:'W1F 7ED'},areaServed:['Mayfair, London, UK','Soho, London, UK'],parentOrganization:{'@type':'Organization',name:'Parent group',url:'https://www.parent-group.example/'}};
type PageOptions={og?:Record<string,string>|null;nodes?:unknown[];bytes?:number};
function page(url:string,options:PageOptions={}):string{
 const og=options.og===null?{}:{'og:type':'website','og:title':url===HOME?'Brasserie Zédel | Restaurant - Bar - Cabaret - Café':'Explore Brasserie Zédel&#039;s Menus','og:description':'A Parisian brasserie in Piccadilly','og:url':url,'og:image':url===HOME?OG_HOME:OG_DETAIL,'og:image:width':url===HOME?'1440':'686','og:image:height':url===HOME?'915':'457','og:image:type':url===HOME?'image/jpeg':'image/png',...options.og};
 const head=`<!DOCTYPE html><html lang="en-GB"><head><meta charset="UTF-8"><link rel="canonical" href="${url}" />${Object.entries(og).map(([key,value])=>`<meta property="${key}" content="${value}" />`).join('\n')}<script type="application/ld+json">${JSON.stringify(options.nodes??[restaurant],null,1)}</script></head>`;
 const body=`<body><header><nav>${[HOME,DETAIL,BOOK,...NAV].map(link=>`<a href="${link}">link</a>`).join('')}</nav></header><main><h1>Fixture</h1></main>`;
 const tail='</body></html>',size=new TextEncoder().encode(head+body+tail).length,target=options.bytes??(url===HOME?HOME_BYTES:DETAIL_BYTES);
 return head+body+(target>size+9?`<!--${'x'.repeat(target-size-7)}-->`:'')+tail;
}
const SOURCES=[HOME,DETAIL,...NAV,BOOK,'https://www.tripadvisor.co.uk/Restaurant_Review-brasserie-zedel','https://www.timeout.com/london/restaurants/brasserie-zedel'];
const TITLES:Record<string,string>={[HOME]:'Brasserie Zédel | Restaurant - Bar - Cabaret - Café',[DETAIL]:'Explore Brasserie Zédel’s Menus',[NAV[0]]:'Bar Américain | Brasserie Zédel',[NAV[1]]:'Crazy Coqs | Live music and cabaret',[NAV[2]]:'Our Menus | Brasserie Zédel',[BOOK]:'Reservations | Brasserie Zédel'};
/** The shapes the live replies had: a Markdown link on the name and the photo spelled out as a raw URL. */
const namedReply={summary:`[Brasserie Zédel](${HOME}) is a grand Parisian brasserie just off Piccadilly Circus, with a prix fixe from about £17. Photo: ${DEAD}`,sections:[],sources:[{title:'Brasserie Zédel',url:HOME}],followUp:null};
const unnamedReply={summary:`For a proper brasserie near Piccadilly, Brasserie Zédel is the one I’d pick: big Art Deco room, prix fixe from about £17. Official site: ${HOME}`,sections:[],sources:[{title:'Brasserie Zédel',url:HOME}],followUp:null};
const NAMED='Is Brasserie Zédel good for dinner? Send its official link and a photo if available';
const UNNAMED='recommend a brasserie near Piccadilly, with its official link and a photo if available';

type Photo=(photo:string,attempt:number)=>Response;
type Options={pages?:Record<string,string|null>;synthesis?:Data;sources?:string[];photo?:Photo};
const accepted=()=>Response.json({ok:true,result:{message_id:1}});
const refused=()=>Response.json({ok:false,error_code:400,description:'Bad Request: failed to get HTTP URL content'},{status:400});
/** Telegram as it would behave against the live site: the deleted JSON-LD image is refused, the Open Graph images are accepted. */
const liveTelegram:Photo=photo=>photo===DEAD?refused():accepted();
function fixture(t:Context,options:Options={}){
 try{t.mock.timers.enable({apis:['Date'],now:NOW});}catch{/* already frozen by an earlier fixture in this test */}
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwx';
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({timeZone:'Europe/London',telegramChatId:'7001',telegramUserId:'9001'}));
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner','owner');
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:{method:string;body:Data}[]=[];const pageRequests:string[]=[];const other:string[]=[];let searches=0,photos=0;
 const pages=options.pages??{[HOME]:page(HOME),[DETAIL]:page(DETAIL)};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').pop()!;telegram.push({method,body:body!});
   if(method==='sendChatAction')return Response.json({ok:true,result:true});
   if(method==='sendPhoto')return (options.photo??liveTelegram)(String(body!.photo),++photos);
   if(method==='sendMessage')return accepted();
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com'){
   if((body?.tools as Data[]|undefined)?.some(tool=>tool.type==='web_search')){
    searches++;const sources=options.sources??SOURCES;
    return Response.json({output:[{type:'web_search_call',action:{sources:sources.map(source=>({title:TITLES[source]??'Result',url:source}))}},{type:'message',content:[{type:'output_text',text:`Brasserie Zédel is a French brasserie at 20 Sherwood Street, London W1F 7ED. ${sources[0]}`,annotations:sources.map(source=>({type:'url_citation',title:TITLES[source]??'Result',url:source,start_index:0,end_index:40}))}]}],usage:{input_tokens:20,output_tokens:20}});
   }
   if(body?.tool_choice==='required'&&Array.isArray(body.tools))return Response.json({output:[{type:'function_call',name:'search_public_web',arguments:JSON.stringify({query:String(body.input).slice(0,200)})}],usage:{input_tokens:9,output_tokens:3}});
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(options.synthesis??namedReply)}]}],usage:{input_tokens:31,output_tokens:11}});
  }
  if(url.hostname==='www.brasseriezedel.com'||url.hostname==='canarywharf.com'){
   pageRequests.push(url.href);
   assert.equal(init?.method??'GET','GET');assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');
   assert.doesNotMatch(url.pathname,/\.(?:jpe?g|png|webp|svg)$/i,'an image URL is never fetched by Oron');
   const html=pages[url.href];
   if(html===null)throw new TypeError('fetch failed');
   return html===undefined?new Response('not found',{status:404,headers:{'content-type':'text/html'}}):new Response(html,{status:200,headers:{'content-type':'text/html; charset=UTF-8','content-length':String(new TextEncoder().encode(html).length)}});
  }
  other.push(url.href);throw new Error('Unexpected request '+url.href);
 };
 const sends=()=>telegram.filter(item=>item.method==='sendMessage'||item.method==='sendPhoto');
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 const status=(id:number)=>(sqlite.prepare('SELECT status FROM telegram_updates WHERE id=?').get(id) as {status:string}|undefined)?.status;
 return {telegram,sends,pageRequests,other,actionCount,status,searches:()=>searches};
}
const update=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});
const links=(text:string,entities:Data[])=>entities.filter(entity=>entity.type==='text_link').map(entity=>[text.slice(entity.offset as number,(entity.offset as number)+(entity.length as number)),entity.url]);
const buttons=(body:Data)=>(((body.reply_markup as Data|undefined)?.inline_keyboard as Data[][]|undefined)??[]).flat().map(button=>[button.text,button.url]);
const assertEntityBounds=(text:string,entities:Data[])=>{for(const entity of entities)assert.ok((entity.offset as number)>=0&&(entity.length as number)>0&&(entity.offset as number)+(entity.length as number)<=text.length,JSON.stringify(entity));};
const MAP='https://www.google.com/maps/search/?api=1&query=Brasserie+Z%C3%A9del%2C+20+Sherwood+St%2C+London%2C+W1F+7ED';

test('the fixture matches the measured pages and stays inside the page-read limits',()=>{
 assert.equal(new TextEncoder().encode(page(HOME)).length,HOME_BYTES);assert.equal(new TextEncoder().encode(page(DETAIL)).length,DETAIL_BYTES);
 assert.ok(HOME_BYTES<VENUE_PAGE_LIMITS.pageBytes&&DETAIL_BYTES<VENUE_PAGE_LIMITS.pageBytes);
 assert.equal(new URL(HOME).protocol,'https:');
});

test('named venue ("Brasserie Zédel ... link and a photo"): one native photo with the name linked, map and booking buttons, no raw Markdown or URLs',async t=>{
 const f=fixture(t);
 await handleUpdate(update(1,NAMED));
 assert.equal(f.sends().length,1,'exactly one message');
 const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');
 assert.equal(sent.body.photo,OG_HOME,'the page’s own Open Graph photo, not the deleted JSON-LD image');
 const caption=String(sent.body.caption);
 assert.equal(caption,'Brasserie Zédel is a grand Parisian brasserie just off Piccadilly Circus, with a prix fixe from about £17');
 assert.doesNotMatch(caption,/https?:|\]\(|\[|Photo/);assert.ok(caption.length<=TELEGRAM_CAPTION_UNITS);
 assertEntityBounds(caption,sent.body.caption_entities as Data[]);
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]),[['Brasserie Zédel',HOME]],'the official link is on the name, once, with no Sources footer for the same site');
 assert.deepEqual(buttons(sent.body),[['Map',MAP],['Book',BOOK]]);
 assert.equal(sent.body.parse_mode,undefined);
 assert.deepEqual(f.pageRequests,[HOME],'one bounded read of the venue’s own home page; no image and no navigation page is fetched');
 assert.deepEqual(f.other,[]);assert.equal(f.actionCount(),0,'a recommendation never prepares a booking or approval');assert.equal(f.status(1),'done');
});

test('unnamed query ("recommend a brasserie near Piccadilly"): the same native photo and verified links',async t=>{
 const f=fixture(t,{synthesis:unnamedReply});
 await handleUpdate(update(2,UNNAMED));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_HOME);
 const caption=String(sent.body.caption);
 assert.equal(caption,'For a proper brasserie near Piccadilly, Brasserie Zédel is the one I’d pick: big Art Deco room, prix fixe from about £17');
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]),[['Brasserie Zédel',HOME]]);
 assert.deepEqual(buttons(sent.body),[['Map',MAP],['Book',BOOK]]);
 assert.deepEqual(f.pageRequests,[HOME]);
});

test('live probe wording "near Piccadilly Circus": the page only says Piccadilly, and the photo still goes out',async t=>{
 const f=fixture(t,{synthesis:unnamedReply});
 await handleUpdate(update(22,'recommend a brasserie near Piccadilly Circus, with its official link and a photo if available'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_HOME);
 assert.deepEqual(links(String(sent.body.caption),sent.body.caption_entities as Data[]),[['Brasserie Zédel',HOME]]);
 assert.deepEqual(buttons(sent.body),[['Map',MAP],['Book',BOOK]]);
});

test('only the detail page is in the results: it is the link and the page read, with its own Open Graph photo',async t=>{
 const f=fixture(t,{sources:[DETAIL,...NAV]});
 await handleUpdate(update(3,NAMED));
 const sent=f.sends()[0];
 assert.equal(f.sends().length,1);assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_DETAIL);
 assert.deepEqual(links(String(sent.body.caption),sent.body.caption_entities as Data[]),[['Brasserie Zédel',DETAIL]]);
 assert.deepEqual(f.pageRequests,[DETAIL]);
});

test('the first photo is explicitly refused: the one backup image is tried once, then text; nothing is retried after an uncertain result',async t=>{
 // Open Graph photo refused, JSON-LD backup accepted.
 let f=fixture(t,{photo:(photo,attempt)=>attempt===1?refused():accepted()});
 await handleUpdate(update(4,NAMED));
 assert.deepEqual(f.sends().map(item=>[item.method,item.body.photo??null]),[['sendPhoto',OG_HOME],['sendPhoto',DEAD]]);
 assert.equal(f.sends()[1].body.caption,f.sends()[0].body.caption);
 // Both refused (as the dead JSON-LD image is on the live site): exactly one readable text message follows.
 f=fixture(t,{photo:refused});
 await handleUpdate(update(5,NAMED));
 assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto','sendPhoto','sendMessage']);
 const text=f.sends()[2];
 assert.equal(text.body.text,'Brasserie Zédel is a grand Parisian brasserie just off Piccadilly Circus, with a prix fixe from about £17');
 assert.deepEqual(links(String(text.body.text),text.body.entities as Data[]),[['Brasserie Zédel',HOME]]);assert.deepEqual(buttons(text.body),[['Map',MAP],['Book',BOOK]]);
 assert.equal(f.status(5),'done');
 // Uncertain first photo: no backup, no text, no regeneration on redelivery.
 for(const uncertain of [()=>Response.json({}),()=>Response.json({ok:false,error_code:502},{status:502}),()=>new Response('<html>',{status:200})]){
  f=fixture(t,{photo:uncertain});
  await handleUpdate(update(6,NAMED)).catch(()=>undefined);await handleUpdate(update(6,NAMED)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto']);assert.equal(f.status(6),'uncertain');assert.equal(f.searches(),1);
 }
 // Uncertain backup after a refused first photo: also final.
 f=fixture(t,{photo:(photo,attempt)=>attempt===1?refused():Response.json({})});
 await handleUpdate(update(7,NAMED)).catch(()=>undefined);
 assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto','sendPhoto']);assert.equal(f.status(7),'uncertain');
});

test('a page with no usable Open Graph photo keeps the JSON-LD image; when Telegram refuses it the reply goes out once as text',async t=>{
 const f=fixture(t,{pages:{[HOME]:page(HOME,{og:null})}});
 await handleUpdate(update(8,NAMED));
 assert.deepEqual(f.sends().map(item=>[item.method,item.body.photo??null]),[['sendPhoto',DEAD],['sendMessage',null]]);
 assert.deepEqual(links(String(f.sends()[1].body.text),f.sends()[1].body.entities as Data[]),[['Brasserie Zédel',HOME]]);
});

test('Open Graph photo vetting: only this page’s own image for the one declared place, in a safe shape',()=>{
 const photos=(html:string,url=HOME)=>venuePagePlaces(html,url).map(place=>[place.photo??null,place.photoBackup??null]);
 assert.deepEqual(photos(page(HOME)),[[OG_HOME,DEAD]]);
 assert.deepEqual(photos(page(DETAIL),DETAIL),[[OG_DETAIL,DEAD]]);
 const fallback=[[DEAD,null]];
 for(const [label,og] of [
  ['title names something else',{'og:title':'Bar Américain | Cocktails'}],
  ['preview is for another branch selected by query',{'og:url':HOME+'?location=manchester'}],
  ['tags describe another page',{'og:url':NAV[0]}],
  ['image on another host',{'og:image':'https://images.example-cdn.com/brasserie-zedel.jpg'}],
  ['http image',{'og:image':'http://www.brasseriezedel.com/a.jpg'}],
  ['logo file',{'og:image':'https://www.brasseriezedel.com/wp-content/uploads/2020/02/about-card-logo-1.svg'}],
  ['signed or resized URL',{'og:image':OG_HOME+'?w=1200&sig=abc'}],
  ['declared oversize',{'og:image:width':'12000','og:image:height':'9000'}],
  ['declared as not an image',{'og:image:type':'text/html'}],
  ['markup in the tag',{'og:image':'javascript:alert(1)'}],
 ] as [string,Record<string,string>][])assert.deepEqual(photos(page(HOME,{og})),fallback,label);
 // Two places on one page: the page preview belongs to neither.
 const other={...restaurant,name:'Bar Américain',address:{'@type':'PostalAddress',streetAddress:'22 Other St',addressLocality:'London',postalCode:'W1F 7EE'},image:undefined};
 assert.deepEqual(photos(page(HOME,{nodes:[restaurant,other]})),[[DEAD,null],[null,null]]);
 // Stored cards: the backup is held to the same rule as the photo.
 const card={name:'Brasserie Zédel',website:HOME,photo:OG_HOME};
 assert.equal(normalizeAssistantReply({summary:'Brasserie Zédel',sections:[],sources:[],followUp:null,venueCards:[{...card,photoBackup:DEAD}]}).venueCards![0].photoBackup,DEAD);
 for(const photoBackup of ['https://cdn.example.net/a.jpg',OG_HOME,HOME+'a.svg',DEAD+'?x=1'])assert.throws(()=>normalizeAssistantReply({summary:'x',sections:[],sources:[],followUp:null,venueCards:[{...card,photoBackup}]}),photoBackup);
 assert.throws(()=>normalizeAssistantReply({summary:'x',sections:[],sources:[],followUp:null,venueCards:[{name:'Brasserie Zédel',website:HOME,photoBackup:DEAD}]}));
});

test('same-site navigation pages are not branches, and a mention of one never moves the link or the photo',async t=>{
 const synthesis={...namedReply,summary:'Brasserie Zédel is the pick, and its Bar Américain and Crazy Coqs cabaret are downstairs if you want a drink after'};
 const f=fixture(t,{synthesis,pages:{[HOME]:page(HOME),[NAV[0]]:page(NAV[0],{og:{'og:title':'Bar Américain',"og:image":'https://www.brasseriezedel.com/wp-content/uploads/2020/02/bar.jpg'}})}});
 await handleUpdate(update(9,NAMED));
 const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_HOME);
 assert.deepEqual(links(String(sent.body.caption),sent.body.caption_entities as Data[]),[['Brasserie Zédel',HOME]]);
 assert.deepEqual(f.pageRequests,[HOME]);
});

test('a typed venue is kept only when its own page declares a place to eat under that name; a typed location never is',async t=>{
 // The page read fails: no card for a name the owner typed, so plain readable text and no link.
 let f=fixture(t,{pages:{[HOME]:null},synthesis:{...namedReply,summary:'Brasserie Zédel is a grand Parisian brasserie just off Piccadilly Circus'}});
 await handleUpdate(update(10,NAMED));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage']);
 // The owner asked for the link, so the ordinary Sources footer still carries it; there is no venue card, button or photo.
 assert.equal(f.sends()[0].body.text,'Brasserie Zédel is a grand Parisian brasserie just off Piccadilly Circus\n\nSources\nBrasserie Zédel');assert.equal(f.sends()[0].body.reply_markup,undefined);
 // The page declares only a generic business, not somewhere to eat: still no card.
 f=fixture(t,{pages:{[HOME]:page(HOME,{nodes:[{...restaurant,'@type':'LocalBusiness'}]})},synthesis:{...namedReply,summary:'Brasserie Zédel is a grand Parisian brasserie just off Piccadilly Circus'}});
 await handleUpdate(update(11,NAMED));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage']);assert.equal(f.sends()[0].body.reply_markup,undefined);assert.match(String(f.sends()[0].body.text),/\n\nSources\nBrasserie Zédel$/);
 // A location the owner typed is never a venue, with or without a preposition, and its site is not read as one.
 const estate={summary:'Canary Wharf has plenty of cheap lunch spots around Jubilee Place',sections:[],sources:[],followUp:null};
 const evidence={urls:['https://canarywharf.com/','https://canarywharf.com/eating-drinking/'],citations:[{title:'Canary Wharf | Shops, restaurants and events',url:'https://canarywharf.com/'}]};
 {const {cards,readUrl}=buildVenueCards({reply:estate,message:'recommend one inexpensive restaurant in Canary Wharf, with a photo',evidence});assert.deepEqual({cards,readUrl},{cards:[],readUrl:null});}
 {const {cards,readUrl}=buildVenueCards({reply:estate,message:'restaurants near Canary Wharf with photos',evidence});assert.deepEqual({cards,readUrl},{cards:[],readUrl:null});}
 const typed=buildVenueCards({reply:estate,message:'Canary Wharf cheap lunch, send a photo',evidence});
 assert.deepEqual(typed.cards,[],'no card before the page confirms a place to eat');
 assert.deepEqual(buildVenueCards({reply:estate,message:'Canary Wharf cheap lunch, send a photo',evidence,places:[{url:'https://canarywharf.com/',name:'Canary Wharf',address:'1 Canada Square, London, E14 5AB',photo:'https://canarywharf.com/hero.jpg',self:true}]}).cards,[],'an estate declared as a generic business is not a venue');
 // "near Brasserie Zédel" uses the venue as a landmark: it is not the recommendation.
 assert.deepEqual(buildVenueCards({reply:{summary:'Brasserie Zédel is right there, but Kiln is the better cheap dinner',sections:[],sources:[],followUp:null},message:'cheap dinner near Brasserie Zédel',evidence:{urls:SOURCES}}).cards,[]);
});

test('chain and branch rules are unchanged: a head-office home page is never read for a branch, and an area mismatch drops the photo',()=>{
 const reply={summary:'Brasserie Zédel is the one I’d pick',sections:[],sources:[],followUp:null};
 const home={url:HOME,name:'Brasserie Zédel',address:'20 Sherwood St, London, W1F 7ED',photo:OG_HOME,photoBackup:DEAD,food:true,self:true,about:'Soho, London, UK A Parisian brasserie in Piccadilly'};
 const cards=(message:string,urls:string[],places=[home])=>buildVenueCards({reply,message,evidence:{urls},places}).cards;
 assert.deepEqual(cards(UNNAMED,SOURCES),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2],map:MAP,photo:OG_HOME,photoBackup:DEAD}]);
 // The owner asked about another area than the one the page describes: link only.
 assert.deepEqual(cards('recommend a brasserie in Shoreditch, with a photo',SOURCES),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
 // The live probe: the page says "Piccadilly", never "Piccadilly Circus". Nearness to a landmark needs one distinctive shared word.
 assert.deepEqual(cards('recommend a brasserie near Piccadilly Circus, with its official link and a photo if available',SOURCES),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2],map:MAP,photo:OG_HOME,photoBackup:DEAD}]);
 // A generic shared word ("Circus") is not the same area, and "in" still needs the whole area: link only.
 assert.deepEqual(cards('recommend a brasserie near Oxford Circus, with a photo',SOURCES,[{...home,about:'A brasserie by Piccadilly Circus'}]),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
 assert.deepEqual(cards('recommend a brasserie near Canary Wharf, with a photo',SOURCES),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
 assert.deepEqual(cards('recommend a brasserie in Piccadilly Gardens, with a photo',SOURCES),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
 // The owner named the venue, perhaps with a branch: a lone home page whose place is not the site's own is no evidence for it.
 assert.deepEqual(cards('Brasserie Zédel Manchester, send a photo',[HOME],[{...home,self:false}]),[]);
 // A typed name beside another recommendation gets no card, and the other place is linked without a photo: the owner may have asked about the typed one.
 const PADELLA='https://www.padella.co/';
 assert.deepEqual(buildVenueCards({reply:{summary:'Padella is the better cheap dinner, a short walk from Brasserie Zédel',sections:[],sources:[],followUp:null},message:'Brasserie Zédel area cheap dinner, send a photo',evidence:{urls:[...SOURCES,PADELLA]},places:[{url:PADELLA,name:'Padella',address:'6 Southwark St, London, SE1 1TQ',photo:'https://www.padella.co/images/pasta.jpg',food:true}]}).cards,[{name:'Padella',website:PADELLA,listed:true}]);
 // The place does not give the site root or this page as its own address: a home page beside other pages is not trusted.
 assert.deepEqual(cards(UNNAMED,SOURCES,[{...home,self:false}]),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
 // A branch list on the site: the home page is not read at all.
 assert.equal(buildVenueCards({reply,message:UNNAMED,evidence:{urls:[HOME,'https://www.brasseriezedel.com/restaurants/manchester']}}).readUrl,null);
 // Two different addresses declared: ambiguous, link only.
 assert.deepEqual(cards(UNNAMED,SOURCES,[home,{...home,address:'1 Other Street, London, E1 1AA'}]),[{name:'Brasserie Zédel',website:HOME,booking:BOOK,menu:NAV[2]}]);
});

test('photo and link preferences still win, including "don’t include a photo"',async t=>{
 for(const [message,expected] of [
  ['Brasserie Zédel official link please, don’t include a photo',{links:true,photos:false}],
  ['no links, please don’t include a photo',{links:false,photos:false}],
  ['Brasserie Zédel, don\'t send the pictures or any links',{links:false,photos:false}],
  ['Brasserie Zédel with a photo but no links',{links:false,photos:true}],
  [NAMED,{links:true,photos:true}],
 ] as [string,{links:boolean;photos:boolean}][])assert.deepEqual(visualPreference(message),expected,message);
 const f=fixture(t);
 await handleUpdate(update(12,'Is Brasserie Zédel good for dinner? Send its official link but don’t include a photo'));
 await handleUpdate(update(13,'Is Brasserie Zédel good for dinner? no links, please don’t include a photo'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage','sendMessage']);
 assert.deepEqual(links(String(f.sends()[0].body.text),f.sends()[0].body.entities as Data[]),[['Brasserie Zédel',HOME]]);assert.deepEqual(buttons(f.sends()[0].body),[['Map',MAP],['Book',BOOK]]);
 assert.deepEqual(links(String(f.sends()[1].body.text),f.sends()[1].body.entities as Data[]),[]);assert.equal(f.sends()[1].body.reply_markup,undefined);
 assert.doesNotMatch(String(f.sends()[1].body.text),/https?:|\]\(/,'a declined link is not left behind as a raw URL either');
});

test('redundant venue markup is folded out only for a card reply; every other word, link and reply is untouched',()=>{
 const card={name:'Brasserie Zédel',website:HOME,photo:OG_HOME};
 const render=(summary:string,extra:Data={})=>renderTelegramVisual({summary,sections:[],sources:[],followUp:null,venueCards:[card],...extra});
 assert.equal(render(`Go for [Brasserie Zédel](${HOME}), prix fixe £17.25 ![room](${OG_HOME})`).text,'Go for Brasserie Zédel, prix fixe £17.25');
 assert.equal(render(`Brasserie Zédel: prix fixe £17.25. Official site: ${HOME}. Photo: ${DEAD}`).text,'Brasserie Zédel: prix fixe £17.25');
 assert.equal(render(`Brasserie Zédel (${HOME}) opens 11:30 to midnight`).text,'Brasserie Zédel opens 11:30 to midnight');
 // Only the card's own destinations are redundant: a menu, allergen or other official page the owner asked for stays,
 // in the text and in the Sources footer, and so does the booking page when the card has no booking button.
 const MENU='https://www.brasseriezedel.com/our-menus/';
 assert.equal(render(`Brasserie Zédel has a prix fixe. Menu: ${MENU} and allergens: https://www.brasseriezedel.com/allergens.pdf`).text,`Brasserie Zédel has a prix fixe. Menu: ${MENU} and allergens: https://www.brasseriezedel.com/allergens.pdf`);
 assert.equal(render(`Brasserie Zédel takes bookings at ${BOOK}`).text,`Brasserie Zédel takes bookings at ${BOOK}`);
 // Links declined: Telegram would make a raw menu URL clickable, so every URL on the venue's site goes.
 assert.equal(renderTelegramVisual({summary:`Brasserie Zédel has a prix fixe. Menu: ${MENU}`,sections:[],sources:[],followUp:null,venueCards:[card]},{links:false,photos:false}).text,'Brasserie Zédel has a prix fixe');
 assert.equal(renderTelegramVisual({summary:'Brasserie Zédel has a prix fixe',sections:[],sources:[{title:'Brasserie Zédel',url:HOME},{title:'Menus',url:MENU}],followUp:null,venueCards:[card]},{includeSources:true}).text,'Brasserie Zédel has a prix fixe\n\nSources\nMenus');
 // Another site's URL is not this venue's and stays as written (Markdown link syntax is reduced to its label by the existing normalizer).
 const foreign=`Brasserie Zédel is the pick, see [the Time Out review](https://www.timeout.com/london/restaurants/brasserie-zedel) or https://example.org/list`;
 assert.equal(render(foreign).text,'Brasserie Zédel is the pick, see the Time Out review or https://example.org/list');
 // Rows and facts in sections survive; only the venue's own URL goes.
 const listed=render('Brasserie Zédel',{sections:[{title:'Details',items:[`Website: ${HOME}`,'Prix fixe: £17.25\nOpen 11:30 to 00:00',`Menu: ${NAV[2]}`]}]});
 assert.equal(listed.text,'Brasserie Zédel\n\nDetails\n• Prix fixe: £17.25\n  Open 11:30 to 00:00\n• Menu: https://www.brasseriezedel.com/our-menus/');
 // No card: nothing is rewritten.
 const raw=`[Brasserie Zédel](${HOME}) is good. Photo: ${DEAD}`;
 assert.equal(renderTelegramVisual({summary:raw,sections:[],sources:[],followUp:null}).text,`Brasserie Zédel is good. Photo: ${DEAD}`,'only the existing Markdown-label normalisation applies');
 assert.equal(isVenueDiscoveryRequest(UNNAMED),true);assert.equal(isVenueDiscoveryRequest(NAMED),true);
 assert.equal(isVenueDiscoveryRequest('Brasserie Zédel, official link and a photo please'),true);
 assert.equal(isVenueDiscoveryRequest('how often does the Elizabeth line run'),false);
});

test('unrelated output is unchanged: a non-venue answer sends plain text, no photo, no page read',async t=>{
 const f=fixture(t,{synthesis:{summary:'The Piccadilly line runs every 3 minutes at peak times',sections:[{title:'Times',items:['First train: 05:47','Last train: 00:32']}],sources:[{title:'Brasserie Zédel',url:HOME}],followUp:null}});
 await handleUpdate(update(14,'how often does the Piccadilly line run from Piccadilly Circus'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage']);
 assert.equal(f.sends()[0].body.text,'The Piccadilly line runs every 3 minutes at peak times\n\nTimes\n• First train: 05:47\n• Last train: 00:32');
 assert.equal(f.sends()[0].body.reply_markup,undefined);assert.deepEqual(f.pageRequests,[]);
});

/** The v243 live replies: a summary that says only "it", a picture from a guide site as Markdown, and link rows. */
const LIVE_PROMPT='Would you recommend Brasserie Zédel for French food near Piccadilly Circus? Keep it short and show an inline photo of the restaurant, its official website and a map.';
const GUIDE_PHOTO='https://prod-pics.guide.michelin.com/api/public/content/e73215f092654ff1bf6f11475c4ea81b.jpeg?format=webp&h=500&w=500';
const OTHER_MAP='https://www.google.com/maps/search/?api=1&query=Brasserie+Zedel+20+Sherwood+Street+London+W1F+7ED';
const liveReply={summary:'Yes, it’s a good pick for classic French food near Piccadilly Circus, with a grand, lively Art Deco dining room. Expect a buzz rather than a quiet meal',sections:[{title:'Photo',items:[`![Brasserie Zédel dining room](${GUIDE_PHOTO})`]},{title:'Links',items:[`Official website: ${DETAIL}`,`Google Maps: ${OTHER_MAP}`]}],sources:[],followUp:null};
const traces=(t:Context):(()=>Data[])=>{const seen:Data[]=[],original=console.info;console.info=(...values:unknown[])=>{if(values[0]==='oron.venue_visual')seen.push(JSON.parse(String(values[1])) as Data);};t.after(()=>{console.info=original;});return ()=>seen;};

test('v243 live shape: a pronoun-led summary with a guide-site picture and link rows still sends the official photo, with the verified name written in and linked',async t=>{
 const trace=traces(t),f=fixture(t,{synthesis:liveReply,sources:[DETAIL,...NAV,'https://guide.michelin.com/gb/en/greater-london/london/restaurant/brasserie-zedel']});
 await handleUpdate(update(60,LIVE_PROMPT));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_DETAIL,'the official page’s own photo, never the guide-site picture');
 const caption=String(sent.body.caption);
 assert.equal(caption,'Brasserie Zédel\nYes, it’s a good pick for classic French food near Piccadilly Circus, with a grand, lively Art Deco dining room. Expect a buzz rather than a quiet meal');
 assertEntityBounds(caption,sent.body.caption_entities as Data[]);
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]),[['Brasserie Zédel',DETAIL]]);
 assert.deepEqual(buttons(sent.body),[['Map',MAP]]);
 assert.deepEqual(f.pageRequests,[DETAIL]);assert.deepEqual(f.other,[]);assert.equal(f.actionCount(),0);
 const [logged]=trace();
 assert.equal(logged.state,'card_with_photo');assert.equal(logged.page,'retrieved');assert.equal(typeof logged.pageMs,'number');
 assert.doesNotMatch(JSON.stringify(trace()),/https?:|Zédel|zedel|Piccadilly|recommend/i,'the trace holds no address and no owner text');
});

test('v243 control shape: the name leads the summary and the photo, website and map are raw link rows; search returned the detail page without the home page',async t=>{
 const reply={summary:'Brasserie Zédel is a French brasserie near Piccadilly Circus, so it fits',sections:[{title:'Details',items:[`Photo: ${OG_DETAIL}`,`Website: ${DETAIL}`,`Map: ${MAP}`,`Menus: ${NAV[2]}`]}],sources:[{title:'Brasserie Zédel',url:DETAIL}],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[DETAIL]});
 await handleUpdate(update(61,'Recommend Brasserie Zédel as a French brasserie near Piccadilly Circus if it fits. Start the reply with Brasserie Zédel. Use its official website as the source and show one inline restaurant photo and a map.'));
 assert.equal(f.sends().length,1);const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_DETAIL);
 const caption=String(sent.body.caption);
 assert.match(caption,/^Brasserie Zédel is a French brasserie near Piccadilly Circus, so it fits/);
 assert.ok(caption.includes(NAV[2]),'a separate official page stays');
 assert.ok(!caption.includes(OG_DETAIL)&&!caption.includes(MAP)&&!caption.includes(`${DETAIL}\n`)&&!caption.endsWith(DETAIL),'what the card carries is not repeated');
 assert.deepEqual(links(caption,sent.body.caption_entities as Data[]).filter(([label])=>label==='Brasserie Zédel'),[['Brasserie Zédel',DETAIL]]);
 assert.deepEqual(buttons(sent.body),[['Map',MAP]]);
});

test('a genuine one-pick open prompt answered with "it": the card needs the same first-party page, and a guide page alone gives none',async t=>{
 const open='recommend one French brasserie near Piccadilly Circus, with an inline photo, its official website and a map';
 const f=fixture(t,{synthesis:liveReply});
 await handleUpdate(update(62,open));
 const sent=f.sends()[0];
 assert.equal(sent.method,'sendPhoto');assert.equal(sent.body.photo,OG_HOME);
 assert.match(String(sent.body.caption),/^Brasserie Zédel\nYes, it’s a good pick/);
 assert.deepEqual(buttons(sent.body).map(([label])=>label),['Map','Book']);
 const trace=traces(t),g=fixture(t,{synthesis:liveReply,sources:['https://guide.michelin.com/gb/en/greater-london/london/restaurant/brasserie-zedel','https://www.timeout.com/london/restaurants/brasserie-zedel']});
 await handleUpdate(update(63,LIVE_PROMPT));
 assert.deepEqual(g.sends().map(item=>item.method),['sendMessage'],'no first-party result: readable text, no photo');
 assert.deepEqual(g.pageRequests,[]);assert.equal(trace()[0].state,'no_official_evidence');
});

test('the trace names the gate: a page that cannot be read, a place another site declares, and a declined photo',async t=>{
 const trace=traces(t);
 const down=fixture(t,{synthesis:liveReply,sources:[DETAIL],pages:{[DETAIL]:null}});
 await handleUpdate(update(64,LIVE_PROMPT));
 assert.deepEqual(down.sends().map(item=>item.method),['sendMessage']);
 const foreign=fixture(t,{synthesis:liveReply,sources:[DETAIL],pages:{[DETAIL]:page(DETAIL,{nodes:[{...restaurant,url:'https://www.other-group.example/',"@id":'https://www.other-group.example/#place'}]})}});
 await handleUpdate(update(65,LIVE_PROMPT));
 assert.deepEqual(foreign.sends().map(item=>item.method),['sendMessage']);
 const declined=fixture(t,{synthesis:liveReply,sources:[DETAIL]});
 await handleUpdate(update(66,'Would you recommend Brasserie Zédel for French food near Piccadilly Circus? Send its official website, no photos'));
 assert.deepEqual(declined.sends().map(item=>item.method),['sendMessage']);
 assert.deepEqual(trace().map(item=>item.state),['page_unavailable','place_not_first_party','photo_declined']);
});

test('page-owned Open Graph image replaces the stale ordinary photo and retains its backup',()=>{
 const photos=(url:string)=>venuePagePlaces(page(url),url).map(p=>[p.photo??null,p.photoBackup??null]);
 assert.deepEqual(photos(HOME),[[OG_HOME,DEAD]]);
 assert.deepEqual(photos(DETAIL),[[OG_DETAIL,DEAD]]);
});
