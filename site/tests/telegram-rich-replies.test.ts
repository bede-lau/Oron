import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * Rich Telegram venue replies, end to end: a webhook update runs the real handleUpdate -> ask -> sendReply ->
 * renderer path with only the transport stubbed (Telegram, the model API, venue pages). Every sendRichMessage body
 * is checked against the documented Bot API shapes. Page fixtures hold only the metadata fragments that matter,
 * shaped like the public pages read on 2026-11-30; no page text is copied.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('r'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
(globalThis as unknown as Data).__oronRichEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-rich:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-rich:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-rich:env')return {format:'module',source:'export const env=globalThis.__oronRichEnv;',shortCircuit:true};
  if(url==='oron-rich:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {handleUpdate,sendReply,sendPlainText}=await import('../lib/oron/telegram.ts');
const {normalizeAssistantReply,normalizeModelReply,renderTelegramVisual,withoutDeadLinks}=await import('../lib/oron/format.ts');
const {renderTelegramRich,richMessageSize,TELEGRAM_RICH_LIMITS}=await import('../lib/oron/telegram-rich.ts');
const {venuePagePlaces,safeVenuePhoto,VENUE_PAGE_LIMITS}=await import('../lib/oron/venue-public-page.ts');
const {buildVenueCards,VENUE_READ_LIMIT}=await import('../lib/oron/venue-cards.ts');
const {isVenueOwnedImage,archivedBranchPhoto}=await import('../lib/oron/venue-media.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
const NOW=Date.UTC(2026,10,30,4,30);

/* ---------- Fixtures ---------- */
const DISHOOM_HOME='https://www.dishoom.com/';
const DISHOOM_KX='https://www.dishoom.com/kings-cross/';
const DISHOOM_CG='https://www.dishoom.com/covent-garden/';
const DISHOOM_PHOTO='https://cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg';
const DISHOOM_OG=DISHOOM_PHOTO+'?rect=0,87,1200,627&amp;w=1200&amp;h=627&amp;fit=crop&amp;auto=format';
/** The branch page as measured: 1,007,321 bytes, under the 1 MiB page cap. */
const DISHOOM_KX_BYTES=1_007_321;
const FM_HOME='https://www.francomanca.co.uk/';
const FM_CW='https://www.francomanca.co.uk/restaurants/canary-wharf/';
const FM_SOHO='https://www.francomanca.co.uk/restaurants/soho/';
const FM_PHOTO='https://www.francomanca.co.uk/wp-content/uploads/2023/06/Canary-Wharf-moodboard-3.jpg';
const ZEDEL='https://www.brasseriezedel.com/';
const ZEDEL_OG='https://www.brasseriezedel.com/wp-content/uploads/2021/05/Brasserie-Zedel.jpg';
const DELAUNAY='https://www.thedelaunay.com/';
const DELAUNAY_PHOTO='https://www.thedelaunay.com/wp-content/uploads/2026/04/the-delaunay-145-2.jpg';

const head=(url:string,og:Record<string,string>,nodes:unknown[])=>`<!DOCTYPE html><html lang="en-GB"><head><meta charset="UTF-8"><link rel="canonical" href="${url}"/>${Object.entries(og).map(([key,value])=>`<meta property="${key}" content="${value}"/>`).join('')}${nodes.map(node=>`<script type="application/ld+json">${JSON.stringify(node)}</script>`).join('')}</head><body><main><h1>Fixture</h1></main></body></html>`;
const padded=(html:string,bytes:number)=>{const size=new TextEncoder().encode(html).length;return bytes>size+9?html.replace('</body>',`<!--${'x'.repeat(bytes-size-7)}--></body>`):html;};
/** dishoom.com branch page: the Restaurant is a department of the Organization and is named by the branch alone. */
const dishoomBranch=(url:string,branch:string,street:string,postcode:string,image:string|undefined,ogImage=DISHOOM_OG)=>head(url,{'og:title':`Dishoom | Indian Restaurant In ${branch.replace("'",'&#x27;')} | London`,'og:image':ogImage,'og:image:width':'1200','og:image:height':'627'},[
 {'@context':'https://schema.org','@type':'FAQPage',mainEntity:[]},
 {'@context':'https://schema.org','@graph':[{'@type':'WebPage','@id':url+'#webpage',url,name:`Dishoom ${branch}`,primaryImageOfPage:{'@type':'ImageObject',url:image}},{'@type':'Organization',name:'Dishoom Indian Restaurants',url:DISHOOM_HOME,logo:'https://cdn.sanity.io/images/daku84np/production/9a797eca7ee2bd6f644710d59ebd52e7fdedef69-161x18.svg',department:{'@type':'Restaurant',name:branch,url,acceptsReservations:true,...(image?{image}:{}),address:{'@type':'PostalAddress',streetAddress:street,addressLocality:'London',postalCode:postcode,addressCountry:'England'},servesCuisine:'Indian'}}]}]);
const DISHOOM_KX_PAGE=padded(dishoomBranch(DISHOOM_KX,"King's Cross",'5 Stable Street','N1C 4AB',DISHOOM_PHOTO),DISHOOM_KX_BYTES);
const DISHOOM_HOME_PAGE=head(DISHOOM_HOME,{'og:title':'Dishoom | Indian Restaurants','og:image':DISHOOM_OG},[{'@context':'https://schema.org','@type':'Organization',name:'Dishoom Indian Restaurants',url:DISHOOM_HOME}]);
const ZEDEL_PAGE=head(ZEDEL,{'og:type':'website','og:title':'Brasserie Zédel | Restaurant - Bar - Cabaret - Café','og:description':'A Parisian brasserie in Piccadilly','og:url':ZEDEL,'og:image':ZEDEL_OG},[{'@context':'https://schema.org','@type':'Restaurant',name:'Brasserie Zédel',url:ZEDEL,'@id':ZEDEL+'#restaurant',image:'https://www.brasseriezedel.com/wp-content/uploads/2020/02/bg-hero-3.jpg',address:{'@type':'PostalAddress',streetAddress:'20 Sherwood Street',addressLocality:'London',postalCode:'W1F 7ED'},areaServed:['Mayfair','London','Soho']}]);
/** thedelaunay.com: the Open Graph image is a resizing proxy with a query (refused); the JSON-LD image is the site's own file. */
const DELAUNAY_PAGE=head(DELAUNAY,{'og:type':'website','og:title':'European Restaurant in Covent Garden | The Delaunay','og:url':DELAUNAY,'og:image':'https://i0.wp.com/www.thedelaunay.com/wp-content/uploads/2026/05/the-delaunay-362-1-.jpg?fit=1920%2C2879&#038;ssl=1'},[{'@context':'https://schema.org','@type':'Restaurant',name:'The Delaunay',url:DELAUNAY,'@id':DELAUNAY+'#restaurant',image:DELAUNAY_PHOTO,address:{'@type':'PostalAddress',streetAddress:'55 Aldwych',addressLocality:'London',postalCode:'WC2B 4BB'},areaServed:['Covent Garden, London, UK','London, UK']}]);
const TITLES:Record<string,string>={[DISHOOM_KX]:'Dishoom | Indian Restaurant In King’s Cross | North London',[DISHOOM_HOME]:'Dishoom | Indian Restaurants',[DISHOOM_CG]:'Dishoom | Indian Restaurant In Covent Garden',[FM_CW]:'Pizzeria in Canary Wharf | Franco Manca',[FM_HOME]:'Franco Manca | Sourdough Pizza',[FM_SOHO]:'Pizzeria in Soho | Franco Manca',[ZEDEL]:'Brasserie Zédel | Restaurant - Bar - Cabaret - Café',[DELAUNAY]:'The Delaunay | European Restaurant in Covent Garden'};

type PageSpec=string|{html?:string;status?:number;delayMs?:number;waitFor?:Promise<void>;network?:true;redirect?:string};
type Options={synthesis:Data;sources:string[];pages?:Record<string,PageSpec>;rich?:'ok'|'network'|(()=>Response);photo?:'ok'|'reject';env?:Data;router?:(input:string)=>{name:string;arguments:Data}|null};
function fixture(t:Context,options:Options){
 try{t.mock.timers.enable({apis:['Date'],now:NOW});}catch{/* already frozen by an earlier fixture in this test */}
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);CREATE TABLE telegram_updates(id INTEGER PRIMARY KEY,status TEXT NOT NULL,payload TEXT,reply TEXT,attempts INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwx';
 delete environment.TELEGRAM_RICH_REPLIES;Object.assign(environment,options.env??{});t.after(()=>{delete environment.TELEGRAM_RICH_REPLIES;});
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({timeZone:'Europe/London',telegramChatId:'7001',telegramUserId:'9001'}));
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('owner','owner');
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const telegram:{method:string;body:Data}[]=[];const pageRequests:string[]=[];const other:string[]=[];let searches=0,models=0;
 const pageHosts=new Set(Object.keys(options.pages??{}).map(page=>new URL(page).hostname));
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.telegram.org'){
   const method=url.pathname.split('/').pop()!;telegram.push({method,body:body!});
   if(method==='sendChatAction')return Response.json({ok:true,result:true});
   if(method==='sendRichMessage'){
    const mode=options.rich??'ok';
    if(mode==='network')throw new TypeError('fetch failed');
    if(typeof mode==='function')return mode();
    return Response.json({ok:true,result:{message_id:telegram.length}});
   }
   if(method==='sendPhoto')return options.photo==='reject'?Response.json({ok:false,error_code:400,description:'Bad Request: wrong file identifier/HTTP URL specified'},{status:400}):Response.json({ok:true,result:{message_id:telegram.length}});
   if(method==='sendMessage')return Response.json({ok:true,result:{message_id:telegram.length}});
   throw new Error('Unexpected Telegram method '+method);
  }
  if(url.hostname==='api.openai.com'){
   models++;
   if((body?.tools as Data[]|undefined)?.some(tool=>tool.type==='web_search')){
    searches++;const sources=options.sources;
    return Response.json({output:[{type:'web_search_call',action:{sources:sources.map(source=>({title:'Result',url:source}))}},{type:'message',content:[{type:'output_text',text:`Search notes. ${sources[0]}`,annotations:sources.map(source=>({type:'url_citation',title:TITLES[source]??'Result',url:source,start_index:0,end_index:12}))}]}],usage:{input_tokens:20,output_tokens:20}});
   }
   if(body?.tool_choice==='required'&&Array.isArray(body.tools)){const call=options.router?.(String(body.input))??{name:'search_public_web',arguments:{query:String(body.input).slice(0,200)}};return Response.json({output:[{type:'function_call',name:call.name,arguments:JSON.stringify(call.arguments)}],usage:{input_tokens:9,output_tokens:3}});}
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(options.synthesis)}]}],usage:{input_tokens:31,output_tokens:11}});
  }
  if(pageHosts.has(url.hostname)){
   pageRequests.push(url.href);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(init?.method,'GET');
   const found=options.pages![url.href],spec=typeof found==='string'?{html:found}:found;
   if(!spec)return new Response('<html><title>Page not found</title></html>',{status:404,headers:{'content-type':'text/html; charset=UTF-8'}});
   if(spec.waitFor)await spec.waitFor;
   if(spec.delayMs)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,spec.delayMs);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(init.signal!.reason);},{once:true});});
   if(spec.network)throw new TypeError('fetch failed');
   if(spec.redirect)return new Response(null,{status:302,headers:{location:spec.redirect}});
   return new Response(spec.html??'<html></html>',{status:spec.status??200,headers:{'content-type':'text/html; charset=utf-8'}});
  }
  other.push(url.href);throw new Error('Unexpected request '+url.href);
 };
 const traces:Data[]=[],research:string[]=[];const info=console.info;console.info=(...values:unknown[])=>{if(values[0]==='oron.venue_visual')traces.push(JSON.parse(String(values[1])) as Data);if(values[0]==='oron.research_layout')research.push(String(values[1]));};t.after(()=>{console.info=info;});
 const sends=()=>telegram.filter(item=>/^send(?:Message|Photo|RichMessage)$/.test(item.method));
 const status=(id:number)=>(sqlite.prepare('SELECT status FROM telegram_updates WHERE id=?').get(id) as {status:string}|undefined)?.status;
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 return {telegram,sends,pageRequests,other,traces,research,status,actionCount,searches:()=>searches,modelCalls:()=>models};
}
const update=(update_id:number,text:string)=>({update_id,message:{message_id:update_id,text,date:Math.floor(NOW/1000),chat:{id:7001,type:'private'},from:{id:9001,is_bot:false}}});

/* ---------- Documented shapes (core.telegram.org/bots/api: sendRichMessage, InputRichMessage, InputRichBlock*, RichText*) ---------- */
const keys=(value:Data,required:string[],optional:string[]=[])=>{for(const key of required)assert.ok(key in value,`missing ${key} in ${JSON.stringify(value).slice(0,120)}`);for(const key of Object.keys(value))assert.ok(required.includes(key)||optional.includes(key),`undocumented field ${key}`);};
const https=(value:unknown)=>{assert.equal(typeof value,'string');const url=new URL(value as string);assert.equal(url.protocol,'https:');assert.equal(url.username+url.password,'');};
function assertRichText(value:unknown,depth=0):void{
 assert.ok(depth<=16,'nesting');
 if(typeof value==='string'){assert.ok(value.length>0,'empty text');return;}
 if(Array.isArray(value)){assert.ok(value.length>0);for(const part of value)assertRichText(part,depth+1);return;}
 const node=value as Data;
 if(node.type==='bold'){keys(node,['type','text']);assertRichText(node.text,depth+1);return;}
 assert.equal(node.type,'url');keys(node,['type','text','url']);https(node.url);assertRichText(node.text,depth+1);
}
function assertBlock(block:Data,depth=0):void{
 assert.ok(depth<=16,'nesting');
 switch(block.type){
  case 'paragraph':keys(block,['type','text']);assertRichText(block.text);break;
  case 'heading':keys(block,['type','text','size']);assertRichText(block.text);assert.ok(Number.isInteger(block.size)&&(block.size as number)>=1&&(block.size as number)<=6);break;
  case 'list':keys(block,['type','items']);assert.ok((block.items as Data[]).length>0);for(const item of block.items as Data[]){keys(item,['blocks'],['value','type']);if('value' in item||'type' in item){assert.ok(Number.isInteger(item.value));assert.equal(item.type,'1');}assert.ok((item.blocks as Data[]).length>0);for(const child of item.blocks as Data[])assertBlock(child,depth+1);}break;
  case 'photo':{keys(block,['type','photo'],['caption']);const photo=block.photo as Data;keys(photo,['type','media']);assert.equal(photo.type,'photo');https(photo.media);assert.equal(new URL(photo.media as string).search,'','no query on a photo');if(block.caption){keys(block.caption as Data,['text'],['credit']);assertRichText((block.caption as Data).text);}break;}
  case 'slideshow':keys(block,['type','blocks'],['caption']);assert.ok((block.blocks as Data[]).length>=2);for(const child of block.blocks as Data[]){assert.equal(child.type,'photo');assertBlock(child,depth+1);}if(block.caption){keys(block.caption as Data,['text'],['credit']);assertRichText((block.caption as Data).text);}break;
  case 'buttons':keys(block,['type','buttons'],['align']);assert.ok((block.buttons as Data[]).length>=1&&(block.buttons as Data[]).length<=8);for(const button of block.buttons as Data[]){keys(button,['text','url']);assert.equal(typeof button.text,'string');https(button.url);}break;
  case 'table':keys(block,['type','cells'],['is_bordered','is_striped','is_compact','caption']);assert.ok((block.cells as Data[][]).length>=2);for(const row of block.cells as Data[][]){assert.equal(row.length,(block.cells as Data[][])[0].length,'a rectangular table');for(const cell of row){keys(cell,['align','valign'],['text','is_header','colspan','rowspan']);assert.ok(['left','center','right'].includes(cell.align as string)&&['top','middle','bottom'].includes(cell.valign as string));if(cell.text!==undefined)assertRichText(cell.text);if('is_header' in cell)assert.equal(cell.is_header,true);}}break;
  case 'details':keys(block,['type','summary','blocks'],['is_open']);assertRichText(block.summary);assert.ok((block.blocks as Data[]).length>0);for(const child of block.blocks as Data[])assertBlock(child,depth+1);break;
  default:assert.fail(`unexpected block type ${String(block.type)}`);
 }
}
/** The whole request: only documented parameters, blocks only (never html or markdown), and within the documented limits. */
function assertRichRequest(body:Data):Data[]{
 keys(body,['chat_id','rich_message']);assert.equal(body.chat_id,'7001','only the paired owner chat');
 const message=body.rich_message as Data;keys(message,['blocks'],['skip_entity_detection','is_rtl']);assert.equal(message.skip_entity_detection,true);
 const blocks=message.blocks as Data[];assert.ok(Array.isArray(blocks)&&blocks.length>0);for(const block of blocks)assertBlock(block);
 const size=richMessageSize(blocks as never);assert.ok(size.textBytes<=32768&&size.blocks<=500&&size.media<=50);
 return blocks;
}
const plain=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(plain).join(''):plain((value as Data).text);
/** Every piece of visible text in the message, in order. */
function texts(blocks:Data[]):string[]{
 const out:string[]=[];
 const visit=(block:Data)=>{
  if(block.type==='paragraph'||block.type==='heading')out.push(plain(block.text));
  else if(block.type==='list')for(const item of block.items as Data[])(item.blocks as Data[]).forEach(visit);
  else if(block.type==='photo'){if(block.caption)out.push(plain((block.caption as Data).text));}
  else if(block.type==='slideshow'){(block.blocks as Data[]).forEach(visit);if(block.caption)out.push(plain((block.caption as Data).text));}
  else for(const button of block.buttons as Data[])out.push(String(button.text));
 };
 blocks.forEach(visit);return out;
}
/** Every link target in the message: text links, buttons and photos. */
function targets(blocks:Data[]):{links:[string,string][];buttons:[string,string][];photos:[string,string][]}{
 const found={links:[] as [string,string][],buttons:[] as [string,string][],photos:[] as [string,string][]};
 const rich=(value:unknown)=>{if(typeof value==='string')return;if(Array.isArray(value)){value.forEach(rich);return;}const node=value as Data;if(node.type==='url')found.links.push([plain(node.text),String(node.url)]);rich(node.text);};
 const visit=(block:Data)=>{
  if(block.type==='paragraph'||block.type==='heading')rich(block.text);
  else if(block.type==='list')for(const item of block.items as Data[])(item.blocks as Data[]).forEach(visit);
  else if(block.type==='photo')found.photos.push([plain((block.caption as Data).text),String((block.photo as Data).media)]);
  else if(block.type==='slideshow')(block.blocks as Data[]).forEach(visit);
  else for(const button of block.buttons as Data[])found.buttons.push([String(button.text),String(button.url)]);
 };
 blocks.forEach(visit);return found;
}
const noRawImage=(blocks:Data[])=>{const all=texts(blocks).join('\n');assert.doesNotMatch(all,/!\[|\]\(|\.(?:jpe?g|png|webp)\b|cdn\.sanity\.io|wp-content/i,'no raw image address or Markdown in the text');};

/* ---------- Page evidence ---------- */
test('branch page evidence: a chain page that names its place by the branch alone, with its own pinned image store',()=>{
 const places=venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX);
 assert.equal(places.length,1);
 assert.deepEqual({name:places[0].name,address:places[0].address,photo:places[0].photo,food:places[0].food,self:places[0].self},{name:"King's Cross",address:'5 Stable Street, London, N1C 4AB',photo:DISHOOM_PHOTO,food:true,self:true});
 assert.match(places[0].title??'',/^Dishoom \| Indian Restaurant In King's Cross/);
 assert.equal(places[0].photoBackup,undefined,'the Open Graph crop carries a query and is not used');
 // The image store is pinned to one site, one host, one project and dataset, one file-name shape, and no query.
 assert.equal(isVenueOwnedImage(DISHOOM_PHOTO,DISHOOM_KX),true);
 for(const [image,site] of [
  [DISHOOM_PHOTO+'?w=1200',DISHOOM_KX],
  [DISHOOM_PHOTO+'#x',DISHOOM_KX],
  ['https://cdn.sanity.io/images/otherproj/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg',DISHOOM_KX],
  ['https://cdn.sanity.io/images/daku84np/staging/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg',DISHOOM_KX],
  ['https://cdn.sanity.io/images/daku84np/production/logo.jpg',DISHOOM_KX],
  ['https://cdn.sanity.io/images/daku84np/production/9a797eca7ee2bd6f644710d59ebd52e7fdedef69-161x18.svg',DISHOOM_KX],
  ['https://cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-9000x6000.jpg',DISHOOM_KX],
  ['https://cdn.sanity.io/images/daku84np/production/../../x/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg',DISHOOM_KX],
  ['https://evil.cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg',DISHOOM_KX],
  ['http://cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg',DISHOOM_KX],
  [DISHOOM_PHOTO,'https://www.notdishoom.com/kings-cross/'],
  [DISHOOM_PHOTO,'https://www.pergolacanarywharf.co.uk/'],
  ['https://images.unsplash.com/photo-1.jpg',DISHOOM_KX],
 ] as const)assert.equal(isVenueOwnedImage(image,site),false,image+' on '+site);
 assert.equal(safeVenuePhoto(DISHOOM_PHOTO,'https://www.pergolacanarywharf.co.uk/'),null,'another site cannot use the store');
 // The archived record is one branch of one site.
 assert.deepEqual(archivedBranchPhoto('www.francomanca.co.uk',branch=>branch==='canarywharf'),{label:'Canary Wharf',website:FM_HOME,photo:FM_PHOTO});
 assert.equal(archivedBranchPhoto('www.francomanca.co.uk',branch=>branch==='soho'),null);
 assert.equal(archivedBranchPhoto('francomanca.example',()=>true),null);
});

/* ---------- One venue ---------- */
const DISHOOM_ASK='Would you recommend Dishoom King’s Cross for dinner? Show a photo, its official website and a map';
const dishoomReply={summary:'Yes, Dishoom King’s Cross is a strong pick: Bombay comfort food in a big converted transit shed, and the house black daal is the thing to order',sections:[],sources:[{title:'Dishoom King’s Cross',url:DISHOOM_KX}],followUp:null};
const dishoomSources=[DISHOOM_KX,DISHOOM_HOME,DISHOOM_CG,'https://www.tripadvisor.co.uk/Restaurant_Review-dishoom'];

test('Dishoom King’s Cross: one rich message with the branch heading, its own photo, the reason, and Website and Map buttons',async t=>{
 const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE,[DISHOOM_HOME]:DISHOOM_HOME_PAGE}});
 await handleUpdate(update(1,DISHOOM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],'exactly one message, sent once');
 const blocks=assertRichRequest(f.sends()[0].body);
 assert.deepEqual(blocks.map(block=>block.type),['heading','photo','paragraph','buttons']);
 const found=targets(blocks);
 assert.deepEqual(found.links,[['Dishoom King’s Cross',DISHOOM_KX]],'the heading is the verified name, linked to the branch page');
 assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]],'the branch page’s own image, with no crop query, labelled with the venue');
 assert.deepEqual(found.buttons.map(([label])=>label),['Website','Map']);
 assert.equal(found.buttons[0][1],DISHOOM_KX);
 assert.equal(decodeURIComponent(found.buttons[1][1]).replace(/\+/g,' '),'https://www.google.com/maps/search/?api=1&query=Dishoom King\'s Cross, 5 Stable Street, London, N1C 4AB');
 assert.equal(plain(blocks[2].text),dishoomReply.summary,'the reason is kept whole');
 noRawImage(blocks);
 assert.deepEqual(f.pageRequests,[DISHOOM_KX],'one read: the branch page from the search results, not the home page or another branch');
 assert.deepEqual(f.other,[],'the image itself is never fetched by Oron');
 assert.equal(f.actionCount(),0,'a recommendation prepares no booking or approval');
 assert.equal(f.status(1),'done');
 assert.equal(f.traces[0].state,'card_with_photo');assert.equal(f.traces[0].pageBytes,DISHOOM_KX_BYTES);assert.ok((f.traces[0].pageBytes as number)<=VENUE_PAGE_LIMITS.pageBytes);
 assert.doesNotMatch(JSON.stringify(f.traces),/dishoom|stable|https?:/i,'the trace holds no name, address or URL');
});

for(const [label,pages,sources,state] of [
 ['only a sibling branch page is in the results',{[DISHOOM_CG]:dishoomBranch(DISHOOM_CG,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO),[DISHOOM_HOME]:DISHOOM_HOME_PAGE},[DISHOOM_CG,DISHOOM_HOME],null],
 ['only the brand home page is in the results',{[DISHOOM_HOME]:DISHOOM_HOME_PAGE},[DISHOOM_HOME],null],
 ['the branch page declares a different branch',{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,'Shoreditch','7 Boundary Street','E2 7JE',DISHOOM_PHOTO)},dishoomSources,'place_not_declared'],
 ['the branch page declares the place as another page’s',{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,"King's Cross",'5 Stable Street','N1C 4AB',DISHOOM_PHOTO).replace(`"name":"King's Cross","url":"${DISHOOM_KX}"`,`"name":"King's Cross","url":"${DISHOOM_CG}"`)},dishoomSources,'place_not_declared'],
 ['the branch page declares two addresses',{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,"King's Cross",'5 Stable Street','N1C 4AB',DISHOOM_PHOTO).replace('</head>',`<script type="application/ld+json">${JSON.stringify({'@type':'Restaurant',name:"King's Cross",url:DISHOOM_KX,address:{streetAddress:'1 Other Street',postalCode:'N1 9AA'}})}</script></head>`)},dishoomSources,'place_ambiguous'],
 ['the branch page redirects to a sibling',{[DISHOOM_KX]:{redirect:DISHOOM_CG},[DISHOOM_CG]:dishoomBranch(DISHOOM_CG,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO)},dishoomSources,'place_not_declared'],
 ['the branch page is not found',{[DISHOOM_HOME]:DISHOOM_HOME_PAGE},dishoomSources,'page_unavailable'],
] as const){
 test(`fail closed, no photo, map or card: ${label}`,async t=>{
  const f=fixture(t,{synthesis:dishoomReply,sources:[...sources],pages});
  await handleUpdate(update(2,DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendMessage'],'the answer still goes out once, as text');
  const sent=f.sends()[0].body;
  assert.match(String(sent.text),/^Yes, Dishoom King’s Cross is a strong pick/);assert.equal(sent.reply_markup,undefined);
  assert.deepEqual(sent.link_preview_options,{is_disabled:true});
  assert.deepEqual((sent.entities as Data[]).filter(entity=>entity.type==='text_link'),[],'the venue the owner named gets no link without its own branch evidence');
  if(state)assert.equal(f.traces[0].state,state);
 });
}

test('rejected image addresses on a verified branch page: links and map still go out rich, with no photo',async t=>{
 for(const [id,image] of [[3,'https://cdn.sanity.io/images/otherproj/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg'],[4,DISHOOM_OG.replace(/&amp;/g,'&')],[5,'https://images.unsplash.com/photo-1.jpg'],[6,undefined]] as const){
  const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,"King's Cross",'5 Stable Street','N1C 4AB',image)}});
  await handleUpdate(update(id,DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
  const blocks=assertRichRequest(f.sends()[0].body);
  assert.deepEqual(blocks.map(block=>block.type),['heading','paragraph','buttons'],String(image));
  assert.deepEqual(targets(blocks).photos,[]);assert.equal(f.traces[0].state,'card_no_photo');
 }
});

/* ---------- Franco Manca Canary Wharf: the branch page is gone ---------- */
const FM_ASK='Is Franco Manca Canary Wharf any good for pizza? Send a photo of that branch';
const fmReply={summary:'Franco Manca Canary Wharf is a solid, cheap sourdough pizza stop by the Crossrail station, with pizzas from about £9',sections:[],sources:[{title:'Franco Manca',url:FM_CW}],followUp:null};

test('Franco Manca Canary Wharf, branch page answers 404: the pinned first-party branch photo, no dead link, no map, no claim it is open',async t=>{
 const f=fixture(t,{synthesis:fmReply,sources:[FM_CW,FM_HOME,'https://www.timeout.com/london/restaurants/franco-manca'],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(10,FM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks);
 assert.deepEqual(blocks.map(block=>block.type),['heading','photo','paragraph','buttons']);
 assert.deepEqual(found.photos,[['Franco Manca Canary Wharf, archived official photo',FM_PHOTO]]);
 assert.deepEqual(found.links,[['Franco Manca Canary Wharf',FM_HOME]]);assert.deepEqual(found.buttons,[['Website',FM_HOME]]);
 assert.ok(!JSON.stringify(f.sends()[0].body).includes('/restaurants/canary-wharf'),'the page that answered 404 is not linked anywhere');
 assert.equal(plain(blocks[2].text),fmReply.summary,'nothing is added about opening hours or whether it is open');
 assert.deepEqual(f.pageRequests,[FM_CW]);assert.deepEqual(f.other,[]);
 assert.equal(f.traces[0].state,'card_archived_photo');assert.equal(f.traces[0].page,'http_404');
});

for(const [label,spec,ask,sources] of [
 ['the page read fails without an answer',{network:true as const},FM_ASK,[FM_CW,FM_HOME]],
 ['the page answers 500',{status:500},FM_ASK,[FM_CW,FM_HOME]],
 ['the page answers 403 (a bot check)',{status:403},FM_ASK,[FM_CW,FM_HOME]],
 ['the page is a 200 shell that declares nothing',{html:'<html><title>Just a moment</title></html>'},FM_ASK,[FM_CW,FM_HOME]],
 ['no photo was asked for',undefined,'Is Franco Manca Canary Wharf any good for pizza?',[FM_CW,FM_HOME]],
 ['another branch was asked about',undefined,'Is Franco Manca Soho any good for pizza? Send a photo of that branch',[FM_SOHO,FM_HOME]],
 ['only the brand home page is in the results',undefined,FM_ASK,[FM_HOME]],
] as const){
 test(`Franco Manca, no archived photo when ${label}: truthful text, no photo`,async t=>{
  const f=fixture(t,{synthesis:{...fmReply,summary:fmReply.summary.replace('Canary Wharf',ask.includes('Soho')?'Soho':'Canary Wharf')},sources:[...sources],pages:{[FM_HOME]:'<html></html>',...(spec?{[FM_CW]:spec}:{})}});
  await handleUpdate(update(11,ask));
  assert.equal(f.sends().length,1);
  assert.ok(!JSON.stringify(f.sends()[0].body).includes('moodboard'),'the pinned image is not used');
  assert.notEqual(f.sends()[0].method,'sendPhoto');
  assert.ok(!JSON.stringify(f.sends()[0].body).includes('/restaurants/'),'no unverified branch page is linked');
 });
}

/* ---------- Several venues ---------- */
const BOTH_ASK='Compare Dishoom King’s Cross and Franco Manca Canary Wharf for a cheap dinner, with a photo of each and their websites';
const bothReply={summary:'Both work for a cheap dinner, and they are quite different',sections:[{title:'Picks',items:['Franco Manca Canary Wharf: sourdough pizza from about £9, quick and casual','Dishoom King’s Cross: Bombay comfort food, busier and pricier, worth it for the black daal','Tayyabs: no official site found, cash-friendly Punjabi grill']}],sources:[],followUp:'Want me to check walk-in times?'};
const bothSources=[DISHOOM_KX,DISHOOM_HOME,FM_CW,FM_HOME,'https://www.timeout.com/london/restaurants/cheap-eats'];

test('two named branches: one message, an ordered shortlist, and a slideshow whose numbered captions match each venue',async t=>{
 const f=fixture(t,{synthesis:bothReply,sources:bothSources,pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE,[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(20,BOTH_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],'one message');
 const blocks=assertRichRequest(f.sends()[0].body);
 assert.deepEqual(blocks.map(block=>block.type),['paragraph','slideshow','paragraph','list','paragraph','list']);
 // Slides are in the order the reply names the venues, each labelled with its own venue and number.
 const slideshow=blocks[1],slides=(slideshow.blocks as Data[]).map(slide=>[plain((slide.caption as Data).text),String((slide.photo as Data).media)]);
 assert.deepEqual(slides,[['1. Franco Manca Canary Wharf, archived official photo',FM_PHOTO],['2. Dishoom King’s Cross',DISHOOM_PHOTO]]);
 assert.equal(plain((slideshow.caption as Data).text),'1. Franco Manca Canary Wharf, archived official photo · 2. Dishoom King’s Cross','the slideshow caption lists the same labels in slide order');
 // The venue list is numbered with the documented ordered-list fields, in the same order as the labels.
 const venues=(blocks[5].items as Data[]);
 assert.deepEqual(venues.map(item=>[item.value,item.type,plain((item.blocks as Data[])[0].text)]),[[1,'1','Franco Manca Canary Wharf: Website'],[2,'1','Dishoom King’s Cross: Website · Map']]);
 const found=targets(blocks);
 assert.deepEqual(found.links.filter(([label])=>label==='Website'||label==='Map').map(([label,url])=>[label,url.split('?')[0]]),[['Website',FM_HOME],['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/']]);
 assert.deepEqual(found.links.filter(([label])=>/Franco|Dishoom/.test(label)),[['Franco Manca Canary Wharf',FM_HOME],['Dishoom King’s Cross',DISHOOM_KX]],'each name is linked once, where the reply says it');
 assert.deepEqual(found.buttons,[],'no unlabelled buttons on a shortlist');
 // Every recommendation and detail stays visible, including the one with no site and no photo.
 const all=texts(blocks).join('\n');
 for(const fact of [bothReply.summary,'Picks','sourdough pizza from about £9, quick and casual','Bombay comfort food, busier and pricier, worth it for the black daal','Tayyabs: no official site found, cash-friendly Punjabi grill','Want me to check walk-in times?'])assert.ok(all.includes(fact),fact);
 noRawImage(blocks);
 assert.deepEqual([...f.pageRequests].sort(),[FM_CW,DISHOOM_KX].sort(),'each venue page is read once');
 assert.equal(f.traces[0].state,'shortlist_with_photos');assert.equal(f.traces[0].photos,2);assert.equal(f.traces[0].pages,2);
});

test('a named multiline shortlist row is rendered once: its name keeps its link',()=>{
 const reply=normalizeAssistantReply({summary:'Two picks',sections:[{title:'Picks',items:['Dishoom King’s Cross\nBombay comfort food\n5 Stable Street','Late bar\nOpen until 1am']}],sources:[],followUp:null,venueCards:[{name:'Dishoom King’s Cross',website:DISHOOM_KX,photo:DISHOOM_PHOTO,listed:true},{name:'Franco Manca',website:FM_HOME,listed:true}]});
 const rich=renderTelegramRich(reply)!;const blocks=rich.blocks as unknown as Data[];
 const rows=((blocks.find(block=>block.type==='list')!.items as Data[])[0].blocks as Data[]);
 assert.deepEqual(rows[0].text,{type:'url',text:{type:'bold',text:'Dishoom King’s Cross'},url:DISHOOM_KX},'the first row is the linked name');
 assert.deepEqual(rows.slice(1).map(row=>row.text),['Bombay comfort food','5 Stable Street']);
 const second=((blocks.find(block=>block.type==='list')!.items as Data[])[1].blocks as Data[]);
 assert.deepEqual(second[0].text,{type:'bold',text:'Late bar'},'a title row with no venue is bold');
 assert.deepEqual(targets(blocks).photos,[['1. Dishoom King’s Cross',DISHOOM_PHOTO]],'one verified photo of a list is a single labelled photo, not a slideshow, and a venue the reply does not name gets nothing');
});

test('a fast verified photo survives beside a slow page and an unavailable one: one labelled photo, every venue still in the text',{timeout:12_000},async t=>{
 const reply={summary:'Three options',sections:[{title:'Picks',items:['Dishoom King’s Cross: Bombay comfort food','The Delaunay: grand European café','Brasserie Zédel: cheap French prix fixe']}],sources:[],followUp:null};
 const slowPage=Promise.withResolvers<void>();t.after(()=>slowPage.resolve());
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_KX,DELAUNAY,ZEDEL],pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE,[DELAUNAY]:{html:DELAUNAY_PAGE,waitFor:slowPage.promise},[ZEDEL]:{status:503}}});
 // Keep the slow response pending until the reply is sent, even when the runner is busy.
 await handleUpdate(update(30,'Recommend a few restaurants for dinner in London with photos and websites'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks);
 assert.deepEqual(found.photos,[['1. Dishoom King’s Cross',DISHOOM_PHOTO]],'the photo already verified is kept, labelled, and never stands for the list');
 assert.ok(!blocks.some(block=>block.type==='slideshow'));
 const all=texts(blocks).join('\n');for(const fact of reply.sections[0].items)assert.ok(all.includes(fact),fact);
 assert.deepEqual(found.links.filter(([label])=>/Delaunay|Zédel/.test(label)),[['The Delaunay',DELAUNAY],['Brasserie Zédel',ZEDEL]],'the others keep their search-result links');
 assert.equal(f.traces[0].pages,3);assert.equal(f.traces[0].pagesDone,2);assert.equal(f.traces[0].state,'shortlist_with_photos');
 assert.ok(f.pageRequests.length<=VENUE_READ_LIMIT);
});

test('shortlist reads are bounded: at most three pages, in parallel, one request each',async t=>{
 const names=['Alphaeatery','Betabistro','Gammagrill','Deltadiner','Epsiloncafe'];
 const site=(name:string)=>`https://www.${name.toLowerCase()}.co.uk/`;
 const reply={summary:'Five options',sections:[{title:'Picks',items:names.map(name=>`${name}: good value`)}],sources:[],followUp:null};
 const pages=Object.fromEntries(names.map(name=>[site(name),{delayMs:150,html:head(site(name),{},[{'@type':'Restaurant',name,url:site(name),image:site(name)+'room.jpg',address:{streetAddress:'1 High Street',postalCode:'E1 1AA'}}])}]));
 const f=fixture(t,{synthesis:reply,sources:names.map(site),pages});
 const began=performance.now();
 await handleUpdate(update(31,'Recommend five cheap restaurants with photos'));
 assert.equal(f.pageRequests.length,3);assert.equal(new Set(f.pageRequests).size,3);
 assert.ok(performance.now()-began<1000,'three 150 ms reads run together, not one after another');
 const blocks=assertRichRequest(f.sends()[0].body);
 assert.equal((blocks.find(block=>block.type==='slideshow')!.blocks as Data[]).length,3);
 assert.equal(targets(blocks).links.filter(([label])=>names.includes(label)).length,5,'the unread venues keep their name links');
});

/* ---------- Existing venues stay correct ---------- */
test('Brasserie Zédel and The Delaunay still verify, now as rich messages',async t=>{
 const zedel=fixture(t,{synthesis:{summary:'Yes, it’s a good pick for classic French food near Piccadilly Circus, with a grand, lively Art Deco dining room',sections:[{title:'Photo',items:['![Brasserie Zédel dining room](https://prod-pics.guide.michelin.com/api/public/content/e73215f092654ff1bf6f11475c4ea81b.jpeg?format=webp&h=500&w=500)']},{title:'Links',items:[`Official website: ${ZEDEL}`,'Google Maps: https://www.google.com/maps/search/?api=1&query=Brasserie+Z%C3%A9del']}],sources:[],followUp:null},sources:[ZEDEL,'https://guide.michelin.com/gb/en/greater-london/london/restaurant/brasserie-zedel'],pages:{[ZEDEL]:ZEDEL_PAGE}});
 await handleUpdate(update(40,'Would you recommend Brasserie Zédel for French food near Piccadilly Circus? Keep it short and show an inline photo of the restaurant, its official website and a map.'));
 let blocks=assertRichRequest(zedel.sends()[0].body),found=targets(blocks);
 assert.deepEqual(zedel.sends().map(item=>item.method),['sendRichMessage']);
 assert.deepEqual(found.photos,[['Brasserie Zédel',ZEDEL_OG]],'the official same-page Open Graph photo, never the guide’s');
 assert.deepEqual(found.links,[['Brasserie Zédel',ZEDEL]]);assert.deepEqual(found.buttons.map(([label])=>label),['Website','Map']);
 assert.match(decodeURIComponent(found.buttons[1][1]).replace(/\+/g,' '),/20 Sherwood Street/);
 assert.equal(texts(blocks).filter(text=>text==='Brasserie Zédel').length,2,'the name is the heading and the photo label, not a repeated first line');
 noRawImage(blocks);assert.ok(!JSON.stringify(blocks).includes('michelin'));
 const delaunay=fixture(t,{synthesis:{summary:'The Delaunay is a grand European café-restaurant on Aldwych, good for a pre-theatre dinner',sections:[],sources:[],followUp:null},sources:[DELAUNAY,'https://www.tripadvisor.co.uk/Restaurant_Review-the-delaunay'],pages:{[DELAUNAY]:DELAUNAY_PAGE}});
 await handleUpdate(update(41,'Is The Delaunay good for dinner? Send its official link and a photo'));
 assert.deepEqual(delaunay.sends().map(item=>item.method),['sendRichMessage']);
 blocks=assertRichRequest(delaunay.sends()[0].body);found=targets(blocks);
 assert.deepEqual(found.photos,[['The Delaunay',DELAUNAY_PHOTO]],'the site’s own JSON-LD image; the resizing-proxy Open Graph image is refused');
 assert.deepEqual(found.links,[['The Delaunay',DELAUNAY]]);assert.match(decodeURIComponent(found.buttons[1][1]).replace(/\+/g,' '),/55 Aldwych/);
});

/* ---------- Preferences ---------- */
test('photo and link preferences: no photos keeps links, no links keeps only the photo, text only stays plain, sources only on request',async t=>{
 const pages={[DISHOOM_KX]:DISHOOM_KX_PAGE};
 let f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages});
 await handleUpdate(update(50,'Would you recommend Dishoom King’s Cross for dinner? Its official website and a map, no photos'));
 let blocks=assertRichRequest(f.sends()[0].body);
 assert.deepEqual(blocks.map(block=>block.type),['heading','paragraph','buttons']);assert.deepEqual(targets(blocks).photos,[]);
 assert.ok(!JSON.stringify(f.sends()[0].body).includes('sanity'));

 f=fixture(t,{synthesis:{...dishoomReply,summary:dishoomReply.summary+`. Menu: https://www.dishoom.com/menus/ and site ${DISHOOM_KX}`},sources:dishoomSources,pages});
 await handleUpdate(update(51,'Would you recommend Dishoom King’s Cross for dinner? Show a photo, no links'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 blocks=assertRichRequest(f.sends()[0].body);
 assert.deepEqual(blocks.map(block=>block.type),['heading','photo','paragraph']);
 const found=targets(blocks);assert.deepEqual(found.links,[]);assert.deepEqual(found.buttons,[]);assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]]);
 assert.doesNotMatch(texts(blocks).join('\n'),/https?:\/\/|dishoom\.com/i,'no address is left for Telegram to make clickable');
 assert.equal((f.sends()[0].body.rich_message as Data).skip_entity_detection,true);

 f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages});
 await handleUpdate(update(52,'Would you recommend Dishoom King’s Cross for dinner? Text only, no links and no photos'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage'],'both declined: the plain path, which is also the owner’s per-message opt-out');
 assert.deepEqual((f.sends()[0].body.entities as Data[]).filter(entity=>entity.type==='text_link'),[]);assert.equal(f.sends()[0].body.reply_markup,undefined);

 f=fixture(t,{synthesis:{...dishoomReply,sources:[{title:'Dishoom King’s Cross',url:DISHOOM_KX},{title:'Time Out review',url:'https://www.timeout.com/london/restaurants/dishoom-kings-cross'}]},sources:[...dishoomSources,'https://www.timeout.com/london/restaurants/dishoom-kings-cross'],pages});
 await handleUpdate(update(53,DISHOOM_ASK));
 assert.ok(!texts(assertRichRequest(f.sends()[0].body)).includes('Sources'),'no source list by default');
 f=fixture(t,{synthesis:{...dishoomReply,sources:[{title:'Dishoom King’s Cross',url:DISHOOM_KX},{title:'Time Out review',url:'https://www.timeout.com/london/restaurants/dishoom-kings-cross'}]},sources:[...dishoomSources,'https://www.timeout.com/london/restaurants/dishoom-kings-cross'],pages});
 await handleUpdate(update(54,DISHOOM_ASK+', with source links'));
 blocks=assertRichRequest(f.sends()[0].body);
 assert.ok(texts(blocks).includes('Sources'));
 assert.deepEqual(targets(blocks).links.slice(1),[['Time Out review','https://www.timeout.com/london/restaurants/dishoom-kings-cross']],'the venue’s own page is not repeated as a source');
});

/* ---------- Text safety and limits ---------- */
test('multilingual and long text: every character kept as written, ordinary links kept, and an oversize reply stays on the split-text path',async t=>{
 const card={name:'Café Ünïcode 小館',website:'https://www.cafeunicode.co.uk/',map:'https://www.google.com/maps/search/?api=1&query=Caf%C3%A9+%C3%9Cn%C3%AFcode',menu:'https://www.cafeunicode.co.uk/menu/',booking:'https://www.cafeunicode.co.uk/book/',photo:'https://www.cafeunicode.co.uk/room.jpg'};
 const summary='Café Ünïcode 小館 は静かで 🍜 おすすめ، مطعم جيد <b>not markup</b> & [x](y) 5 * 3 = 15';
 const reply={summary,sections:[{title:'Détails',items:['Ouvert 12h–23h\nPrix: 15–25 £','Menu du jour: https://www.cafeunicode.co.uk/menu/today (changes daily)']}],sources:[],followUp:'¿Reservo? I can’t book here',venueCards:[card]};
 const rich=renderTelegramRich(reply)!;const blocks=rich.blocks as unknown as Data[];
 for(const block of blocks)assertBlock(block);
 const all=texts(blocks);
 assert.ok(all.includes(summary),'the summary is carried as plain text: nothing is parsed as markup');
 for(const fact of ['Détails','Ouvert 12h–23h','Prix: 15–25 £','¿Reservo? I can’t book here'])assert.ok(all.includes(fact),fact);
 assert.deepEqual(targets(blocks).buttons,[['Website',card.website],['Map',card.map],['Menu',card.menu],['Book',card.booking]],'Book is only a link to the venue’s booking page');
 assert.deepEqual(targets(blocks).links.filter(([label])=>label.startsWith('https://')),[['https://www.cafeunicode.co.uk/menu/today','https://www.cafeunicode.co.uk/menu/today']],'a distinct page the reply spells out stays, as a link');
 assert.equal(JSON.stringify(rich).includes('callback_data'),false,'no button performs an action');
 // Size is counted in UTF-8 bytes, so multi-byte text can never slip past the limit.
 assert.equal(richMessageSize([{type:'paragraph',text:'小館🍜'}]).textBytes,10);
 const chunk='細部 '.repeat(1300).trim();
 const long={...reply,sections:[{title:'長い',items:[chunk+' 一',chunk+' 二',chunk+' 三',chunk+' 四']}]};
 assert.ok(new TextEncoder().encode(long.sections[0].items.join('')).length>TELEGRAM_RICH_LIMITS.textBytes);
 assert.equal(renderTelegramRich(long),null,'over the documented text limit: not sent rich');
 // Over the webhook the same size of reply goes out in full on the existing split-text path.
 const f=fixture(t,{synthesis:{...dishoomReply,sections:long.sections},sources:dishoomSources,pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE}});
 await handleUpdate(update(60,DISHOOM_ASK));
 assert.ok(f.sends().length>1&&f.sends().every(item=>item.method==='sendMessage'));
 const sent=f.sends().map(item=>String(item.body.text)).join('');
 assert.equal((sent.match(/細部/g)??[]).length,1300*4,'nothing is cut off');for(const mark of ['一','二','三','四'])assert.ok(sent.includes(' '+mark));
});

test('model output cannot carry venue cards into a rich message, and a card’s fields are validated',async t=>{
 const forged={summary:'Here is a place',sections:[],sources:[],followUp:null,venueCards:[{name:'place',website:'https://attacker.example/',photo:'https://attacker.example/x.jpg',listed:true}]};
 assert.equal(normalizeModelReply(forged).venueCards,undefined);
 assert.equal(renderTelegramRich(normalizeModelReply(forged)),null,'no cards: not a rich reply');
 for(const card of [
  {name:'Dishoom',website:DISHOOM_KX,photo:DISHOOM_PHOTO+'?w=1'},
  {name:'Dishoom',website:'https://www.other.example/',photo:DISHOOM_PHOTO},
  {name:'Dishoom',website:DISHOOM_KX,menu:'https://attacker.example/menu/'},
  {name:'Dishoom',website:DISHOOM_KX,menu:'javascript:alert(1)'},
  {name:'Dishoom',website:DISHOOM_KX,map:'https://maps.attacker.example/'},
 ])assert.throws(()=>normalizeAssistantReply({summary:'x',sections:[],sources:[],followUp:null,venueCards:[card]}),TypeError,JSON.stringify(card));
 const f=fixture(t,{synthesis:forged,sources:['https://www.tripadvisor.co.uk/x']});
 await handleUpdate(update(61,'recommend a restaurant for dinner with a photo'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage']);assert.ok(!JSON.stringify(f.sends()[0].body).includes('attacker'));
});

/* ---------- Delivery ---------- */
const richPages={[DISHOOM_KX]:DISHOOM_KX_PAGE};
for(const [label,rich] of [
 ['HTTP 400 Bad Request',()=>Response.json({ok:false,error_code:400,description:'Bad Request: can\'t parse rich message'},{status:400})],
 ['HTTP 404 (the method is unknown to this API server)',()=>Response.json({ok:false,error_code:404,description:'Not Found'},{status:404})],
 ['HTTP 200 body with ok:false and error_code 400',()=>Response.json({ok:false,error_code:400,description:'Bad Request'})],
] as const){
 test(`Telegram explicitly refuses the rich message (${label}): the same turn goes out once the existing way`,async t=>{
  const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,rich});
  await handleUpdate(update(70,DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage','sendPhoto'],'one rich call, then one photo with caption');
  const legacy=f.sends()[1].body;
  assert.equal(legacy.photo,DISHOOM_PHOTO);assert.match(String(legacy.caption),/^Yes, Dishoom King’s Cross is a strong pick/);
  assert.deepEqual((((legacy.reply_markup as Data).inline_keyboard as Data[][])[0]).map(button=>button.text),['Map']);
  assert.equal(f.status(70),'done');assert.equal(f.searches(),1,'the answer is not generated again');
 });
}
test('the rich message and then the photo are both refused: one text message with link previews off, three sends at most',async t=>{
 const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,rich:()=>Response.json({ok:false,error_code:400,description:'Bad Request'},{status:400}),photo:'reject'});
 await handleUpdate(update(71,DISHOOM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage','sendPhoto','sendMessage']);
 assert.deepEqual(f.sends()[2].body.link_preview_options,{is_disabled:true});
});
for(const [label,rich] of [
 ['network failure or timeout','network'],
 ['unreadable body',()=>new Response('<html>',{status:200})],
 ['HTTP 200 with {}',()=>Response.json({})],
 ['HTTP 200 with a result but no ok',()=>Response.json({result:{message_id:1}})],
 ['HTTP 502 with ok:false',()=>Response.json({ok:false,error_code:502,description:'Bad Gateway'},{status:502})],
 ['HTTP 400 with a 5xx error_code',()=>Response.json({ok:false,error_code:500},{status:400})],
 ['HTTP 400 with valid JSON missing ok',()=>Response.json({error_code:400},{status:400})],
 ['a redirect',()=>new Response(null,{status:302,headers:{location:'https://example.com/'}})],
] as const){
 test(`uncertain rich delivery (${label}) is never followed by a photo or text send, and a redelivered update does not send again`,async t=>{
  const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,rich:rich as Options['rich']});
  await handleUpdate(update(72,DISHOOM_ASK)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
  assert.equal(f.status(72),'uncertain');
  await handleUpdate(update(72,DISHOOM_ASK)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],'no replay');
  assert.equal(f.searches(),1);
 });
}
for(const [label,code] of [['a rate limit (429, retry_after)',429],['a blocked bot (403)',403],['a bad token (401)',401]] as const){
 test(`${label} on the rich message is not a format problem: no fallback send in this turn`,async t=>{
  const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,rich:()=>Response.json({ok:false,error_code:code,description:'Refused',...(code===429?{parameters:{retry_after:5}}:{})},{status:code})});
  await handleUpdate(update(73,DISHOOM_ASK)).catch(()=>undefined);
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],'Telegram refused the send itself; the photo or text path would be refused the same way');
  assert.notEqual(f.status(73),'done');
 });
}
test('a duplicate webhook update is answered and sent once',async t=>{
 const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages});
 await handleUpdate(update(74,DISHOOM_ASK));await handleUpdate(update(74,DISHOOM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);assert.equal(f.searches(),1);
});
test('the deployment switch: TELEGRAM_RICH_REPLIES=off keeps the photo/text path with no webhook change',async t=>{
 for(const value of ['off','0','false','No']){
  const f=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,env:{TELEGRAM_RICH_REPLIES:value}});
  await handleUpdate(update(75,DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendPhoto'],value);
 }
 const on=fixture(t,{synthesis:dishoomReply,sources:dishoomSources,pages:richPages,env:{TELEGRAM_RICH_REPLIES:'on'}});
 await handleUpdate(update(76,DISHOOM_ASK));
 assert.deepEqual(on.sends().map(item=>item.method),['sendRichMessage']);
});

/* ---------- Everything else stays on its existing path ---------- */
test('greetings, scheduled and notification sends never use a rich message; a public web answer never shows an unreturned source',async t=>{
 const f=fixture(t,{synthesis:{summary:'Three things today',sections:[{title:'Agenda',items:['Standup\n09:30\nRoom 2','Lunch with Sam\n12:30']}],sources:[{title:'Calendar',url:'https://calendar.google.com/'}],followUp:null},sources:['https://www.bbc.co.uk/news'],router:input=>/news/.test(input)?null:{name:'reply_directly',arguments:{reply:'hey'}}});
 await handleUpdate(update(80,'hi'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage']);assert.equal(f.modelCalls(),1,'a greeting is one router call');assert.equal(f.searches(),0);assert.deepEqual(f.pageRequests,[]);
 await handleUpdate(update(81,'what is on the news today'));
 // A structured public web answer is laid out natively from the search itself; a source the search did not return is never shown.
 assert.deepEqual(f.sends().map(item=>item.method),['sendMessage','sendRichMessage']);
 assert.ok(!JSON.stringify(f.sends()[1].body).includes('calendar.google.com'),'an unreturned source is not offered');
 // Scheduled jobs and check-ins call sendReply without the rich option, and notifications use plain text.
 const card={name:'Dishoom King’s Cross',website:DISHOOM_KX,photo:DISHOOM_PHOTO,map:'https://www.google.com/maps/search/?api=1&query=Dishoom'};
 await sendReply('owner',{summary:'Dishoom King’s Cross is booked for tonight',sections:[],sources:[],followUp:null,venueCards:[card]});
 await sendPlainText('owner','Reminder: dinner at 7');
 assert.deepEqual(f.sends().slice(2).map(item=>item.method),['sendPhoto','sendMessage']);
 assert.ok(!f.sends().slice(2).some(item=>item.method==='sendRichMessage'));
 // The existing renderer is unchanged for one venue, and never shows a listed venue's photo or buttons.
 const lone=renderTelegramVisual({summary:'Dishoom King’s Cross is good',sections:[],sources:[],followUp:null,venueCards:[card]});
 assert.equal(lone.photo,DISHOOM_PHOTO);assert.deepEqual(lone.buttons.map(button=>button.text),['Map']);
 const listed=renderTelegramVisual({summary:'Dishoom King’s Cross is good',sections:[],sources:[],followUp:null,venueCards:[{...card,listed:true}]});
 assert.equal(listed.photo,null);assert.deepEqual(listed.buttons,[]);assert.deepEqual(listed.entities.filter(entity=>entity.type==='text_link').map(entity=>entity.url),[DISHOOM_KX]);
});

test('buildVenueCards: a shortlist is first-party only, capped, and each card is marked as one of several',()=>{
 const evidence={urls:[DISHOOM_KX,DISHOOM_HOME,DISHOOM_CG,FM_CW,FM_HOME],citations:Object.entries(TITLES).map(([url,title])=>({url,title}))};
 const first=buildVenueCards({reply:bothReply as never,message:BOTH_ASK,evidence});
 assert.deepEqual(first.readUrls,[DISHOOM_KX,FM_CW]);assert.equal(first.state,'not_single');
 assert.deepEqual(first.cards,[],'venues the owner named get nothing before their own pages are read');
 const places=venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX);
 const second=buildVenueCards({reply:bothReply as never,message:BOTH_ASK,evidence,places,gone:[FM_CW]});
 assert.deepEqual(second.cards.map(card=>[card.name,card.website,card.photo,!!card.map,card.listed]),[['Dishoom King’s Cross',DISHOOM_KX,DISHOOM_PHOTO,true,true],['Franco Manca Canary Wharf',FM_HOME,FM_PHOTO,false,true]]);
 // A timeout or unknown failure is not "gone": no archived photo, and no card for a venue that was only named.
 const unknown=buildVenueCards({reply:bothReply as never,message:BOTH_ASK,evidence,places,gone:[]});
 assert.deepEqual(unknown.cards.map(card=>card.name),['Dishoom King’s Cross']);
 // The sibling's declared place never stands in for the branch asked about.
 const sibling=buildVenueCards({reply:bothReply as never,message:BOTH_ASK,evidence,places:venuePagePlaces(dishoomBranch(DISHOOM_CG,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO),DISHOOM_CG),gone:[]});
 assert.deepEqual(sibling.cards,[]);
});

/* ---------- Review findings on 67a0ab0 ---------- */
test('one pick beside a venue the owner named is one entry of a comparison: no heading, no buttons, name linked in place',async t=>{
 const reply={summary:'Dishoom King’s Cross is the busier choice. If you want somewhere calmer, The Delaunay is the better pick for a long dinner',sections:[],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_HOME,DELAUNAY],pages:{[DISHOOM_HOME]:DISHOOM_HOME_PAGE,[DELAUNAY]:DELAUNAY_PAGE}});
 await handleUpdate(update(90,'Is Dishoom good for a long dinner, or is there a better restaurant? Send links'));
 assert.equal(f.sends().length,1);
 if(f.sends()[0].method==='sendRichMessage'){
  const blocks=assertRichRequest(f.sends()[0].body);
  assert.ok(!blocks.some(block=>block.type==='heading'||block.type==='buttons'||block.type==='photo'),'one supported venue of a comparison never becomes the whole reply');
  assert.deepEqual(targets(blocks).links.filter(([label])=>label==='The Delaunay'),[['The Delaunay',DELAUNAY]]);
  assert.ok(texts(blocks).join('\n').includes('Dishoom King’s Cross is the busier choice'));
 }else{assert.equal(f.sends()[0].method,'sendMessage');assert.equal(f.sends()[0].body.reply_markup,undefined);}
 const evidence={urls:[DISHOOM_HOME,DELAUNAY],citations:[{url:DISHOOM_HOME,title:TITLES[DISHOOM_HOME]},{url:DELAUNAY,title:TITLES[DELAUNAY]}]};
 const built=buildVenueCards({reply:reply as never,message:'Is Dishoom good for a long dinner, or is there a better restaurant? Send links',evidence});
 assert.deepEqual(built.cards,[{name:'The Delaunay',website:DELAUNAY,listed:true}]);
 const rich=renderTelegramRich({...reply,venueCards:built.cards})!;
 assert.deepEqual((rich.blocks as unknown as Data[]).map(block=>block.type),['paragraph','list']);
});

test('a branch page that answered 404 is not clickable anywhere: not in the text, not under Sources, in either send path',async t=>{
 const synthesis={summary:`Franco Manca Canary Wharf is a solid, cheap sourdough pizza stop. Branch page: ${FM_CW}`,sections:[{title:'Links',items:[`Official website: ${FM_CW}`,'Review: https://www.timeout.com/london/restaurants/franco-manca']}],sources:[{title:'Pizzeria in Canary Wharf | Franco Manca',url:FM_CW},{title:'Time Out',url:'https://www.timeout.com/london/restaurants/franco-manca'}],followUp:null};
 const sources=[FM_CW,FM_HOME,'https://www.timeout.com/london/restaurants/franco-manca'];
 for(const [id,env] of [[91,{}],[92,{TELEGRAM_RICH_REPLIES:'off'}]] as const){
  const f=fixture(t,{synthesis,sources,pages:{[FM_HOME]:'<html></html>'},env});
  await handleUpdate(update(id,FM_ASK+', with source links'));
  assert.equal(f.sends().length,1);const body=JSON.stringify(f.sends()[0].body);
  assert.ok(!body.includes('/restaurants/canary-wharf'),'the dead page is gone from text, links and sources');
  assert.ok(body.includes('timeout.com/london/restaurants/franco-manca'),'a live source is kept');
  assert.ok(body.includes('moodboard-3.jpg'));
  if(f.sends()[0].method==='sendRichMessage')assert.ok(targets(assertRichRequest(f.sends()[0].body)).links.some(([label])=>label==='Time Out'));
 }
 const kept=withoutDeadLinks(normalizeAssistantReply({summary:`Branch pages\n${FM_SOHO}\n${FM_CW}`,sections:[],sources:[{title:'Soho',url:FM_SOHO},{title:'CW',url:FM_CW.replace(/\/$/,'')}],followUp:null}),[FM_CW]);
 assert.equal(kept.summary,`Branch pages\n${FM_SOHO}`,'only the dead page is removed');assert.deepEqual(kept.sources,[{title:'Soho',url:FM_SOHO}]);
});

test('each venue of a comparison is held to its own area, and a sibling branch never passes on another venue’s area',()=>{
 const reply={summary:'Two good picks',sections:[{title:'Picks',items:['Dishoom: Bombay comfort food','The Delaunay: grand European café']}],sources:[],followUp:null} as never;
 const evidence={urls:[DISHOOM_KX,DISHOOM_HOME,DELAUNAY],citations:[DISHOOM_KX,DISHOOM_HOME,DELAUNAY].map(url=>({url,title:TITLES[url]}))};
 const places=[...venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX),...venuePagePlaces(DELAUNAY_PAGE,DELAUNAY)];
 const both=buildVenueCards({reply,message:'Compare Dishoom in King’s Cross and The Delaunay in Covent Garden, with photos',evidence,places});
 assert.deepEqual(both.cards.map(card=>[card.name,card.photo,!!card.map]),[['Dishoom',DISHOOM_PHOTO,true],['The Delaunay',DELAUNAY_PHOTO,true]],'the second venue is checked against its own area, not the first');
 // The areas swapped: neither page confirms the area written after its own name, so neither gets a photo or a map.
 const swapped=buildVenueCards({reply,message:'Compare Dishoom in Covent Garden and The Delaunay in King’s Cross, with photos',evidence:{urls:[DISHOOM_KX,DISHOOM_HOME,DELAUNAY],citations:evidence.citations},places});
 assert.deepEqual(swapped.cards.filter(card=>card.photo||card.map),[],'King’s Cross on the Dishoom page does not satisfy "Dishoom in Covent Garden" because the other venue was asked about King’s Cross');
 // One area for the whole request still applies to every venue.
 const one=buildVenueCards({reply,message:'Compare Dishoom and The Delaunay in Covent Garden, with photos',evidence,places});
 assert.deepEqual(one.cards.filter(card=>card.photo).map(card=>card.name),['The Delaunay']);
});

test('a menu page is never a branch or a landing page, and gives the venue its Menu link',async t=>{
 const MENUS='https://www.brasseriezedel.com/our-menus/';
 const reply={summary:'Brasserie Zédel is a good pick for classic French food, with a cheap prix fixe',sections:[],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[ZEDEL,MENUS],pages:{[ZEDEL]:ZEDEL_PAGE}});
 await handleUpdate(update(93,'Is Brasserie Zédel good for dinner? Send its official link, menu and a photo'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const found=targets(assertRichRequest(f.sends()[0].body));
 assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',ZEDEL],['Map','https://www.google.com/maps/search/'],['Menu',MENUS]]);
 assert.deepEqual(f.pageRequests,[ZEDEL],'the home page is read, not the menu page');
 // Only the menu page in the results: it is not used as the venue's landing page or read as its branch.
 const only=buildVenueCards({reply:reply as never,message:'Is Brasserie Zédel good for dinner? Send its official link, menu and a photo',evidence:{urls:[MENUS],citations:[{url:MENUS,title:'Our Menus | Brasserie Zédel'}]}});
 assert.deepEqual(only.cards,[]);assert.deepEqual(only.readUrls,[]);
});

test('second review round: accent-free names, tracked and link-only dead pages, a branch beside its own menu page',()=>{
 const reply={summary:'Two good picks',sections:[{title:'Picks',items:['Dishoom: Bombay comfort food','Brasserie Zédel: classic French']}],sources:[],followUp:null} as never;
 const urls=[DISHOOM_KX,DISHOOM_HOME,ZEDEL],evidence={urls,citations:urls.map(url=>({url,title:TITLES[url]}))};
 const places=[...venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX),...venuePagePlaces(ZEDEL_PAGE,ZEDEL)];
 // "Zedel" typed without its accent still owns the area written after it: Dishoom is not given King’s Cross.
 const wrong=buildVenueCards({reply,message:'Compare Dishoom in Covent Garden and Brasserie Zedel in King’s Cross, with photos',evidence,places});
 assert.deepEqual(wrong.cards.filter(card=>card.photo||card.map),[]);
 const right=buildVenueCards({reply,message:'Compare Dishoom in King’s Cross and Brasserie Zedel in Piccadilly, with photos',evidence,places});
 assert.equal(right.cards.find(card=>card.name==='Dishoom')?.photo,DISHOOM_PHOTO);
 // A cited dead page with tracking tags, and a summary that was nothing but the dead link.
 const tracked=withoutDeadLinks(normalizeAssistantReply({summary:`Official website: ${FM_CW}?utm_source=chatgpt.com`,sections:[],sources:[{title:'CW',url:`${FM_CW}?utm_source=chatgpt.com`},{title:'Soho',url:`${FM_SOHO}?utm_source=chatgpt.com`}],followUp:null}),[FM_CW]);
 assert.equal(tracked.summary,'That page is no longer available');
 assert.deepEqual(tracked.sources.map(source=>source.title),['Soho']);
 // A branch page beside its own menu page: the branch is still the one page, and the menu page is its Menu link.
 const MENU=`${DISHOOM_KX}our-menus/`;
 const one={summary:'Dishoom King’s Cross is a good pick for a long dinner',sections:[],sources:[],followUp:null} as never;
 const built=buildVenueCards({reply:one,message:'Is Dishoom King’s Cross good for dinner? Send the menu and a photo',evidence:{urls:[DISHOOM_KX,MENU],citations:[{url:DISHOOM_KX,title:TITLES[DISHOOM_KX]},{url:MENU,title:'Menus | Dishoom King’s Cross'}]},places:venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX)});
 assert.deepEqual(built.cards.map(card=>[card.website,card.menu,card.photo]),[[DISHOOM_KX,MENU,DISHOOM_PHOTO]]);
});

test('a confirmed-dead page is not clickable from a section title or a link-only summary, in the final request',async t=>{
 const titled=withoutDeadLinks(normalizeAssistantReply({summary:'Franco Manca Canary Wharf is a solid pizza stop',sections:[{title:`Branch page: ${FM_CW}`,items:['Sourdough pizza']},{title:FM_CW,items:['Cheap and quick']},{title:'Soho',items:[FM_SOHO]}],sources:[],followUp:null}),[FM_CW]);
 assert.deepEqual(titled.sections,[{title:'Branch',items:['Sourdough pizza']},{title:'Details',items:['Cheap and quick']},{title:'Soho',items:[FM_SOHO]}]);
 // Without a dead page, titles are passed through exactly as before.
 const plain=normalizeAssistantReply({summary:'Pick',sections:[{title:`See ${FM_SOHO}`,items:['x']}],sources:[],followUp:null});
 assert.deepEqual(withoutDeadLinks(plain,[]),plain);
 for(const [id,synthesis] of [[94,{summary:'Franco Manca Canary Wharf is a solid, cheap sourdough pizza stop',sections:[{title:`Official page ${FM_CW}`,items:['Sourdough pizza from about £8']}],sources:[{title:'Branch',url:FM_CW}],followUp:null}],[95,{summary:`Official website: ${FM_CW}`,sections:[{title:'Franco Manca Canary Wharf',items:['Sourdough pizza from about £8']}],sources:[],followUp:null}]] as const){
  const f=fixture(t,{synthesis,sources:[FM_CW,FM_HOME],pages:{[FM_HOME]:'<html></html>'}});
  await handleUpdate(update(id,FM_ASK+', with source links'));
  assert.equal(f.sends().length,1);
  assert.ok(!JSON.stringify(f.sends()[0].body).includes('/restaurants/canary-wharf'),'no confirmed-dead URL in the outgoing request');
  assert.ok(JSON.stringify(f.sends()[0].body).includes('Sourdough pizza from about £8'));
 }
});

/* ---------- Live defects after the first production test ---------- */
const DISHOOM_MENU='https://www.dishoom.com/menu/kings-cross-all-day/';
const KX_ESTATE='https://www.kingscross.co.uk/dishoom';
const LIVE_DISHOOM_ASK='Would you recommend Dishoom King’s Cross for dinner? Show the exact branch with a real inline photo, and include its official website, map and menu if verified. Keep it short.';
const liveDishoomReply={summary:'Yes, Dishoom King’s Cross is a good dinner pick: Bombay comfort food in a big Victorian transit shed',sections:[{title:'Details',items:['Address: 5 Stable Street, London N1C 4AB','Photo: ![Dishoom King’s Cross](https://cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg?w=800)','Official website: https://www.dishoom.com/kings-cross/']}],sources:[],followUp:null};

test('live Dishoom King’s Cross shape: the branch page is refused and its other page is over the cap, an estate site matches the area, and the exact branch still gets its own card',async t=>{
 const big=`<html><head><title>Dishoom</title></head><body>${'x'.repeat(1_048_700)}</body></html>`;
 for(const [id,pages] of [[100,{[DISHOOM_KX]:{status:403},[KX_ESTATE]:{status:403}}],[101,{[DISHOOM_KX]:big,[KX_ESTATE]:{status:403}}],[102,{[DISHOOM_KX]:{html:DISHOOM_KX_PAGE,delayMs:2900},[KX_ESTATE]:{status:403}}]] as const){
  const f=fixture(t,{synthesis:liveDishoomReply,sources:[KX_ESTATE,DISHOOM_KX,DISHOOM_HOME],pages:pages as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
  const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks);
  assert.deepEqual(blocks.map(block=>block.type).slice(0,2),['heading','photo']);
  assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]],'the branch’s own pinned photo, captioned with the branch');
  assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]]);
  assert.ok(decodeURIComponent(found.buttons[1][1]).replace(/\+/g,' ').includes('Dishoom King’s Cross, 5 Stable Street, London, N1C 4AB'));
  const body=JSON.stringify(f.sends()[0].body);
  assert.ok(!body.includes('?w=800')&&!body.includes('!['),'no literal picture link is left in the text');
  assert.ok(!body.includes('kingscross.co.uk'),'the estate site is not a venue');
  assert.ok(texts(blocks).join('\n').includes('5 Stable Street'));
  assert.equal(f.traces[0].state,'card_pinned_branch');assert.deepEqual(f.pageRequests.filter(url=>url.includes('kingscross.co.uk')),[],'only the venue’s own page is read');
 }
 // Opt-outs still hold for the pinned card.
 for(const [id,ask,check] of [[103,LIVE_DISHOOM_ASK+' No photos',(body:string)=>assert.ok(!body.includes('cdn.sanity.io'))],[104,LIVE_DISHOOM_ASK+' No links',(body:string)=>assert.ok(!body.includes('dishoom.com')&&!body.includes('google.com/maps'))]] as const){
  const f=fixture(t,{synthesis:liveDishoomReply,sources:[KX_ESTATE,DISHOOM_KX,DISHOOM_HOME],pages:{[DISHOOM_KX]:{status:403}}});
  await handleUpdate(update(id,ask));assert.equal(f.sends().length,1);check(JSON.stringify(f.sends()[0].body));
 }
});

test('the pinned branch never stands in for a sibling, a dead page, a page that was read, or an unnamed branch',()=>{
 const evidence=(urls:string[])=>({urls,citations:urls.map(url=>({url,title:TITLES[url]??'Dishoom'}))});
 const reply=(text:string)=>({summary:text,sections:[],sources:[],followUp:null}) as never;
 const build=(message:string,text:string,urls:string[],extra:Data)=>buildVenueCards({reply:reply(text),message,evidence:evidence(urls),places:[],...extra} as never).cards;
 const kx='Dishoom King’s Cross is a good dinner pick';
 assert.equal(build('Is Dishoom King’s Cross good? Send a photo',kx,[DISHOOM_KX,DISHOOM_HOME],{unavailable:[DISHOOM_KX]})[0]?.photo,DISHOOM_PHOTO);
 // Covent Garden asked: the King's Cross record is not used, whichever page was unavailable.
 assert.deepEqual(build('Is Dishoom Covent Garden good? Send a photo','Dishoom Covent Garden is a good dinner pick',[DISHOOM_CG,DISHOOM_HOME],{unavailable:[DISHOOM_CG]}).filter(card=>card.photo||card.map),[]);
 // The sibling's page was chosen from the results: not King's Cross, even though the owner typed it too.
 assert.deepEqual(build('Dishoom Covent Garden or Dishoom King’s Cross? Send a photo','Dishoom Covent Garden is the better pick',[DISHOOM_CG],{unavailable:[DISHOOM_CG]}).filter(card=>card.photo),[]);
 // The branch page answered "not found": nothing stands in for it.
 assert.deepEqual(build('Is Dishoom King’s Cross good? Send a photo',kx,[DISHOOM_KX,DISHOOM_HOME],{gone:[DISHOOM_KX]}),[]);
 // The page was read and gave no place (not refused, not oversized): no pinned stand-in.
 assert.deepEqual(build('Is Dishoom King’s Cross good? Send a photo',kx,[DISHOOM_KX,DISHOOM_HOME],{}).filter(card=>card.photo||card.map),[]);
 // Only the brand is named.
 assert.deepEqual(build('Is Dishoom good? Send a photo','Dishoom is a good dinner pick',[DISHOOM_HOME],{unavailable:[DISHOOM_HOME]}).filter(card=>card.photo||card.map),[]);
 // The pinned photo is on the pinned image store, and a model-written card cannot claim to be archived without a photo.
 assert.equal(normalizeAssistantReply({summary:'x',sections:[],sources:[],followUp:null,venueCards:[{name:'X',website:'https://www.dishoom.com/',archived:true}]}).venueCards?.[0].archived,undefined);
});

const LIVE_FM_ASK='Show me the exact Franco Manca Canary Wharf branch with a real photo of that branch, and tell me if it is worth going for pizza. Include source links';
const liveFmReply={summary:'Franco Manca Canary Wharf is worth it for a quick, cheap sourdough pizza. I couldn’t verify an official photo of this branch, so here is a generic Franco Manca pizza image instead',
 sections:[{title:'Franco Manca Canary Wharf',items:['Address: Unit 35, Crossrail Place, London E14 5AR','Why go: sourdough pizzas from about £9','Photo: generic Franco Manca pizza (Wikimedia Commons, CC BY-SA 4.0)','Photo credit: Ewan Munro via Wikimedia Commons']}],
 sources:[{title:'Franco Manca',url:FM_CW},{title:'Time Out',url:'https://www.timeout.com/london/restaurants/franco-manca'},{title:'Franco Manca pizza (Wikimedia Commons)',url:'https://commons.wikimedia.org/wiki/File:Franco_Manca_pizza.jpg'},{title:'Photo',url:'https://upload.wikimedia.org/wikipedia/commons/a/a1/Franco_Manca_pizza.jpg'}],followUp:null};

test('live Franco Manca Canary Wharf shape: one named branch is a single card, the archived photo is captioned as such, and talk of another picture is gone',async t=>{
 const f=fixture(t,{synthesis:liveFmReply,sources:[FM_CW,FM_HOME,'https://www.timeout.com/london/restaurants/franco-manca'],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(110,LIVE_FM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks),body=JSON.stringify(f.sends()[0].body),said=texts(blocks).join('\n');
 assert.deepEqual(blocks.map(block=>block.type).slice(0,2),['heading','photo'],'a single card, not a shortlist wrapper');
 assert.equal(blocks[blocks.findIndex(block=>block.type==='buttons')]?.type,'buttons');
 assert.deepEqual(found.photos,[['Franco Manca Canary Wharf, archived official photo',FM_PHOTO]]);
 assert.ok(!/wikimedia|generic|photo credit|couldn’t verify|cc by/i.test(body),'nothing describes or credits a picture that was not sent');
 assert.ok(said.includes('worth it for a quick, cheap sourdough pizza')&&said.includes('Unit 35, Crossrail Place, London E14 5AR')&&said.includes('sourdough pizzas from about £9'),'the answer and its details stay');
 assert.ok(!body.includes('/restaurants/canary-wharf'));
 assert.deepEqual(found.links.filter(([label])=>label==='Time Out').length,1,'the requested source link stays');
 assert.equal(f.traces[0].state,'card_archived_photo');
 // Without "include source links" there is no Sources list at all, as before.
 const quiet=fixture(t,{synthesis:liveFmReply,sources:[FM_CW,FM_HOME],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(111,LIVE_FM_ASK.replace(' Include source links','')));
 assert.ok(!texts(assertRichRequest(quiet.sends()[0].body)).includes('Sources'));
 // A real comparison keeps its shortlist shape: rows that name other venues are still entries.
 const compare=buildVenueCards({reply:{summary:'Franco Manca Canary Wharf is fine, but there are better options nearby',sections:[{title:'Options',items:['Franco Manca Canary Wharf: cheap sourdough','Pizza Pilgrims: better crust','Pizza Union: fastest']}],sources:[],followUp:null} as never,message:'Is Franco Manca Canary Wharf good, with a photo of that branch?',evidence:{urls:[FM_CW,FM_HOME]},places:[],gone:[FM_CW]});
 assert.ok(compare.cards.every(card=>card.listed===true));
});

test('live shortlist shape: slides and numbers follow the list entries, not the summary, and no literal photo URL is left',async t=>{
 const reply={summary:'The Delaunay is the grandest, Zédel the best value, and Dishoom the liveliest',sections:[{title:'Shortlist',items:[`Dishoom King’s Cross: Bombay comfort food. Photo: ${DISHOOM_PHOTO}?w=800`,'Brasserie Zédel: classic French, cheap prix fixe','The Delaunay: grand European café']}],sources:[],followUp:null};
 const ask='Give me a shortlist of Dishoom King’s Cross, Brasserie Zédel and The Delaunay for dinner, with photos';
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_KX,ZEDEL,DELAUNAY],pages:{[DISHOOM_KX]:{status:403},[ZEDEL]:ZEDEL_PAGE,[DELAUNAY]:DELAUNAY_PAGE}});
 await handleUpdate(update(120,ask));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),slideshow=blocks.find(block=>block.type==='slideshow')!;
 const slides=(slideshow.blocks as Data[]).map(block=>[plain((block.caption as Data).text),(block.photo as Data).media]);
 assert.deepEqual(slides,[['1. Dishoom King’s Cross',DISHOOM_PHOTO],['2. Brasserie Zédel',ZEDEL_OG],['3. The Delaunay',DELAUNAY_PHOTO]]);
 assert.equal(plain((slideshow.caption as Data).text),'1. Dishoom King’s Cross · 2. Brasserie Zédel · 3. The Delaunay');
 const body=JSON.stringify(f.sends()[0].body);
 assert.ok(!body.includes('?w=800')&&!/Photo: ?"/.test(body),'the literal photo URL is not in the text');
 assert.ok(texts(blocks).join('\n').includes('Bombay comfort food'));
 // A partial subset keeps the list order and each label stays with its own venue.
 const part=fixture(t,{synthesis:{...reply,sections:[{title:'Shortlist',items:['Dishoom Covent Garden: Bombay comfort food','Brasserie Zédel: classic French, cheap prix fixe','The Delaunay: grand European café']}]},sources:[DISHOOM_HOME,ZEDEL,DELAUNAY],pages:{[DISHOOM_HOME]:DISHOOM_HOME_PAGE,[ZEDEL]:ZEDEL_PAGE,[DELAUNAY]:DELAUNAY_PAGE}});
 await handleUpdate(update(121,'Give me a shortlist of Dishoom Covent Garden, Brasserie Zédel and The Delaunay for dinner, with photos'));
 const partBlocks=assertRichRequest(part.sends()[0].body),partShow=partBlocks.find(block=>block.type==='slideshow')!;
 const partSlides=(partShow.blocks as Data[]).map(block=>[plain((block.caption as Data).text).replace(/^\d+\. /,''),(block.photo as Data).media]);
 assert.deepEqual(partSlides,[['Brasserie Zédel',ZEDEL_OG],['The Delaunay',DELAUNAY_PHOTO]]);
 assert.ok(!JSON.stringify(part.sends()[0].body).includes(DISHOOM_PHOTO),'the King’s Cross photo is never used for another branch');
});

test('review of the live follow-up: the pinned branch is the one the reply is about, a fact beside a photo caveat stays, and two named rows are a comparison',()=>{
 const reply=(summary:string,sections:{title:string;items:string[]}[]=[])=>({summary,sections,sources:[],followUp:null}) as never;
 const evidence={urls:[DISHOOM_KX],citations:[{url:DISHOOM_KX,title:TITLES[DISHOOM_KX]}]};
 // The question names both branches, the reply recommends Covent Garden, and only the King's Cross page was found.
 const wrong=buildVenueCards({reply:reply('Dishoom Covent Garden is the better pick for a long dinner'),message:'Dishoom Covent Garden or Dishoom King’s Cross for dinner? Send a photo',evidence,places:[],unavailable:[DISHOOM_KX]});
 assert.deepEqual(wrong.cards.filter(card=>card.photo||card.map||card.menu),[]);
 // Two branches asked about: no pinned stand-in for either, whichever the reply picks.
 const both=buildVenueCards({reply:reply('Dishoom King’s Cross is the better pick'),message:'Dishoom Covent Garden or Dishoom King’s Cross for dinner? Send a photo',evidence,places:[],unavailable:[DISHOOM_KX]});
 assert.deepEqual(both.cards.filter(card=>card.photo),[]);
 // One branch asked about, and the reply also uses the bare brand name: still that branch.
 const right=buildVenueCards({reply:reply('Dishoom King’s Cross is a good pick. Dishoom is known for its bacon naan'),message:'Is Dishoom King’s Cross good for dinner? Send a photo',evidence,places:[],unavailable:[DISHOOM_KX]});
 assert.equal(right.cards[0]?.photo,DISHOOM_PHOTO);
 // One pictured venue: the photo caveat goes, the fact in the same sentence stays.
 const card={name:'Brasserie Zédel',website:ZEDEL,photo:ZEDEL_OG};
 const mixed=renderTelegramRich({...normalizeAssistantReply({summary:'Brasserie Zédel has a cheap prix fixe, but I couldn’t find an official photo. Book ahead at weekends',sections:[],sources:[],followUp:null}),venueCards:[card]})!;
 const said=JSON.stringify(mixed.blocks);
 assert.ok(said.includes('Brasserie Zédel has a cheap prix fixe')&&said.includes('Book ahead at weekends')&&!said.includes('official photo'));
 // A shortlist: a caveat about a venue with no photo is kept as written.
 const list=renderTelegramRich({...normalizeAssistantReply({summary:'Two picks',sections:[{title:'Picks',items:['Brasserie Zédel: classic French','Padella: fresh pasta, no verified photo available']}],sources:[],followUp:null}),venueCards:[{...card,listed:true}]})!;
 assert.ok(JSON.stringify(list.blocks).includes('no verified photo available'));
 // Two rows that each name a venue are a comparison, even when only one venue has official evidence.
 const two=buildVenueCards({reply:reply('Pizza Pilgrims is the better pick',[{title:'Options',items:['Franco Manca Canary Wharf: cheap sourdough','Pizza Pilgrims: better crust']}]),message:'Is Franco Manca Canary Wharf good, with a photo of that branch?',evidence:{urls:[FM_CW,FM_HOME]},places:[],gone:[FM_CW]});
 assert.ok(two.cards.length>0&&two.cards.every(card=>card.listed===true));
});

test('second review of the live follow-up: a pictured shortlist venue loses its own photo caveat, and "Walk-ins:" is a detail row',()=>{
 const card={name:'Brasserie Zédel',website:ZEDEL,photo:ZEDEL_OG,listed:true as const};
 const list=renderTelegramRich({...normalizeAssistantReply({summary:'Two picks',sections:[{title:'Picks',items:['Brasserie Zédel: classic French, but I couldn’t find an official photo','Padella: fresh pasta, no verified photo available']}],sources:[],followUp:null}),venueCards:[card]})!;
 const said=JSON.stringify(list.blocks);
 assert.ok(said.includes('classic French')&&!said.includes('couldn’t find an official photo'),'the venue whose photo is sent');
 assert.ok(said.includes('no verified photo available'),'the venue with no photo');
 const built=buildVenueCards({reply:{summary:'Brasserie Zédel is a good pick',sections:[{title:'Details',items:['Brasserie Zédel: classic French, cheap prix fixe','Walk-ins: usually fine before 6pm']}],sources:[],followUp:null} as never,message:'Is Brasserie Zédel good for dinner? Send a photo',evidence:{urls:[ZEDEL],citations:[{url:ZEDEL,title:TITLES[ZEDEL]}]},places:venuePagePlaces(ZEDEL_PAGE,ZEDEL)});
 assert.equal(built.cards.length,1);assert.equal(built.cards[0].listed,undefined);assert.equal(built.cards[0].photo,ZEDEL_OG); // A short label that could be a restaurant's name ("Sides") still counts as another venue.
 const rival=buildVenueCards({reply:{summary:'Sides is the better pick',sections:[{title:'Options',items:['Brasserie Zédel: classic French','Sides: fried chicken']}],sources:[],followUp:null} as never,message:'Is Brasserie Zédel good for dinner? Send a photo',evidence:{urls:[ZEDEL],citations:[{url:ZEDEL,title:TITLES[ZEDEL]}]},places:venuePagePlaces(ZEDEL_PAGE,ZEDEL)});
 assert.ok(rival.cards.every(card=>card.listed===true));
});

/* ---------- v286 live regressions ---------- */
test('v286 Dishoom shape: the branch page loads (833,563 bytes) but declares nothing, and the reply carries an estate photo as Markdown',async t=>{
 const empty=padded('<!DOCTYPE html><html><head><title>Dishoom</title></head><body><div id="app"></div></body></html>',833_563);
 const reply={summary:'Yes, Dishoom King’s Cross is a good dinner pick: Bombay comfort food in a big Victorian transit shed',sections:[{title:'Details',items:['Address: 5 Stable Street, London N1C 4AB','![Dishoom King’s Cross](https://www.kingscross.co.uk/media/dishoom-kings-cross.jpg)','Official website: https://www.dishoom.com/kings-cross/']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_KX],pages:{[DISHOOM_KX]:empty}});
 await handleUpdate(update(130,LIVE_DISHOOM_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks),body=JSON.stringify(f.sends()[0].body);
 assert.deepEqual(blocks.map(block=>block.type).slice(0,2),['heading','photo']);
 assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]]);
 assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]]);
 assert.ok(!body.includes('kingscross.co.uk')&&!body.includes('!['),'the estate picture is not in the message');
 assert.ok(texts(blocks).join('\n').includes('5 Stable Street'));
 assert.equal(f.traces[0].state,'card_pinned_branch');assert.equal(f.traces[0].page,'unsupported_or_empty');assert.equal(f.traces[0].pageKind,'page');
 // The same reply and page with rich sends off: the classic photo send carries the same verified photo.
 const classic=fixture(t,{synthesis:reply,sources:[DISHOOM_KX],pages:{[DISHOOM_KX]:empty},env:{TELEGRAM_RICH_REPLIES:'off'}});
 await handleUpdate(update(131,LIVE_DISHOOM_ASK));
 assert.deepEqual(classic.sends().map(item=>item.method),['sendPhoto']);assert.equal(classic.sends()[0].body.photo,DISHOOM_PHOTO);
 assert.ok(!JSON.stringify(classic.sends()[0].body).includes('kingscross.co.uk'));
 // Fail closed: the page declares another place, the read is sent to the home page, or only the home page was found.
 for(const [id,sources,pages] of [
  [132,[DISHOOM_KX],{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO)}],
  [133,[DISHOOM_KX],{[DISHOOM_KX]:{redirect:DISHOOM_HOME},[DISHOOM_HOME]:empty}],
  [134,[DISHOOM_HOME],{[DISHOOM_HOME]:empty}],
 ] as const){
  const closed=fixture(t,{synthesis:reply,sources:[...sources],pages:pages as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.equal(closed.sends().length,1);
  assert.ok(!JSON.stringify(closed.sends()[0].body).includes(DISHOOM_PHOTO),`case ${id}: no pinned photo`);
 }
});

test('v286 Franco shape: picture markup left without its address is not shown when that venue’s photo is sent, and other venues’ text is untouched',async t=>{
 const reply={summary:'Franco Manca Canary Wharf is worth it for a quick, cheap sourdough pizza',sections:[{title:'Franco Manca Canary Wharf',items:['![Franco Manca Canary Wharf]','Address: Unit 35, Crossrail Place, London E14 5AR']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[FM_CW,FM_HOME],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(140,LIVE_FM_ASK.replace(' Include source links','')));
 const blocks=assertRichRequest(f.sends()[0].body),body=JSON.stringify(f.sends()[0].body);
 assert.deepEqual(targets(blocks).photos,[['Franco Manca Canary Wharf, archived official photo',FM_PHOTO]]);
 assert.ok(!body.includes('![')&&!body.includes('[Franco Manca Canary Wharf]'),'no leftover picture markup');
 assert.ok(texts(blocks).join('\n').includes('Unit 35, Crossrail Place, London E14 5AR'));
 assert.ok(!/book|reserv/i.test(body)&&!body.includes('Sources'),'no booking or source is added');
 // In a shortlist only the pictured venue's own leftover goes; another venue's alt text and caveat stay as written.
 const card={name:'Brasserie Zédel',website:ZEDEL,photo:ZEDEL_OG,listed:true as const};
 const list=renderTelegramRich({...normalizeAssistantReply({summary:'Two picks',sections:[{title:'Picks',items:['Brasserie Zédel: classic French ![Brasserie Zédel]','Padella: fresh pasta ![Padella pasta bar], no verified photo available']}],sources:[],followUp:null}),venueCards:[card]})!;
 const said=JSON.stringify(list.blocks);
 assert.ok(!said.includes('![Brasserie Zédel]')&&said.includes('![Padella pasta bar]')&&said.includes('no verified photo available'));
});

test('v286 shortlist shape: a text-only venue in the middle keeps its place, so the photos and link rows are numbered 1 and 3',async t=>{
 const reply={summary:'Three good dinner picks',sections:[{title:'Shortlist',items:['Dishoom King’s Cross: Bombay comfort food','Brasserie Zédel: classic French, cheap prix fixe. Official site: https://www.brasseriezedel.com/ Photo from https://prod-pics.guide.michelin.com/zedel-room.jpg','The Delaunay: grand European café']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_KX,ZEDEL,DELAUNAY],pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE,[ZEDEL]:{status:503},[DELAUNAY]:DELAUNAY_PAGE}});
 await handleUpdate(update(150,'Give me a shortlist of Dishoom King’s Cross, Brasserie Zédel and The Delaunay for dinner, with photos and official links'));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),slideshow=blocks.find(block=>block.type==='slideshow')!;
 assert.deepEqual((slideshow.blocks as Data[]).map(block=>[plain((block.caption as Data).text),(block.photo as Data).media]),[['1. Dishoom King’s Cross',DISHOOM_PHOTO],['3. The Delaunay',DELAUNAY_PHOTO]]);
 assert.equal(plain((slideshow.caption as Data).text),'1. Dishoom King’s Cross · 3. The Delaunay');
 const lists=blocks.filter(block=>block.type==='list'),links=lists[lists.length-1].items as Data[];
 assert.deepEqual(links.map(item=>[item.value,item.type]),[[1,'1'],[3,'1']],'the link rows carry the same numbers');
 const found=targets(blocks),said=texts(blocks).join('\n');
 assert.ok(found.links.some(([,url])=>url===ZEDEL),'the text-only venue keeps the official link the owner asked for');
 assert.ok(said.includes('Brasserie Zédel: classic French, cheap prix fixe')&&!/Photo from/i.test(said)&&!said.includes('zedel-room.jpg'),'no dangling photo fragment or claim for the venue with no photo');
 // A venue whose place in the list cannot be found: no numerals anywhere, names only.
 const cards=[{name:'Dishoom King’s Cross',website:DISHOOM_KX,photo:DISHOOM_PHOTO,listed:true as const},{name:'The Delaunay',website:DELAUNAY,photo:DELAUNAY_PHOTO,listed:true as const}];
 const loose=renderTelegramRich({...normalizeAssistantReply({summary:'The Delaunay is the grandest',sections:[{title:'Shortlist',items:['Dishoom King’s Cross: Bombay comfort food','Brasserie Zédel: classic French']}],sources:[],followUp:null}),venueCards:cards})!;
 const show=(loose.blocks as unknown as Data[]).find(block=>block.type==='slideshow')!;
 assert.deepEqual((show.blocks as Data[]).map(block=>plain((block.caption as Data).text)),['Dishoom King’s Cross','The Delaunay']);
 const last=(loose.blocks as unknown as Data[]).filter(block=>block.type==='list').pop()!;
 assert.ok((last.items as Data[]).every(item=>item.value===undefined&&item.type===undefined));
});

test('review of the v286 fixes: a page with facts of its own is not replaced, and an entry that mentions another venue keeps both ranks',async t=>{
 // The branch page gives facts (a Place the place reader does not take) but no restaurant: no pinned stand-in.
 const page=head(DISHOOM_KX,{'og:title':'Dishoom | King’s Cross'},[{'@context':'https://schema.org','@type':'Place',name:'Dishoom King’s Cross branch',address:{'@type':'PostalAddress',streetAddress:'1 Other Street',addressLocality:'London',postalCode:'N1 9AA'},telephone:'+44 20 7420 9321',openingHours:'Mo-Su 08:00-23:00'}]);
 const reply={summary:'Yes, Dishoom King’s Cross is a good dinner pick',sections:[],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[DISHOOM_KX],pages:{[DISHOOM_KX]:page}});
 await handleUpdate(update(160,LIVE_DISHOOM_ASK));
 assert.equal(f.sends().length,1);
 assert.equal(f.traces[0].page,'retrieved');assert.ok(!JSON.stringify(f.sends()[0].body).includes(DISHOOM_PHOTO));
 const cards=[{name:'Dishoom King’s Cross',website:DISHOOM_KX,photo:DISHOOM_PHOTO,listed:true as const},{name:'The Delaunay',website:DELAUNAY,photo:DELAUNAY_PHOTO,listed:true as const}];
 const rich=renderTelegramRich({...normalizeAssistantReply({summary:'Three picks',sections:[{title:'Shortlist',items:['Dishoom King’s Cross: livelier than The Delaunay','Brasserie Zédel: classic French','The Delaunay: grand European café']}],sources:[],followUp:null}),venueCards:cards})!;
 const show=(rich.blocks as unknown as Data[]).find(block=>block.type==='slideshow')!;
 assert.deepEqual((show.blocks as Data[]).map(block=>plain((block.caption as Data).text)),['1. Dishoom King’s Cross','3. The Delaunay']); // The first row mentions the third venue: slides and link rows still run 1, 2, 3.
 const three=[...cards,{name:'Brasserie Zédel',website:ZEDEL,photo:ZEDEL_OG,listed:true as const}];
 const ordered=renderTelegramRich({...normalizeAssistantReply({summary:'Three picks',sections:[{title:'Shortlist',items:['Dishoom King’s Cross: livelier than The Delaunay','Brasserie Zédel: classic French','The Delaunay: grand European café']}],sources:[],followUp:null}),venueCards:three})!;
 const slides=(ordered.blocks as unknown as Data[]).find(block=>block.type==='slideshow')!;
 assert.deepEqual((slides.blocks as Data[]).map(block=>plain((block.caption as Data).text)),['1. Dishoom King’s Cross','2. Brasserie Zédel','3. The Delaunay']);
 assert.deepEqual(((ordered.blocks as unknown as Data[]).filter(block=>block.type==='list').pop()!.items as Data[]).map(item=>item.value),[1,2,3]);
});

test('a clause that carries a price or a time is kept even when it also has a photo caveat',()=>{
 const card={name:'Brasserie Zédel',website:ZEDEL,photo:ZEDEL_OG};
 const rich=renderTelegramRich({...normalizeAssistantReply({summary:'Brasserie Zédel is good value. The prix fixe is £19.75 with no official photo of the dish, and it opens at 11:30am though I couldn’t find a verified picture. I couldn’t verify an official photo, so here is a generic image',sections:[],sources:[],followUp:null}),venueCards:[card]})!;
 const said=JSON.stringify(rich.blocks);
 assert.ok(said.includes('£19.75')&&said.includes('11:30am'),'the price and the time stay');
 assert.ok(!said.includes('generic image'),'a clause that is only about the picture still goes');
});

test('v289 Dishoom shape: search never returned the branch page, so the catalogued canonical page is read, and the pinned branch stands in when it is empty',async t=>{
 const empty=padded('<!DOCTYPE html><html><head><title>Dishoom</title></head><body><div id="app"></div></body></html>',833_565);
 const reply={summary:'Yes, Dishoom King’s Cross is a good dinner pick: Bombay comfort food in a big Victorian transit shed',sections:[{title:'Details',items:['![Dishoom King’s Cross](https://upload.wikimedia.org/wikipedia/commons/1/1a/Dishoom_Kings_Cross.jpg)','Official website: https://www.dishoom.com/kings-cross/','Menu: https://www.dishoom.com/menu/kings-cross-all-day/','Address: 5 Stable Street, London N1C 4AB']}],sources:[],followUp:null};
 for(const [id,sources,pages] of [
  [170,[DISHOOM_MENU,KX_ESTATE],{[DISHOOM_KX]:empty,[DISHOOM_MENU]:empty}],
  [171,[KX_ESTATE],{[DISHOOM_KX]:empty}],
  [172,[DISHOOM_HOME,'https://www.dishoom.com/journal/kings-cross-story/'],{[DISHOOM_KX]:{status:403},[DISHOOM_HOME]:DISHOOM_HOME_PAGE}],
 ] as const){
  const f=fixture(t,{synthesis:reply,sources:[...sources],pages:pages as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],`case ${id}`);
  const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks),body=JSON.stringify(f.sends()[0].body);
  assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]],`case ${id}: the branch’s own photo`);
  assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]],`case ${id}`);
  assert.ok(!body.includes('wikimedia')&&!body.includes('!['),`case ${id}: no raw external image`);
  assert.deepEqual(f.pageRequests,[DISHOOM_KX],`case ${id}: one read, of the catalogued branch page`);
  assert.equal(f.traces[0].state,'card_pinned_branch');assert.equal(f.traces[0].pageSource,'catalog');
 }
 // The catalogued page is read and declares the branch itself: the live page wins, as for any venue.
 const live=fixture(t,{synthesis:reply,sources:[KX_ESTATE],pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE}});
 await handleUpdate(update(173,LIVE_DISHOOM_ASK));
 assert.equal(live.traces[0].state,'card_with_photo');assert.deepEqual(targets(assertRichRequest(live.sends()[0].body)).photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]]);
 // Guards: another place declared, a redirect, a 404, no photo asked, another branch named, the reply about another branch.
 for(const [id,ask,text,pages] of [
  [174,LIVE_DISHOOM_ASK,reply.summary,{[DISHOOM_KX]:dishoomBranch(DISHOOM_KX,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO)}],
  [175,LIVE_DISHOOM_ASK,reply.summary,{[DISHOOM_KX]:{redirect:DISHOOM_HOME},[DISHOOM_HOME]:empty}],
  [176,LIVE_DISHOOM_ASK,reply.summary,{[DISHOOM_KX]:{status:404}}],
  [177,'Would you recommend Dishoom King’s Cross for dinner? Keep it short.',reply.summary,{[DISHOOM_KX]:empty}],
  [178,'Dishoom King’s Cross or Dishoom Covent Garden for dinner? Show a real photo.',reply.summary,{[DISHOOM_KX]:empty}],
  [179,LIVE_DISHOOM_ASK,'Dishoom Covent Garden is the better dinner pick',{[DISHOOM_KX]:empty}],
 ] as const){
  const closed=fixture(t,{synthesis:{summary:text,sections:[],sources:[],followUp:null},sources:[KX_ESTATE],pages:pages as never});
  await handleUpdate(update(id,ask));
  assert.equal(closed.sends().length,1,`case ${id}`);
  assert.ok(!JSON.stringify(closed.sends()[0].body).includes(DISHOOM_PHOTO),`case ${id}: no pinned photo`);
 }
 // Photos declined: the catalogued page is still the branch's page, but no photo is sent.
 const declined=fixture(t,{synthesis:reply,sources:[KX_ESTATE],pages:{[DISHOOM_KX]:empty}});
 await handleUpdate(update(180,LIVE_DISHOOM_ASK+' Actually no photos'));
 assert.ok(!JSON.stringify(declined.sends()[0].body).includes('cdn.sanity.io'));
});

test('v289 Franco shape: a Markdown image whose alt text holds the only full branch name is not left under the native photo',async t=>{
 const THEFORK='https://cdn.thefork.com/tf-lab/image/upload/w_664,h_374/restaurant/franco-manca-canary-wharf/entrance.jpg';
 const reply={summary:'Franco Manca at Crossrail Place, with a branch photo and verified official store page',sections:[{title:'Franco Manca, Canary Wharf',items:[`![Franco Manca Canary Wharf entrance](${THEFORK})`,'Address: Crossrail Place, London E14 5AR','Worth going: yes for quick, cheap sourdough pizza from about £9']}],sources:[],followUp:null};
 const f=fixture(t,{synthesis:reply,sources:[FM_CW,FM_HOME],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(190,LIVE_FM_ASK.replace(' Include source links','')));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks),body=JSON.stringify(f.sends()[0].body);
 assert.deepEqual(found.photos,[['Franco Manca Canary Wharf, archived official photo',FM_PHOTO]]);
 assert.ok(!body.includes('![')&&!body.includes('thefork'),'no literal Markdown image');
 assert.ok(!/official (?:store|branch) page/i.test(body),'the 404 branch page is not called verified');
 assert.ok(body.includes('Franco Manca at Crossrail Place')&&body.includes('Crossrail Place, London E14 5AR')&&body.includes('about £9'),'address and meaning kept');
 assert.ok(!body.includes(FM_CW),'the dead branch page is not linked');
 assert.equal(f.traces[0].state,'card_archived_photo');
 // A shortlist keeps another venue's image markup and wording: only the pictured venue's own image is replaced.
 const two=fixture(t,{synthesis:{summary:'Two pizza picks near Canary Wharf',sections:[{title:'Picks',items:[`Franco Manca Canary Wharf: ![Franco Manca Canary Wharf entrance](${THEFORK}) quick sourdough`,'Pizza Pilgrims Canary Wharf: no official photo, Neapolitan pizza with a verified official store page']}],sources:[],followUp:null},sources:[FM_CW,FM_HOME],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(191,'Franco Manca Canary Wharf or Pizza Pilgrims Canary Wharf for pizza? Show a real photo of the Franco Manca Canary Wharf branch'));
 const other=JSON.stringify(two.sends()[0].body);
 assert.ok(other.includes('Pizza Pilgrims Canary Wharf')&&other.includes('Neapolitan pizza'),'the other venue keeps its row');
});

// Batch 2: public research laid out natively, only for an answer built from this turn's public search.
const SPEC_A='https://www.apple.com/iphone-16/specs/',SPEC_B='https://store.google.com/product/pixel_9_specs';
const RESEARCH_ASK='Research and compare iPhone 16 vs Pixel 9 price and updates';
const RESEARCH={summary:'The Pixel 9 is the better buy for most people: cheaper, with a longer update promise',sections:[{title:'Price',items:['iPhone 16: £799','Pixel 9: £699']},{title:'Why',items:['Pixel 9 gets seven years of updates','iPhone 16 has the faster chip “A18” 🚀']},{title:'Background',items:['Both launched in autumn 2024. '+'Supporting detail that runs long. '.repeat(22)+'End of the background']}],sources:[{title:'iPhone 16 specs',url:SPEC_A},{title:'Pixel 9 specs',url:SPEC_B}],followUp:null};
test('research: takeaway first, a narrow table for typed comparable rows, a native list, long prose collapsed, no sources unless asked',async t=>{
 const f=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B]});
 await handleUpdate(update(300,RESEARCH_ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);assert.equal(f.searches(),1,'one search, no extra provider call');const calls=f.modelCalls();
 const blocks=assertRichRequest(f.sends()[0].body) as Data[],cell=(text:unknown,header=false)=>({text:header?{type:'bold',text}:text,...(header?{is_header:true}:{}),align:'left',valign:'top'});
 assert.deepEqual(blocks[0],{type:'paragraph',text:RESEARCH.summary});
 assert.deepEqual(blocks[1],{type:'table',is_compact:true,cells:[[cell('Option',true),cell('Price',true)],[cell('iPhone 16'),cell('£799')],[cell('Pixel 9'),cell('£699')]]});
 assert.deepEqual(blocks[2],{type:'paragraph',text:{type:'bold',text:'Why'}});
 assert.deepEqual(blocks[3],{type:'list',items:RESEARCH.sections[1].items.map(text=>({blocks:[{type:'paragraph',text}]}))});
 assert.deepEqual(blocks[4],{type:'details',summary:{type:'bold',text:'Background'},blocks:[{type:'list',items:[{blocks:[{type:'paragraph',text:RESEARCH.sections[2].items[0]}]}]}]});
 assert.equal(blocks.length,5);assert.ok(!JSON.stringify(blocks).includes('"url"')&&!JSON.stringify(blocks).includes('apple.com'),'sources omitted by default');
 // Source links asked: exactly the reply's validated sources, in order.
 const asked=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B]});
 await handleUpdate(update(301,RESEARCH_ASK+'. Include source links'));
 assert.equal(asked.modelCalls(),calls,'the layout costs no model call');
 const withSources=assertRichRequest(asked.sends()[0].body) as Data[];
 assert.deepEqual(withSources.slice(5),[{type:'paragraph',text:{type:'bold',text:'Sources'}},{type:'list',items:[{blocks:[{type:'paragraph',text:{type:'url',text:'iPhone 16 specs',url:SPEC_A}}]},{blocks:[{type:'paragraph',text:{type:'url',text:'Pixel 9 specs',url:SPEC_B}}]}]}]);
 // Links declined: no source list even though sources were named.
 const declined=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B]});
 await handleUpdate(update(302,RESEARCH_ASK+' with sources but no links'));
 assert.ok(!JSON.stringify(declined.sends()[0].body).includes('"url"'));
});

test('research: an unreturned source is never offered, a forged marker or a one-line answer stays on the text path',async t=>{
 // A source the search did not return is never offered: the layout stands on the search itself, and only the
 // search's own citations can be linked.
 const foreign=fixture(t,{synthesis:{...RESEARCH,sources:[{title:'Elsewhere',url:'https://example.org/unreturned'}]},sources:[SPEC_A,SPEC_B]});
 await handleUpdate(update(303,RESEARCH_ASK+'. Include source links'));
 assert.deepEqual(foreign.sends().map(item=>item.method),['sendRichMessage']);
 const offered=JSON.stringify(foreign.sends()[0].body);
 assert.ok(!offered.includes('example.org')&&!offered.includes('Elsewhere'),'unverified source is not listed');
 assert.deepEqual([...offered.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]).sort(),[SPEC_A,SPEC_B].sort());
 // A model that writes the marker itself is not believed: its own list of pages is discarded, and what can be
 // linked is still only what the search returned.
 const forged=fixture(t,{synthesis:{summary:'Short answer',sections:[{title:'Points',items:['One','Two']}],sources:[],followUp:null,display:{kind:'public_research',v:1,sources:[{title:'Forged',url:'https://forged.example.net/page'}]}},sources:[SPEC_A]});
 await handleUpdate(update(304,RESEARCH_ASK+'. Include source links'));
 const forgedBody=JSON.stringify(forged.sends().map(item=>item.body));
 assert.ok(!forgedBody.includes('forged.example.net')&&!forgedBody.includes('Forged'),'model-supplied marker');
 assert.ok([...forgedBody.matchAll(/"url":"([^"]+)"/g)].every(match=>match[1]===SPEC_A));
 // A one-line answer has nothing to lay out.
 const short=fixture(t,{synthesis:{summary:'The Pixel 9 costs £699',sections:[],sources:[{title:'Pixel 9 specs',url:SPEC_B}],followUp:null},sources:[SPEC_B]});
 await handleUpdate(update(305,'How much is the Pixel 9?'));
 assert.deepEqual(short.sends().map(item=>item.method),['sendMessage']);assert.equal(short.sends()[0].body.text,'The Pixel 9 costs £699');
 // Rich replies switched off: the same research answer goes out as complete text.
 const off=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B],env:{TELEGRAM_RICH_REPLIES:'off'}});
 await handleUpdate(update(306,RESEARCH_ASK));
 assert.ok(off.sends().length>=1&&off.sends().every(item=>item.method==='sendMessage'));
 const text=off.sends().map(item=>String(item.body.text)).join('\n');
 for(const part of ['iPhone 16: £799','Pixel 9 gets seven years of updates','Supporting detail that runs long'])assert.ok(text.includes(part),part);
});

test('research: an uncertain rich delivery is not retried, a definite refusal falls back to the complete text once',async t=>{
 const timeout=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B],rich:()=>new Response('upstream timeout',{status:504})});
 await handleUpdate(update(307,RESEARCH_ASK)).catch(()=>undefined);
 assert.deepEqual(timeout.sends().map(item=>item.method),['sendRichMessage']);assert.equal(timeout.status(307),'uncertain');
 await handleUpdate(update(307,RESEARCH_ASK)).catch(()=>undefined);
 assert.equal(timeout.sends().length,1,'a redelivered update sends nothing');assert.equal(timeout.searches(),1);
 const refused=fixture(t,{synthesis:RESEARCH,sources:[SPEC_A,SPEC_B],rich:()=>Response.json({ok:false,error_code:400,description:'Bad Request: RICH_MESSAGE_INVALID'},{status:400})});
 await handleUpdate(update(308,RESEARCH_ASK));
 assert.equal(refused.sends()[0].method,'sendRichMessage');assert.ok(refused.sends().slice(1).length>=1&&refused.sends().slice(1).every(item=>item.method==='sendMessage'));
 assert.ok(refused.sends().slice(1).map(item=>String(item.body.text)).join('\n').includes('Pixel 9: £699'));
});

test('research citations: exact source identity, readable labels, clickable only when asked and verified; plain text stays classic',async t=>{
 const QUERY='https://shop.example.com/compare?model=pixel-9&region=uk',OTHER='https://shop.example.com/compare?model=pixel-9&region=us';
 const reply=(sourceUrl:string)=>({summary:'The Pixel 9 is cheaper in the UK',sections:[{title:'Why',items:[`UK price is £699 per [the shop listing](${QUERY})`,`Raw cite ${QUERY}.`,'Unverified claim from https://rumours.example.net/leak?id=7 and [a forum](https://forum.example.org/t/1)']}],sources:[{title:'Shop comparison',url:sourceUrl}],followUp:null});
 // The reply cites the same path with a different query or port from the one the search returned: that address
 // is never approved, even with links asked for. Only the exact returned page can be linked.
 for(const [id,wrong] of [[320,OTHER],[321,QUERY.replace('shop.example.com','shop.example.com:8443')]] as const){
  const altered=fixture(t,{synthesis:reply(wrong),sources:[QUERY]});
  await handleUpdate(update(id,RESEARCH_ASK+'. Include source links'));
  assert.deepEqual(altered.sends().map(item=>item.method),['sendRichMessage']);
  const sent=JSON.stringify(altered.sends()[0].body);
  assert.ok(!sent.includes('region=us')&&!sent.includes(':8443'),'an altered query or port is not the verified page');
  assert.ok([...sent.matchAll(/"url":"([^"]+)"/g)].every(match=>match[1]===QUERY),'only the exact returned address');
 }
 // Default: readable labels, no address and nothing clickable.
 const plain=fixture(t,{synthesis:reply(QUERY),sources:[QUERY]});
 await handleUpdate(update(322,RESEARCH_ASK));
 const body=JSON.stringify(assertRichRequest(plain.sends()[0].body));
 assert.ok(!body.includes('http')&&!body.includes('"url"')&&!body.includes(']('),'no raw address, Markdown or link by default');
 for(const kept of ['UK price is £699 per the shop listing','Raw cite Shop comparison','Unverified claim from rumours.example.net and a forum'])assert.ok(body.includes(kept),kept);
 // Links declined: the same, still a rich message.
 const none=fixture(t,{synthesis:reply(QUERY),sources:[QUERY]});
 await handleUpdate(update(323,RESEARCH_ASK+', no links'));
 assert.deepEqual(none.sends().map(item=>item.method),['sendRichMessage']);
 assert.ok(!JSON.stringify(none.sends()[0].body).includes('http'));
 // Links asked: only the exact verified source is clickable, with its exact query.
 const asked=fixture(t,{synthesis:reply(QUERY),sources:[QUERY]});
 await handleUpdate(update(324,RESEARCH_ASK+'. Include source links'));
 const linked=JSON.stringify(assertRichRequest(asked.sends()[0].body));
 const urls=[...linked.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]);
 assert.ok(urls.length>=2&&urls.every(url=>url===QUERY),'only the exact verified address');
 assert.ok(!linked.includes('rumours.example.net/leak')&&!linked.includes('forum.example.org/t'),'an unverified citation is never an address');
 // "Plain text" is an ordinary message; nothing rich is sent.
 const text=fixture(t,{synthesis:reply(QUERY),sources:[QUERY]});
 await handleUpdate(update(325,RESEARCH_ASK+', plain text'));
 assert.ok(text.sends().length>=1&&text.sends().every(item=>item.method==='sendMessage'));
 // The Dishoom branch page returned by search without its trailing slash is still read once.
 const slash=fixture(t,{synthesis:{summary:'Yes, Dishoom King’s Cross is a good dinner pick',sections:[],sources:[],followUp:null},sources:[DISHOOM_KX.replace(/\/$/,'')],pages:{[DISHOOM_KX]:DISHOOM_KX_PAGE,[DISHOOM_KX.replace(/\/$/,'')]:DISHOOM_KX_PAGE}});
 await handleUpdate(update(326,LIVE_DISHOOM_ASK));
 assert.deepEqual(targets(assertRichRequest(slash.sends()[0].body)).photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]]);
});

test('research layout is not used when the turn put a private note in context',async t=>{
 const QUERY='https://shop.example.com/compare?model=pixel-9';
 const f=fixture(t,{synthesis:{summary:'The Pixel 9 is cheaper',sections:[{title:'Why',items:['Pixel 9 costs £699','iPhone 16 costs £799']}],sources:[{title:'Shop comparison',url:QUERY}],followUp:null},sources:[QUERY],router:input=>({name:'search_personal_sources',arguments:{query:input.slice(0,200)}})});
 await environment.DB.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').bind('note','owner','source',JSON.stringify({provider:'notion',title:'iPhone 16 vs Pixel 9 price and updates',content:'Research and compare iPhone 16 vs Pixel 9 price and updates: my budget is £700',status:'ready',revision:1})).run();
 await handleUpdate(update(330,RESEARCH_ASK));
 assert.ok(f.sends().length>=1&&f.sends().every(item=>item.method==='sendMessage'),'a turn with private context keeps the ordinary reply');
});

test('v292 Dishoom shape: search returned the branch page beside an estate page and other paths on the same site; the catalogued page is the one read, and one rich message carries the branch photo',async t=>{
 const empty=padded('<!DOCTYPE html><html><head><title>Dishoom</title></head><body><div id="app"></div></body></html>',833_565);
 const reply={summary:'Yes, Dishoom King’s Cross is a good dinner pick: Bombay comfort food in a big Victorian transit shed',sections:[{title:'Details',items:[`![Dishoom King’s Cross](${DISHOOM_PHOTO})`,'Official website: https://www.dishoom.com/kings-cross/','Menu: https://www.dishoom.com/menu/kings-cross-all-day/','Address: 5 Stable Street, London N1C 4AB']}],sources:[],followUp:null};
 const bare='https://dishoom.com/kings-cross',tagged='https://www.dishoom.com/kings-cross/?utm_source=google',story='https://www.dishoom.com/kings-cross/story/',other='https://www.dishoom.com/covent-garden/';
 const every=(page:unknown)=>Object.fromEntries([DISHOOM_KX,bare,tagged,story,other,DISHOOM_MENU,DISHOOM_HOME].map(url=>[url,page]));
 for(const [id,sources] of [
  [340,[KX_ESTATE,DISHOOM_KX,story]],
  [341,[KX_ESTATE,bare,DISHOOM_KX,DISHOOM_MENU]],
  [342,[tagged,KX_ESTATE,DISHOOM_KX]],
  [343,[story,DISHOOM_HOME,KX_ESTATE,bare]],
  [344,[other,KX_ESTATE,tagged,DISHOOM_MENU]],
 ] as const){
  const f=fixture(t,{synthesis:reply,sources:[...sources],pages:every(empty) as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],`case ${id}: one rich message`);
  const blocks=assertRichRequest(f.sends()[0].body),found=targets(blocks),body=JSON.stringify(f.sends()[0].body);
  assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]],`case ${id}: the branch’s own photo, inline`);
  assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]],`case ${id}`);
  assert.ok(!body.includes('![')&&body.split(DISHOOM_PHOTO).length===2,`case ${id}: the photo address appears once, as the photo`);
  assert.deepEqual(f.pageRequests,[DISHOOM_KX],`case ${id}: one read, of the catalogued branch page`);
  assert.equal(f.traces[0].state,'card_pinned_branch');assert.equal(f.traces[0].pageSource,'catalog');assert.equal(f.traces[0].page,'unsupported_or_empty');
  assert.equal(f.searches(),1);
 }
 // The reply names the branch loosely ("Dishoom in King's Cross", "Dishoom's King's Cross branch") and cites its canonical page.
 for(const [id,summary] of [[350,'Yes, Dishoom in King’s Cross is a good dinner pick'],[351,'Yes, Dishoom’s King’s Cross branch is a good dinner pick'],[352,'Yes, it’s a good dinner pick']] as const){
  // The picture's alt text does not name the branch either: only the wording above and the canonical link do.
  const f=fixture(t,{synthesis:{...reply,summary,sections:[{title:'Details',items:[`![Restaurant interior](${DISHOOM_PHOTO})`,...reply.sections[0].items.slice(1)]}]},sources:[KX_ESTATE,DISHOOM_KX,DISHOOM_MENU],pages:every(empty) as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],`case ${id}: one rich message`);
  const found=targets(assertRichRequest(f.sends()[0].body)),body=JSON.stringify(f.sends()[0].body);
  assert.deepEqual(found.photos.map(([,url])=>url),[DISHOOM_PHOTO],`case ${id}: the branch’s own photo, inline`);
  assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]],`case ${id}`);
  assert.ok(!body.includes('![')&&body.split(DISHOOM_PHOTO).length===2,`case ${id}`);
  assert.equal(f.traces[0].state,'card_pinned_branch');assert.equal(f.traces[0].pageSource,'catalog');
 }
 // Still closed with those same results: the catalogued page not found or gone, redirected, or declaring another place.
 for(const [id,page] of [[345,{status:404}],[346,{status:410}],[347,{redirect:DISHOOM_HOME}],[348,dishoomBranch(DISHOOM_KX,'Covent Garden','12 Upper St Martin’s Lane','WC2H 9FB',DISHOOM_PHOTO)]] as const){
  const closed=fixture(t,{synthesis:{...reply,sections:[]},sources:[KX_ESTATE,bare,DISHOOM_KX,story],pages:{...every(empty),[DISHOOM_KX]:page} as never});
  await handleUpdate(update(id,LIVE_DISHOOM_ASK));
  assert.equal(closed.sends().length,1,`case ${id}`);
  assert.ok(!JSON.stringify(closed.sends()[0].body).includes(DISHOOM_PHOTO),`case ${id}: no pinned photo`);
  assert.notEqual(closed.traces[0].state,'card_pinned_branch');
 }
});

test('v292 Franco shape: no bare ": link" row for the parent-company store page, and no credit for a photo that was replaced',async t=>{
 const THEFORK='https://cdn.thefork.com/tf-lab/image/upload/w_664,h_374/restaurant/franco-manca-canary-wharf/entrance.jpg',TORIDOLL='https://stores.toridoll.com/fm0029',GUIDE='https://www.timeout.com/london/restaurants/franco-manca';
 const reply={summary:'Franco Manca at Crossrail Place, with a branch photo and verified official store page',sections:[{title:'Franco Manca, Canary Wharf',items:[`![Franco Manca Canary Wharf entrance](${THEFORK})`,'Address: Crossrail Place, London E14 5AR',`Verified official store page: ${TORIDOLL}`,'Worth going: yes for quick, cheap sourdough pizza from about £9']}],sources:[{title:'TheFork branch photo',url:'https://www.thefork.co.uk/restaurant/franco-manca-canary-wharf-r1'},{title:'Time Out on Franco Manca',url:GUIDE}],followUp:null};
 const plain=fixture(t,{synthesis:reply,sources:[FM_CW,FM_HOME,TORIDOLL,GUIDE],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(360,LIVE_FM_ASK.replace(' Include source links','')));
 assert.deepEqual(plain.sends().map(item=>item.method),['sendRichMessage']);
 const body=JSON.stringify(plain.sends()[0].body);
 assert.deepEqual(targets(assertRichRequest(plain.sends()[0].body)).photos,[['Franco Manca Canary Wharf, archived official photo',FM_PHOTO]]);
 assert.ok(!body.includes('toridoll')&&!body.includes('": ')&&!/"(?:[-•]\s*)?:\s/.test(body),'no bare punctuation row, no link without sources asked');
 assert.ok(!body.includes('TheFork')&&!body.includes('Sources'),'sources stay off by default');
 assert.ok(body.includes('Crossrail Place, London E14 5AR')&&body.includes('about £9'),'facts kept');
 // Sources asked: the store page is a labelled source, the replaced photo's credit is gone, the unrelated source stays.
 const asked=fixture(t,{synthesis:reply,sources:[FM_CW,FM_HOME,TORIDOLL,GUIDE],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(361,LIVE_FM_ASK));
 const linked=JSON.stringify(asked.sends()[0].body);
 assert.ok(linked.includes('Store page (stores.toridoll.com)')&&linked.includes(TORIDOLL),'labelled store page source');
 assert.ok(linked.includes('Time Out on Franco Manca')&&!linked.includes('TheFork'),'media-only credit dropped, other source kept');
 assert.ok(!linked.includes(FM_CW)&&!/official (?:store|branch) page/i.test(linked),'the dead branch page is neither linked nor vouched for'); // A store row whose address cannot be parsed never stops the reply: it is still sent once, with the photo.
 const broken=fixture(t,{synthesis:{...reply,sections:[{title:'Franco Manca, Canary Wharf',items:['Address: Crossrail Place, London E14 5AR','Verified official store page: https://:80']}]},sources:[FM_CW,FM_HOME,GUIDE],pages:{[FM_HOME]:'<html></html>'}});
 await handleUpdate(update(362,LIVE_FM_ASK));
 assert.deepEqual(broken.sends().map(item=>item.method),['sendRichMessage']);
 assert.ok(JSON.stringify(broken.sends()[0].body).includes('Crossrail Place, London E14 5AR'));
});

test('v292 research shape: the final reply kept no sources, the public search evidence still earns the layout and its exact citations when asked',async t=>{
 const EARTH='https://science.nasa.gov/earth/facts/',MARS='https://science.nasa.gov/mars/facts/?utm_source=openai';
 const NASA_ASK='Research the public web and compare Earth and Mars using NASA figures. Start with a one-sentence takeaway. In a section titled Mean radius, use exactly two rows. Then add a Details section explaining mean versus equatorial radius';
 const answer={summary:'Earth is nearly twice as wide as Mars',sections:[{title:'Mean radius',items:['Earth: 6,371 km','Mars: 3,389.5 km']},{title:'Details',items:['Mean radius averages the whole body, while the equatorial radius is measured at the bulge (see https://rumours.example.net/radius). '+'A spinning planet is wider at its equator. '.repeat(14)+'That is why the two figures differ']}],sources:[],followUp:null};
 // Default: native layout, no source list and no address.
 const plain=fixture(t,{synthesis:answer,sources:[EARTH,MARS]});
 await handleUpdate(update(370,NASA_ASK));
 assert.deepEqual(plain.sends().map(item=>item.method),['sendRichMessage']);
 const body=JSON.stringify(assertRichRequest(plain.sends()[0].body));
 assert.ok(body.includes('6,371 km')&&body.includes('3,389.5 km')&&body.includes('That is why the two figures differ'),'full content');
 assert.ok(!body.includes('http')&&!body.includes('"url"')&&!body.includes('Sources'),'no links by default');
 assert.deepEqual(plain.research,['{"reason":"marked"}']);
 // Links asked: exactly the search's own citations, query intact, and never the address only the model wrote.
 const asked=fixture(t,{synthesis:answer,sources:[EARTH,MARS]});
 await handleUpdate(update(371,NASA_ASK+'. Include links to your official NASA sources'));
 assert.deepEqual(asked.sends().map(item=>item.method),['sendRichMessage']);
 const linked=JSON.stringify(assertRichRequest(asked.sends()[0].body));
 assert.deepEqual([...linked.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]).sort(),[EARTH,MARS].sort());
 assert.ok(!linked.includes('rumours.example.net/radius'),'an unverified address is never clickable or shown');
 assert.deepEqual(asked.research,['{"reason":"marked"}'],'the trace carries one enum value: no content or address');
});

test('v292 JPL probe shape: an explicit public-web research ask naming a page is research, not shopping, and its exact source can be linked',async t=>{
 const JPL='https://ssd.jpl.nasa.gov/planets/phys_par.html';
 const ASK=`New topic. Use only the public web for this question. Read NASA JPL’s ${JPL} and compare the mean radii of Jupiter and Saturn. Use a section titled Mean radius with exactly two rows. Include the exact NASA source link`;
 const answer={summary:'Jupiter is about a fifth wider than Saturn',sections:[{title:'Mean radius',items:['Jupiter: 69,911 km','Saturn: 58,232 km']}],sources:[{title:'Planetary Physical Parameters',url:JPL}],followUp:null};
 const f=fixture(t,{synthesis:answer,sources:[JPL],pages:{[JPL]:'<html><head><title>Planetary Physical Parameters</title></head><body><p>Jupiter mean radius 69911 km. Saturn mean radius 58232 km.</p></body></html>'}});
 await handleUpdate(update(380,ASK));
 assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage']);
 const body=JSON.stringify(assertRichRequest(f.sends()[0].body));
 assert.ok(body.includes('69,911 km')&&body.includes('58,232 km')&&!/product page/i.test(body));
 assert.deepEqual([...new Set([...body.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]))],[JPL],'only the exact grounded source');
 assert.deepEqual(f.research,['{"reason":"marked"}']);
});

test('v294 Dishoom shape: the estate site comes first and the reply says "The King’s Cross branch"; the catalogued branch is the one venue, and a real second venue is still a shortlist',async t=>{
 const empty=padded('<!DOCTYPE html><html><head><title>Dishoom</title></head><body><div id="app"></div></body></html>',833_565);
 const ESTATE_PHOTO='https://www.kingscross.co.uk/media/Dishoom-Kings-Cross-1.jpg';
 const reply={summary:'Yes, it’s a lively pick for dinner. The King’s Cross branch is at 5 Stable Street, London N1C 4AB',sections:[{title:'Dishoom King’s Cross',items:[`Official website: ${DISHOOM_KX}`,`Menu: ${DISHOOM_MENU}`,`![Dishoom at King’s Cross](${ESTATE_PHOTO})`]}],sources:[],followUp:null};
 const pages={[DISHOOM_KX]:empty,[DISHOOM_MENU]:empty,[DISHOOM_HOME]:empty,[KX_ESTATE]:head(KX_ESTATE,{'og:title':'Dishoom | The King’s Cross','og:image':ESTATE_PHOTO},[])};
 for(const [id,sources,ask] of [
  [400,[KX_ESTATE,DISHOOM_KX,DISHOOM_MENU],LIVE_DISHOOM_ASK],
  [401,[KX_ESTATE,'https://www.kingscross.co.uk/',DISHOOM_MENU,DISHOOM_KX],LIVE_DISHOOM_ASK],
  [402,[KX_ESTATE,DISHOOM_KX,DISHOOM_MENU],LIVE_DISHOOM_ASK.replace('Dishoom King’s Cross','Dishoom, King’s Cross,')],
 ] as const){
  const f=fixture(t,{synthesis:reply,sources:[...sources],pages:pages as never});
  await handleUpdate(update(id,ask));
  assert.deepEqual(f.sends().map(item=>item.method),['sendRichMessage'],`case ${id}: one rich message`);
  const found=targets(assertRichRequest(f.sends()[0].body)),body=JSON.stringify(f.sends()[0].body);
  assert.deepEqual(found.photos,[['Dishoom King’s Cross',DISHOOM_PHOTO]],`case ${id}: the branch’s own photo`);
  assert.deepEqual(found.buttons.map(([label,url])=>[label,url.split('?')[0]]),[['Website',DISHOOM_KX],['Map','https://www.google.com/maps/search/'],['Menu',DISHOOM_MENU]],`case ${id}`);
  assert.ok(!body.includes('![')&&!body.includes('kingscross.co.uk')&&!/The King’s Cross: /.test(body),`case ${id}: no estate card, link or picture`);
  assert.deepEqual(f.pageRequests,[DISHOOM_KX],`case ${id}: one read, of the catalogued branch page`);
  assert.equal(f.traces[0].state,'card_pinned_branch');assert.equal(f.traces[0].pageSource,'catalog');
 }
 // Still closed: the catalogued page is gone, or the question names a second Dishoom branch.
 const gone=fixture(t,{synthesis:reply,sources:[KX_ESTATE,DISHOOM_KX,DISHOOM_MENU],pages:{...pages,[DISHOOM_KX]:{status:404}} as never});
 await handleUpdate(update(403,LIVE_DISHOOM_ASK));
 assert.ok(!JSON.stringify(gone.sends()).includes(DISHOOM_PHOTO));assert.notEqual(gone.traces[0].state,'card_pinned_branch');
 const two=fixture(t,{synthesis:reply,sources:[KX_ESTATE,DISHOOM_KX,DISHOOM_CG],pages:pages as never});
 await handleUpdate(update(404,'Dishoom King’s Cross or Dishoom Covent Garden for dinner? Show a photo of the branch'));
 assert.notEqual(two.traces[0].state,'card_pinned_branch');
});

test('v294 shortlist regression: a real second venue beside the pinned branch keeps its own entry, and an area written with "The" is still only the area',()=>{
 const reply={summary:'Two good dinner picks',sections:[{title:'Picks',items:[`Dishoom King’s Cross: Bombay comfort food. ${DISHOOM_KX}`,`The Delaunay: grand European cafe. ${DELAUNAY}`]}],sources:[],followUp:null};
 const message='Compare Dishoom King’s Cross and The Delaunay for dinner, with a photo of each and their websites';
 const evidence={urls:[KX_ESTATE,DISHOOM_KX,DELAUNAY],citations:[[KX_ESTATE,'Dishoom | The King’s Cross'],[DISHOOM_KX,TITLES[DISHOOM_KX]],[DELAUNAY,TITLES[DELAUNAY]]].map(([url,title])=>({url,title}))};
 const first=buildVenueCards({reply:reply as never,message,evidence});
 assert.deepEqual(first.readUrls,[DISHOOM_KX,DELAUNAY]);
 const built=buildVenueCards({reply:reply as never,message,evidence,places:[...venuePagePlaces(DISHOOM_KX_PAGE,DISHOOM_KX),...venuePagePlaces(DELAUNAY_PAGE,DELAUNAY)]});
 assert.deepEqual(built.cards.map(card=>[card.name,card.website,card.listed]),[['Dishoom King’s Cross',DISHOOM_KX,true],['The Delaunay',DELAUNAY,true]]);
});

test('v294 public-only scope: "use only the public web" answers from the current request alone, with earlier private turns and memory left out',async t=>{
 const JPL='https://ssd.jpl.nasa.gov/planets/phys_par.html';
 const ASK=`New topic. Use only the public web for this question. Read NASA JPL’s ${JPL} and compare the mean radii of Jupiter and Saturn. Use a section titled Mean radius with exactly two rows. Include the exact NASA source link`;
 const answer={summary:'Jupiter is about a fifth wider than Saturn',sections:[{title:'Mean radius',items:['Jupiter: 69,911 km','Saturn: 58,232 km']}],sources:[{title:'Planetary Physical Parameters',url:JPL}],followUp:null};
 let personal=true;
 const f=fixture(t,{synthesis:answer,sources:[JPL],pages:{[JPL]:'<html><head><title>Planetary Physical Parameters</title></head><body><p>Jupiter mean radius 69911 km. Saturn mean radius 58232 km.</p></body></html>'},router:input=>personal?{name:'search_personal_sources',arguments:{query:input.slice(0,200)}}:{name:'search_public_web',arguments:{query:'SECRET-REWRITE Jupiter and Saturn mean radii for the telescope budget'}}});
 await environment.DB.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').bind('note','owner','source',JSON.stringify({provider:'notion',title:'Jupiter and Saturn telescope budget',content:'SECRET-NOTE my telescope budget for Jupiter and Saturn is £700',status:'ready',revision:1})).run();
 await environment.DB.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').bind('memory-1','owner','memory',JSON.stringify({title:'Jupiter and Saturn mean radii preference',content:'SECRET-MEMORY prefers Jupiter and Saturn mean radii in miles',origin:'manual',reviewed:true,status:'active'})).run();
 // Two earlier turns that used the private note, so the thread carries private provenance.
 await handleUpdate(update(410,'What is my telescope budget for Jupiter and Saturn?'));
 await handleUpdate(update(411,'And what did my Jupiter and Saturn telescope budget note say?'));
 personal=false;
 const before=f.sends().length;const bodies:string[]=[];const inner=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{if(new URL(String(input)).hostname==='api.openai.com'&&typeof init?.body==='string')bodies.push(init.body);return inner(input,init);};
 const gmail=f.other.length;
 await handleUpdate(update(412,ASK));
 const sent=f.sends().slice(before);
 assert.deepEqual(sent.map(item=>item.method),['sendRichMessage']);
 const body=JSON.stringify(assertRichRequest(sent[0].body));
 assert.ok(body.includes('69,911 km')&&body.includes('58,232 km'));
 assert.deepEqual([...new Set([...body.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]))],[JPL],'only the exact NASA source');
 assert.equal(f.research.at(-1),'{"reason":"marked"}');
 // The existing turn router still sees recent turns to tell a read from an action; search and synthesis do not.
 const work=bodies.filter(text=>!((JSON.parse(text) as Data).tools as Data[]|undefined)?.some(tool=>tool.name==='search_public_web'));
 assert.ok(work.length>=2&&work.some(text=>text.includes('web_search'))&&work.every(text=>!/SECRET-|telescope budget/.test(text)),'neither the public search nor the synthesis carries the note, the memory or the earlier turns, nor the router’s rewritten query');
 assert.ok(work.every(text=>text.includes('Use only the public web for this question')),'each works from the owner’s own request');
 assert.equal(f.other.length,gmail,'no private provider request');
 // A mixed ask keeps its ordinary path: the earlier turns stay in context and the layout is not used.
 await handleUpdate(update(413,`Use the public web and my telescope budget note: compare the mean radii of Jupiter and Saturn from ${JPL}`));
 assert.notEqual(f.research.at(-1),'{"reason":"marked"}');
 // A declined note beside a positive private ask is mixed too.
 await handleUpdate(update(414,`Use only the public web. Don’t use my notes but check my inbox. Compare the mean radii of Jupiter and Saturn from ${JPL}`));
 assert.notEqual(f.research.at(-1),'{"reason":"marked"}');
});
