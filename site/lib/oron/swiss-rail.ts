import {fareSource,swissTickets,swissConnectionKey,readSwissFare} from './swiss-fare';
import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import type { Data } from './store';
import { localDateTime, validClockTime } from './schedule-time';

const docs='https://transport.opendata.ch/docs.html';
const reply=(summary:string,items:string[]=[],url=docs):AssistantReply=>({summary,sections:items.length?[{title:'Timetable · Europe/Zurich',items}]:[],sources:[{title:'Timetable data: opentransportdata.swiss via Opendata.ch',url}],followUp:null});
const normalized=(name:unknown)=>typeof name==='string'?name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim():'';
type Selection={from:string;to:string;date:string;time:string;keys:(string|null)[];expiresAt:number};
type RailAnswer=AssistantReply&{selection?:Selection;partialFare?:boolean};
const optionRequest=/^(?:(?:please )?(?:(?:show(?: me)?|check|quote) (?:the )?|(?:what(?:'s| is) the )?)?)fare for (?:Swiss (?:train )?)?(?:option|train|connection) ([1-3])[?!.]?$/i;
export function isSwissRailTurn(message:string,hasSwissOptions=false){
  return /^(?:find|check|show) (?:a |the |next )?swiss (?:trains?|rail)\b/i.test(message.trim())||((hasSwissOptions||/\bswiss\b/i.test(message))&&optionRequest.test(message.trim()));
}
export async function swissRailTurn(message:string,owner:string,previous?:Selection):Promise<RailAnswer|null>{
  const text=message.trim();if(!isSwissRailTurn(text,!!previous))return null;
  const option=optionRequest.exec(text);
  if(option&&(!previous||previous.expiresAt<=Date.now()||Number(option[1])>previous.keys.length))return reply('Please show the Swiss trains again, then choose a fare for one of the listed options.');
  const match=/^(?:find|check|show) (?:a |the |next )?swiss (?:train|rail)(?:s| connections?)?( fares?)? from ([\p{L}\d][\p{L}\d ’'-]{0,45}) to ([\p{L}\d][\p{L}\d ’'-]{0,45}?)(?: on (\d{4}-\d\d-\d\d) (at|after) (\d\d:\d\d))?( with fares?)?[.!]?$/iu.exec(text);
  if(!match&&!option)return reply('Which Swiss stations? Try “Show Swiss train fares from Bern to Basel SBB on YYYY-MM-DD after HH:MM”.');
  const from=option?previous!.from:match![2],to=option?previous!.to:match![3];
  const date=option?previous!.date:match![4],time=option?previous!.time:match![6];
  const wantsFare=!!(option||match?.[1]||match?.[7]),today=localDateTime(Date.now(),'Europe/Zurich');
  if(!from || !to || normalized(from)===normalized(to))return reply('Choose two different Swiss stations.');
  if(!option && date && (!time || !validClockTime(time) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || date+' '+time<today.date+' '+today.time))return reply('Choose a current or future local departure date and time.');
  const query=new URLSearchParams({from,to,limit:'3','transportations[]':'train',date:date??today.date,time:time??today.time});
  const url='https://transport.opendata.ch/v1/connections?'+query;
  try{
    const response=await fetch(url,{headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(8000)});
    if(!response.ok){await response.body?.cancel();throw new Error('Transport data unavailable');}
    const parsed=JSON.parse(await readBounded(response,750000));
    const connections=(Array.isArray(parsed.connections)?parsed.connections:[]).flatMap((entry:Data)=>{
      const origin=entry.from?.station?.name,destination=entry.to?.station?.name,departure=entry.from?.departure,arrival=entry.to?.arrival;
      if(normalized(origin)!==normalized(from) || normalized(destination)!==normalized(to) || typeof departure!=='string' || typeof arrival!=='string' ||
        !Number.isFinite(Date.parse(departure)) || !Number.isFinite(Date.parse(arrival)) || Date.parse(arrival)<=Date.parse(departure) ||
        Date.parse(departure)<Date.now()-60000 || departure.slice(0,10)!==query.get('date') || departure.slice(11,16)<query.get('time')! ||
        !Array.isArray(entry.products) || !entry.products.length || !entry.products.every((v:unknown)=>typeof v==='string' && /^[\w .-]{1,30}$/.test(v)) ||
        !Number.isInteger(entry.transfers) || entry.transfers<0 || entry.cancelled===true || entry.from.cancelled===true || entry.to.cancelled===true ||
        !Array.isArray(entry.sections) || entry.sections.some((s:Data)=>s.cancelled===true || s.journey?.cancelled===true || s.departure?.cancelled===true || s.arrival?.cancelled===true))return [];
      return [{entry,label:origin+' '+departure.slice(0,16).replace('T',' ')+' → '+destination+' '+arrival.slice(0,16).replace('T',' ')+' · '+entry.products.join(', ')+' · '+entry.transfers+' changes'}];
    });
    const choices=connections.sort((a:{entry:Data},b:{entry:Data})=>Date.parse(a.entry.from.departure)-Date.parse(b.entry.from.departure)).slice(0,3) as {entry:Data;label:string}[];
    if(!choices.length){
      const empty=reply('The timetable returned no verified connection for those exact stations and departure time.',[],url);
      if(wantsFare)empty.sources.push(swissTickets);
      return empty;
    }
    const keys=await Promise.all(choices.map(c=>swissConnectionKey(c.entry)));
    const selection:Selection={from,to,date:query.get('date')!,time:query.get('time')!,keys,expiresAt:Date.now()+15*60000};
    const result:RailAnswer={...reply('Swiss rail connections for your stations.',choices.map((c,i)=>(i+1)+'. '+c.label),url),selection,followUp:'Reply “Fare for option 1” with the number of your preferred connection.'};
    result.sources.push(swissTickets);
    if(!wantsFare)return result;
    let selected=0;
    if(option){
      const original=previous!.keys[Number(option[1])-1];
      selected=original&&keys.filter(k=>k===original).length===1?keys.indexOf(original):-1;
    }else if(match?.[5]?.toLowerCase()==='at'){
      const exact=choices.map((c,i)=>c.entry.from.departure.slice(11,16)===time?i:-1).filter(i=>i>=0);
      selected=exact.length===1?exact[0]:-1;
    }
    if(selected<0||!keys[selected]){
      result.summary='I could not match one exact priceable service. Review the current timetable options and choose a connection or check SBB.';
      result.partialFare=true;return result;
    }
    const chosen=choices[selected];
    if(Date.parse(chosen.entry.from.departure)<=Date.now()){
      result.summary='That service has reached its scheduled departure. Choose a later connection for a fare.';
      result.partialFare=true;return result;
    }
    const outcome=await readSwissFare(chosen.entry,keys[selected]!,owner);
    if('reason' in outcome){result.summary=outcome.reason;result.partialFare=true;return result;}
    const {prices,checkedAt}=outcome.quote;
    const chf=(n:number)=>'CHF '+n.toFixed(2);
    result.summary='Published adult point-to-point fares for option '+(selected+1)+'.';
    result.sections.push({title:'One adult · '+chosen.label,items:[
      'Second class · Full fare '+chf(prices.second)+' · Half Fare Travelcard '+chf(prices.secondHalf),
      'First class · Full fare '+chf(prices.first)+' · Half Fare Travelcard '+chf(prices.firstHalf),
      'Checked '+new Date(checkedAt).toISOString().slice(0,16).replace('T',' ')+' UTC. The national fare service (NOVA) supplies standard fares through Opendata.ch, which may cache a route price for one week.',
      'Open SBB to check discounts, ticket conditions and checkout for this connection.',
    ]});
    result.sources.splice(1,0,fareSource);
    return result;
  }catch{
    const unavailable=reply('The Swiss timetable is unavailable. Check again for a current connection.',[],url);
    if(wantsFare)unavailable.sources.push(swissTickets);
    return unavailable;
  }
}
