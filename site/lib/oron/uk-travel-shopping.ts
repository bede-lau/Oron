import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import { addLocalDays, localDateTime, validClockTime } from './schedule-time';

type Need = 'tube' | 'grocery' | 'rail';
type Result = {reply:AssistantReply; status:'evidence_ready'|'needs_input'|'incomplete';pending?:Need};
type Obj = Record<string,unknown>;
const obj=(value:unknown):Obj=>value && typeof value==='object' && !Array.isArray(value) ? value as Obj : {};
const str=(value:unknown,max=150)=>typeof value==='string' && value.trim().length<=max && !/[\r\n]/.test(value) ? value.trim() : '';
const result=(summary:string,status:Result['status'],sources:AssistantReply['sources']=[],items:string[]=[],title='',pending?:Need):Result=>({reply:{summary,sources,sections:items.length?[{title,items}]:[],followUp:null},status,pending});
const textOnly=(value:string)=>value.normalize('NFKD').toLowerCase().replace(/\b(?:underground station|tube station|station)\b/g,'').replace(/[^a-z0-9]/g,'');
const list=(value:unknown):Obj[]=>Array.isArray(value) ? value.map(obj) : [];
const transport='https://api.tfl.gov.uk';
const prices='https://prices.openfoodfacts.org';
const railPage={title:'National Rail Journey Planner',url:'https://www.nationalrail.co.uk/journey-planner/'};
const prompts:Record<Need,string>={
  tube:'Which Tube station? Reply “Station: Waterloo”, for example.',
  grocery:'What’s the product barcode? Send the digits from the pack.',
  rail:'Which stations, day and departure time? Try “London Euston to Manchester Piccadilly tomorrow at 09:00”.',
};

export function ukTravelShoppingPrompt(kind:Need){
  return prompts[kind];
}

async function fetchJson(url:string):Promise<unknown>{
  const response=await fetch(url,{headers:{Accept:'application/json','User-Agent':'Oron/1.0 (public transport and grocery price lookup)'},redirect:'manual',signal:AbortSignal.timeout(6500)});
  if (!response.ok) {await response.body?.cancel();throw new Error('Provider unavailable');}
  return JSON.parse(await readBounded(response,480_000));
}

async function tube(station:string,now:number):Promise<Result>{
  if(!/^[\p{L}\d][\p{L}\d &'’.()-]{1,65}$/u.test(station))return result(prompts.tube,'needs_input',[],[],'','tube');
  const query=new URLSearchParams({modes:'tube',maxResults:'8'});
  const search=obj(await fetchJson(transport+'/StopPoint/Search/'+encodeURIComponent(station)+'?'+query));
  const hits=list(search.matches).filter(x=>str(x.id,16) && Array.isArray(x.modes) && x.modes.includes('tube'));
  const exact=hits.filter(x=>textOnly(str(x.name))===textOnly(station));
  if(exact.length!==1){
    const choices=hits.map(x=>str(x.name)).filter(Boolean);
    return result('Reply “Station:” followed by an exact London Underground station name.','needs_input',[],choices.slice(0,4),'TfL station matches','tube');
  }
  const match=exact[0];
  const stationId=str(match.id);
  if(!/^[A-Za-z0-9]{3,16}$/.test(stationId))return result('TfL returned an unreadable station identity.','incomplete');
  let id=stationId;
  if(!/^940GZZLU[A-Z0-9]{3,5}$/.test(id)){
    const group=obj(await fetchJson(transport+'/StopPoint/'+id));
    if(group.id!==id)return result('TfL could not verify that station.','incomplete');
    const children=list(group.children).filter(x=>/^940GZZLU[A-Z0-9]{3,5}$/.test(str(x.id)) && Array.isArray(x.modes) && x.modes.includes('tube'));
    if(children.length!==1)return result('TfL could not identify one Underground stop for that station.','incomplete');
    id=str(children[0].id);
  }
  const url=transport+'/StopPoint/'+id+'/Arrivals';
  const predictions=await fetchJson(url);
  if(!Array.isArray(predictions))return result('TfL did not return station predictions.','incomplete');
  const usable=list(predictions).flatMap(row=>{
    const timestamp=Date.parse(str(row.timestamp)), expected=Date.parse(str(row.expectedArrival));
    const line=str(row.lineName),destination=str(row.destinationName)||str(row.towards),platform=str(row.platformName);
    if(row.naptanId!==id || row.modeName!=='tube' || !line || !destination || !Number.isFinite(expected) || !Number.isFinite(timestamp) ||
      now-timestamp>5*60_000 || timestamp>now+30_000 || expected<now || expected>now+90*60_000)return [];
    return [{expected,text:localDateTime(expected,'Europe/London').time+' · '+line+' to '+destination+(platform?' · '+platform:'')}];
  }).sort((a,b)=>a.expected-b.expected);
  const rows=[...new Set(usable.map(x=>x.text))].slice(0,6);
  const source={title:'Transport for London station predictions',url};
  if(!rows.length)return result('TfL had no fresh upcoming Tube predictions for '+str(match.name)+'.','incomplete',[source]);
  return result('Next Tube trains at '+str(match.name)+' · London time','evidence_ready',[source],rows,'Predicted arrivals');
}

async function grocery(barcode:string,now:number):Promise<Result>{
  if(!validBarcode.test(barcode))return result(prompts.grocery,'needs_input',[],[],'','grocery');
  const query=new URLSearchParams({product_code:barcode,currency:'GBP',location__osm_address_country_code:'GB',size:'15',order_by:'-date'});
  const data=obj(await fetchJson(prices+'/api/v1/prices?'+query));
  if(!Array.isArray(data.items))return result('Open Prices returned an unreadable price list.','incomplete');
  const today=localDateTime(now,'Europe/London').date;
  const rows=list(data.items).flatMap(row=>{
    const location=obj(row.location), product=obj(row.product),date=str(row.date);
    const store=str(location.osm_name), place=str(location.osm_address_city)||str(location.osm_address_town);
    if(row.product_code!==barcode || str(product.code)!==barcode || row.currency!=='GBP' || location.osm_address_country_code!=='GB' ||
      !store || !str(product.product_name) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date>today || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date ||
      !Number.isSafeInteger(row.id) || Number(row.id)<1 || !Number.isSafeInteger(row.proof_id) || Number(row.proof_id)<1 ||
      typeof row.price!=='number' || !Number.isFinite(row.price) || row.price<0 || (row.price_per && row.price_per!=='UNIT'))return [];
    return [{id:Number(row.id),date,title:str(product.product_name)+(str(product.quantity)?' · '+str(product.quantity):''),text:date+' · £'+row.price.toFixed(2)+' · '+store+(place?', '+place:'')+(row.price_is_discounted===true?' · discounted':'')}];
  }).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,4);
  if(!rows.length)return result('No dated UK price with a matching barcode and store was available.','incomplete');
  return result(rows[0].title+' · observed UK prices','evidence_ready',rows.map(row=>({title:'Open Prices observation '+row.id,url:prices+'/api/v1/prices/'+row.id})),[...rows.map(row=>row.text),'Current stock, delivery fees and checkout total are unverified.'],'Recorded in-store prices');
}

function rail(request:string,now:number):Result{
  const match=/^(?:from )?([\p{L} &'’.-]{2,55}) to ([\p{L} &'’.-]{2,55}?) (?:on )?(today|tomorrow|\d{4}-\d\d-\d\d) (?:at |after )?(\d\d:\d\d)$/iu.exec(request);
  if(!match || /\b(?:home|here|there)\b/i.test(match[1]+' '+match[2]) || !validClockTime(match[4]))return result(prompts.rail,'needs_input',[],[],'','rail');
  const {date:today,time:clock}=localDateTime(now,'Europe/London');
  const date=match[3].toLowerCase()==='today'?today:match[3].toLowerCase()==='tomorrow'?addLocalDays(today,1):match[3];
  const ts=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(ts)|| new Date(ts).toISOString().slice(0,10)!==date || date<today || (date===today&&match[4]<clock))return result('Choose a future departure date and time in the UK.','needs_input',[],[],'','rail');
  return result('Use National Rail to check this journey and choose a fare.','needs_input',[railPage],[match[1]+' to '+match[2],date+' after '+match[4]+' (Europe/London)','Confirm passengers and railcards in the planner. Availability and fare are unverified.'],'Requested journey');
}

const validBarcode=/^(?:\d{8}|\d{12,14})$/;

function ukRequest(message:string,pending:Need|undefined):[Need,string]|null{
  const text=message.trim().replace(/[.!?]$/,'');
  const tubeMatch=/^(?:(?:show|check|find|when are) (?:me )?(?:the )?)?(?:next |upcoming )?(?:london )?tube (?:trains|arrivals|departures)(?: (?:at|from) (.+))?$/i.exec(text);
  const groceryMatch=/^(?:(?:check|compare|show|find) (?:me )?(?:the )?)?(?:observed )?(?:uk )?grocery prices?(?: (?:for|of) (?:barcode )?(.+))?$/i.exec(text);
  const railMatch=/^(?:(?:find|plan|check|book) (?:me )?(?:a |the )?)?(?:uk )?train (?:home|journey)(?: (.+))?$/i.exec(text);
  if(tubeMatch)return ['tube',tubeMatch[1]??''];
  if(groceryMatch)return ['grocery',groceryMatch[1]??''];
  if(railMatch)return ['rail',railMatch[1]??''];
  if(pending==='grocery'&&/^(?:barcode\s*:?\s*)?\d{8,14}$/i.test(text))return ['grocery',text.replace(/^barcode\s*:?\s*/i,'')];
  const stationAnswer=pending==='tube'&&/^station:\s*(.+)$/i.exec(text);
  if(stationAnswer)return ['tube',stationAnswer[1]];
  if(pending==='rail'&&/\bto\b/i.test(text))return ['rail',text];
  return null;
}

export function ukTravelShoppingNeed(message:string,pending?:Need){
  return ukRequest(message,pending)?.[0];
}

export async function ukTravelShopping(message:string,pending:Need|undefined,now=Date.now()):Promise<Result|null>{
  const request=ukRequest(message,pending);
  if(!request)return null;
  const [kind,query]=request;
  try {
    if(kind==='tube')return await tube(query,now);
    if(kind==='grocery')return await grocery(query,now);
    return rail(query,now);
  } catch {return result('I couldn’t verify that information with the provider.','incomplete');}
}
