import {readBounded} from './public-page-watch';
import type {AssistantReply} from './format';
import {reserveMonitorRead} from './monitor-limits';

const origin='https://hodmedods.co.uk';
const catalogue={
 oats:{id:'2223503769654',handle:'jumbo-oats-organic',name:'Jumbo Oats, Organic',aliases:['organic jumbo oats','jumbo oats','organic oats','oats']},
 yellow:{id:'456602732',handle:'split-yellow-peas',name:'Split Yellow Peas',aliases:['split yellow peas','yellow split peas']},
 lentils:{id:'15757633257846',handle:'speckled-green-lentils',name:'Speckled Green Lentils',aliases:['speckled green lentils','speckled lentils']},
 carlin:{id:'4496434888844',handle:'black-badger-carlin-peas-non-organic',name:'Whole Carlin Peas',aliases:['whole carlin peas','carlin peas']},
} as const;
export const groceryMenu=Object.entries(catalogue).map(([id,product])=>({id,name:product.name}));
type Product=keyof typeof catalogue;
type Pack='500g'|'1kg';
type Line={product:Product;pack:Pack|null;quantity:number};
type Selection={lines:Line[];budget:number|null;strict:boolean};
export type GroceryInterpretation={items:{product:string;pack:Pack|null;quantity:number}[];unmatched:string[];budget:{amount:string;strict:boolean}|null;notice?:string};
type Offer={variant:string;sku:string;pack:Pack;product:Product;quantity:number;pence:number};
export type GroceryBasketState={selection:Selection;offers?:Offer[];expires:number};
type State=GroceryBasketState;
type Result={reply:AssistantReply;pending?:State;status:'needs_input'|'evidence_ready'|'incomplete'};
type Json=Record<string,unknown>;
const object=(v:unknown):Json=>typeof v==='object'&&v!==null&&!Array.isArray(v)?v as Json:{};
const menu='Choose organic jumbo oats, split yellow peas, speckled green lentils or whole Carlin peas. Specify a 500g or 1kg pack and one to six packs per item. For example, “Grocery basket: 2 x 500g jumbo oats and 1kg split yellow peas, under £10”.';
const initial=():Selection=>({lines:[],budget:null,strict:false});
const cash=(p:number)=>'£'+(p/100).toFixed(2);
const price=(v:unknown)=>typeof v==='string'&&/^\d{1,4}(?:\.\d{1,2})?$/.test(v)?Number(v.split('.')[0])*100+Number((v.split('.')[1]??'').padEnd(2,'0')):NaN;
const size=(v:string):Pack|null=>{const s=v.toLowerCase().replace(/\s/g,'');return s==='500g'?'500g':s==='1kg'?'1kg':null;};
const answer=(summary:string,status:Result['status']='needs_input',pending?:State,sections:AssistantReply['sections']=[],sources:AssistantReply['sources']=[]):Result=>({reply:{summary,sections,sources,followUp:null},status,pending});
const query=`query OronGrocery($ids:[ID!]!) @inContext(country:GB){
 localization{country{isoCode}} nodes(ids:$ids){...on Product{id handle title onlineStoreUrl requiresSellingPlan
 variants(first:12){pageInfo{hasNextPage} nodes{id sku title selectedOptions{name value} availableForSale currentlyNotInStock quantityRule{minimum maximum increment} price{amount currencyCode}}}}}}`;
async function read(path:string,body?:unknown){
 const r=await fetch(origin+path,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{}),headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},credentials:'omit',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
 if(!r.ok||!/^application\/json\b/i.test(r.headers.get('content-type')??'')){await r.body?.cancel();throw Error('Invalid catalogue response');}
 return object(JSON.parse(await readBounded(r,180_000)));
}
async function offersFor(s:Selection):Promise<Offer[]>{
 const ids=s.lines.map(l=>'gid://shopify/Product/'+catalogue[l.product].id);
 const root=await read('/api/2026-10/graphql.json',{query,variables:{ids}});
 const data=object(root.data),localized=object(object(data.localization).country);
 if(root.errors||localized.isoCode!=='GB'||!Array.isArray(data.nodes)||data.nodes.length!==ids.length)throw Error('UK catalogue unavailable');
 return s.lines.map((line,i)=>{
  const info=catalogue[line.product],p=object((data.nodes as unknown[])[i]),variants=object(p.variants);
  if(p.id!==ids[i]||p.handle!==info.handle||p.title!==info.name||p.onlineStoreUrl!==origin+'/products/'+info.handle||p.requiresSellingPlan!==false||!Array.isArray(variants.nodes)||object(variants.pageInfo).hasNextPage!==false)throw Error('Product identity unavailable');
  const matches=variants.nodes.map(object).filter(v=>{
   const options=v.selectedOptions;if(!Array.isArray(options)||options.length!==1)return false;
   const option=object(options[0]);return option.name==='Size - buy more & save'&&typeof option.value==='string'&&v.title===option.value&&size(option.value.replace(/\s*-\s*SAVE \d+%$/i,''))===line.pack;
  });
  if(matches.length!==1)throw Error('Pack unavailable');
  const v=matches[0],id=typeof v.id==='string'?/^gid:\/\/shopify\/ProductVariant\/([1-9]\d{0,19})$/.exec(v.id):null;
  const rule=object(v.quantityRule),cost=object(v.price),pence=price(cost.amount);
  if(!id||v.availableForSale!==true||v.currentlyNotInStock!==false||typeof v.sku!=='string'||!/^[-A-Za-z0-9_/]{1,60}$/.test(v.sku)||cost.currencyCode!=='GBP'||!Number.isSafeInteger(pence)||pence<=0||
   !Number.isSafeInteger(rule.minimum)||Number(rule.minimum)<1||Number(rule.minimum)>line.quantity||!Number.isSafeInteger(rule.increment)||Number(rule.increment)<1||line.quantity%Number(rule.increment)!==0||
   (rule.maximum!==null&&(!Number.isSafeInteger(rule.maximum)||line.quantity>Number(rule.maximum))))throw Error('Variant or quantity unavailable');
  return {product:line.product,variant:id[1],sku:v.sku,pack:line.pack!,quantity:line.quantity,pence};
 });
}
async function basketUrl(offers:Offer[]){
 const profile=await read('/.well-known/ucp'),caps=object(object(profile.ucp).capabilities),links=caps['dev.ucp.shopping.permalink'];
 if(!Array.isArray(links)||!links.some(x=>{const p=object(x);return p.version==='2026-08-25'&&object(p.config).endpoint===origin+'/buy';}))throw Error('Basket capability unavailable');
 const u=new URL('/buy/'+offers.map(o=>o.variant+':'+o.quantity).join(','),origin);
 u.searchParams.set('continue_to','/cart');return u.href;
}
function parse(text:string):Selection|null{
 let input=text.toLowerCase().replace(/[’']/g,'').replace(/[.!?]$/,'').trim();
 const s=initial(),cap=input.match(/(?:[,;]\s*|\s+)(under|below|up to|at most)\s*£\s*(\d{1,3}(?:\.\d{1,2})?)$/);
 if(cap){s.strict=['under','below'].includes(cap[1]);s.budget=price(cap[2]);input=input.slice(0,cap.index).trim();}
 input=input.replace(/\s+(?:from|at) hodmedods(?: wholefoods)?$/,'').replace(/\b(jumbo oats), organic\b/g,'organic $1');
 for(let part of input.split(/\s*(?:,|\band\b|\+)\s*/)){
  part=part.replace(/^of\s+/,'').trim();let quantity=1;
  const count=part.match(/^(\d+)\s*(?:[x×]\s*|(?:packs?|bags?)\s+of\s+)/);if(count){quantity=Number(count[1]);part=part.slice(count[0].length);}
  if(!Number.isInteger(quantity)||quantity<1||quantity>6)return null;
  const pack=part.match(/\b(500\s*g|1\s*kg)\b/i);
  const label=part.replace(/\b(500\s*g|1\s*kg)\b/i,'').replace(/\b(?:of|pack|bag)\b/g,'').trim().replace(/\s+/g,' ');
  const match=(Object.entries(catalogue) as [Product,typeof catalogue[Product]][]).find(([,v])=>(v.aliases as readonly string[]).includes(label));
  if(!match||s.lines.some(l=>l.product===match[0])||s.lines.length>=4)return null;
  s.lines.push({product:match[0],pack:pack?size(pack[0]):null,quantity});
 }
 return s.lines.length?s:null;
}

const normalized=(value:string)=>value.toLowerCase().replace(/[’']/g,'').replace(/\s+/g,' ').trim();
export function matchGroceryProduct(label:string):Product|null{
 const name=normalized(label);
 const match=(Object.entries(catalogue) as [Product,typeof catalogue[Product]][]).find(([,item])=>(item.aliases as readonly string[]).includes(name));
 return match?.[0]??null;
}
const unsupportedConstraint=(text:string)=>{
 if(/\b(?:deliver(?:ed|y)?|shipping|postage|arrive|arrival|collect(?:ion)?|allerg(?:en|y|ic|ies)|gluten[- ]free|nut[- ]free|dairy[- ]free|vegan|vegetarian|organic only)\b/i.test(text))return 'Delivery, collection and dietary requirements are not checked by this item quote.';
 if(/\b(?:at|from)\s+(?!most\b|hodmedod[’']?s\b)[a-z]/i.test(text))return 'This item quote only checks the Hodmedod’s UK shop.';
 return undefined;
};
function requestParts(text:string){
 let input=text.trim().replace(/[.!?]$/,'').trim(),budget:{amount:string;strict:boolean}|null=null,invalidBudget=false;
 const cap=input.match(/(?:[,;]\s*|\s+)(under|below|up to|at most)\s*£\s*([^\s,;]*)\s*$/i);
 if(cap){
  const pennies=price(cap[2]);
  if(Number.isSafeInteger(pennies)&&pennies>0&&pennies<=99999)budget={amount:(pennies/100).toFixed(2),strict:/^(under|below)$/i.test(cap[1])};
  else invalidBudget=true;
  input=input.slice(0,cap.index).trim();
 }
 input=input.replace(/^(?:(?:please|can you|could you)\s+)*(?:(?:grocery\s+basket)\s*[:;,]?\s*|(?:(?:buy|get|order|add|make|prepare)\s+(?:me\s+)?(?:a\s+)?(?:grocery\s+)?(?:list|basket)?\s*(?:of|with)?\s*))/i,'');
 input=input.replace(/\s+(?:from|at) hodmedods(?: wholefoods)?$/i,'').replace(/\b(jumbo oats), organic\b/i,'organic $1');
 return {input,budget,invalidBudget};
}
function parseRequestLine(raw:string):{line:Line}|{unmatched:string}{
 let part=normalized(raw).replace(/^[\s:*-]+|[\s:*-]+$/g,'');
 if(!part)return {unmatched:''};
 let quantity=1;
 const count=part.match(/^(\d+)\s*(?:[x×]\s*|(?:packs?|bags?)\s+(?:of\s+)?)/);
 if(count){quantity=Number(count[1]);part=part.slice(count[0].length).trim();}
 else {
  const trailing=part.match(/\s+[x×]\s*(\d+)$/);
  if(trailing){quantity=Number(trailing[1]);part=part.slice(0,trailing.index).trim();}
 }
 if(!Number.isInteger(quantity)||quantity<1||quantity>6)return {unmatched:raw.trim().slice(0,180)};
 const packMatch=part.match(/\b(500\s*g|1\s*kg)\b/i),pack=packMatch?size(packMatch[0]):null;
 const label=part.replace(/\b(500\s*g|1\s*kg)\b/i,'').replace(/\b(?:of|pack|bag)\b/g,'').replace(/\s+/g,' ').trim();
 const product=matchGroceryProduct(label);
 return product?{line:{product,pack,quantity}}:{unmatched:raw.trim().slice(0,180)};
}
export function interpretGroceryRequest(text:string):GroceryInterpretation{
 if(typeof text!=='string'||text.length>600||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))throw new Error('Use a grocery request under 600 characters.');
 const {input,budget,invalidBudget}=requestParts(text),constraint=unsupportedConstraint(text),parts=input.split(/\s*(?:,|;|\n|\band\b|\+)\s*/i).filter(Boolean),lines:Line[]=[],unmatched:string[]=[];
 const notice=constraint??(invalidBudget?'I couldn’t safely interpret that budget, so no items were sent for a quote.':undefined);
 if(notice)return {items:[],unmatched:[],budget,notice};
 for(const raw of parts){
  const parsed=parseRequestLine(raw);
  if('unmatched' in parsed){if(parsed.unmatched)unmatched.push(parsed.unmatched);continue;}
  const previous=lines.find(row=>row.product===parsed.line.product);
  if(!previous){if(lines.length<4)lines.push(parsed.line);else unmatched.push(raw.trim().slice(0,180));continue;}
  if(previous.pack===parsed.line.pack&&previous.quantity+parsed.line.quantity<=6)previous.quantity+=parsed.line.quantity;
  else unmatched.push(raw.trim().slice(0,180));
 }
 return {items:lines.map(line=>({product:line.product,pack:line.pack,quantity:line.quantity})),unmatched,budget};
}
const confirm=/^(?:prepare (?:the |my )?(?:grocery )?basket link|confirm grocery basket)[.!]?$/i;
const cancelBasket=/^(?:cancel (?:grocery )?basket|never mind)[.!]?$/i;
function groceryCommand(text:string){
 const cue=/^(?:(?:can you |could you |please )*(?:(?:prepare|make|build|review|start)(?: me)?\s+)?(?:a |my |the )?(?:(?:hodmedod['’]?s|uk)\s+)?grocery basket)\b\s*(?:[:;,]|with\b|of\b|for\b)?\s*/i.exec(text);
 const direct=/^(?:buy|get|find)(?: me)?\s+([^?!]{1,220})\s+(?:at|from)\s+hodmedod['’]?s(?: wholefoods)?[.!?]?$/i.exec(text);
 const named=/^(?:(?:please|can you|could you)\s+)*(?:buy|get|order)(?: me)?\s+(.+)$/i.exec(text);
 const natural=named&&/\b(?:jumbo oats|speckled green lentils|yellow split peas|split yellow peas|carlin peas)\b/i.test(named[1])?named:null;
 return {cue,direct,natural,approval:confirm.test(text)};
}

export function groceryBasketAdmission(message:string,previous?:State,now=Date.now()):'start'|'confirm'|'continue'|null {
 const text=message.trim(),{cue,direct,natural,approval}=groceryCommand(text);
 if(approval)return 'confirm';
 if(cue||direct||natural)return 'start';
 if(!previous||previous.expires<=now)return null;
 const lines=previous.selection.lines;
 const answersReview=cancelBasket.test(text)||!!(size(text)&&lines.filter(line=>!line.pack).length===1)||(!lines.length&&!!parse(text));
 return answersReview?'continue':null;
}

export async function groceryBasketTurn(owner:string,message:string,previous?:State,now=Date.now(),beforeRead?:()=>Promise<boolean>):Promise<Result|null>{
 const entered=Date.now(),clock=()=>now+Math.max(0,Date.now()-entered);
 const text=message.trim(),fresh=previous&&now<previous.expires?previous:undefined;
 const {cue,direct,natural,approval}=groceryCommand(text);
 if(!cue&&!direct&&!natural&&!approval&&!fresh)return null;
 if((cue||direct||natural)&&/\b(?:deliver(?:ed|y)?|shipping|postage|arrive|collect|allerg(?:en|y)|gluten[- ]free|nut[- ]free)\b/i.test(text))return answer('I can verify the listed packs and item subtotal. For delivery, collection or dietary requirements, check directly with the retailer before choosing items.');
 if((cue||natural)&&/\b(?:from|at)\s+(?!most\b|hodmedod[’']?s\b)[a-z]/i.test(text))return answer('This grocery basket supports Hodmedod’s UK shop. To choose it, request a grocery basket with the products and pack sizes.');
 if(!cue&&!direct&&!natural&&fresh&&cancelBasket.test(text))return answer('Grocery basket review cancelled.','evidence_ready');
 if(approval&&!fresh?.offers)return answer('Start a fresh grocery basket review before preparing a shop link.');
 let selection=approval?fresh!.selection:cue?parse(text.slice(cue[0].length)):direct?parse(direct[1]):natural?parse(natural[1]):null;
 if(!cue&&!direct&&!natural&&!approval&&fresh){
  const pack=size(text),missing=fresh.selection.lines.filter(l=>!l.pack);
  if(pack&&missing.length===1)selection={...fresh.selection,lines:fresh.selection.lines.map(l=>l.pack?l:{...l,pack})};
  else if(!fresh.selection.lines.length)selection=parse(text);
  if(!selection)return null;
 }
 const renew=(s:Selection,offers?:Offer[]):State=>({selection:s,offers,expires:clock()+10*60_000});
 if(!selection)return answer('Hodmedod’s UK grocery basket. '+menu,'needs_input',renew(initial()));
 const missing=selection.lines.filter(l=>!l.pack);
 if(missing.length)return answer(missing.length===1?'Which pack size for '+catalogue[missing[0].product].name+'? Reply 500g or 1kg.':'Which pack sizes do you want? Repeat the basket with 500g or 1kg beside each product.','needs_input',renew(selection));
 try{
  if(!await reserveMonitorRead('grocer',now,owner))return answer('The shop lookup limit was reached. Try a new grocery basket review later.','incomplete');
  if(beforeRead&&!await beforeRead())return answer('This basket review changed. Start a fresh review.','incomplete');
  const offers=await offersFor(selection),total=offers.reduce((sum,o)=>sum+o.pence*o.quantity,0);
  if(selection.budget!==null&&(selection.strict?total>=selection.budget:total>selection.budget))return answer('The item subtotal is '+cash(total)+', outside your '+cash(selection.budget)+' limit. Change the basket to review another selection.','needs_input');
  const changed=approval&&JSON.stringify(fresh!.offers)!==JSON.stringify(offers);
  const sections=[{title:'Hodmedod’s · UK online shop',items:offers.map(o=>o.quantity+' × '+o.pack+' '+catalogue[o.product].name+' · '+cash(o.pence)+' each · SKU '+o.sku)},
   {title:'Item subtotal '+cash(total),items:['Catalogue checked '+new Date(clock()).toISOString()+'. The shop lists these packs for sale. Exact quantity in stock, delivery charges and arrival date are unverified.',
    'Opening the link sends these item IDs and quantities to Hodmedod’s and can change your basket there each time you open it. Check the contents and final total in the shop.']}];
  if(approval&&!changed&&clock()<fresh!.expires){
   if(!await reserveMonitorRead('grocer',now,owner))return answer('The shop lookup limit was reached. Try a new grocery basket review later.','incomplete');
   if(beforeRead&&!await beforeRead())return answer('This basket review changed. Start a fresh review.','incomplete');
   const url=await basketUrl(offers);
   if(clock()>=fresh!.expires)return answer('Your previous review expired while the shop was being checked. Review these packs again and reply “Prepare basket link”.','needs_input',renew(selection,offers),sections);
   return answer('Your reviewed grocery basket link is ready. Open it to add the items in the shop.','evidence_ready',undefined,sections,[{title:'Open reviewed Hodmedod’s basket',url}]);
  }
  return answer((changed?'The shop offer changed. Review the updated items and subtotal.':'Review these grocery packs and quantities.')+' Reply “Prepare basket link” or “Cancel basket”.','needs_input',renew(selection,offers),sections);
 }catch{return answer('The shop could not verify every requested pack, price, quantity rule or basket handoff. Start a fresh grocery basket review.','incomplete');}
}
