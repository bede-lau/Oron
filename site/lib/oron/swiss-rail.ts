import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import type { Data } from './store';
import { localDateTime, validClockTime } from './schedule-time';

const docs='https://transport.opendata.ch/docs.html';
const reply=(summary:string,items:string[]=[],url=docs):AssistantReply=>({summary,sections:items.length?[{title:'Timetable · Europe/Zurich',items}]:[],sources:[{title:'Timetable data: opentransportdata.swiss via Opendata.ch',url}],followUp:null});
const normalized=(name:unknown)=>typeof name==='string'?name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim():'';
export async function swissRailTurn(message:string):Promise<AssistantReply|null>{
  if(!/^(?:find|check|show) (?:a |the |next )?swiss (?:trains?|rail)\b/i.test(message.trim()))return null;
  const match=/^(?:find|check|show) (?:a |the |next )?swiss (?:train|rail)(?:s| connections?)? from ([\p{L}\d][\p{L}\d ’'-]{0,45}) to ([\p{L}\d][\p{L}\d ’'-]{0,45})(?: on (\d{4}-\d\d-\d\d) (?:at|after) (\d\d:\d\d))?[.!]?$/iu.exec(message.trim());
  if(!match)return reply('Which Swiss stations? Try “Find a Swiss train from Bern to Basel SBB” or add “on YYYY-MM-DD after HH:MM”.');
  const [,from,to,date,time]=match,today=localDateTime(Date.now(),'Europe/Zurich');
  if(!from || !to || normalized(from)===normalized(to))return reply('Choose two different Swiss stations.');
  if(date && (!time || !validClockTime(time) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || date+' '+time<today.date+' '+today.time))return reply('Choose a current or future local departure date and time.');
  const query=new URLSearchParams({from,to,limit:'3','transportations[]':'train',date:date??today.date,time:time??today.time});
  const url='https://transport.opendata.ch/v1/connections?'+query;
  try{
    const response=await fetch(url,{headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(8000)});
    if(!response.ok){await response.body?.cancel();throw new Error('Transport data unavailable');}
    const parsed=JSON.parse(await readBounded(response,750000));
    const rows=(Array.isArray(parsed.connections)?parsed.connections:[]).flatMap((entry:Data)=>{
      const origin=entry.from?.station?.name,destination=entry.to?.station?.name,departure=entry.from?.departure,arrival=entry.to?.arrival;
      if(normalized(origin)!==normalized(from) || normalized(destination)!==normalized(to) || typeof departure!=='string' || typeof arrival!=='string' ||
        !Number.isFinite(Date.parse(departure)) || !Number.isFinite(Date.parse(arrival)) || Date.parse(arrival)<=Date.parse(departure) ||
        Date.parse(departure)<Date.now()-60000 || departure.slice(0,10)!==query.get('date') || departure.slice(11,16)<query.get('time')! ||
        !Array.isArray(entry.products) || !entry.products.length || !entry.products.every((v:unknown)=>typeof v==='string' && /^[\w .-]{1,30}$/.test(v)) ||
        !Number.isInteger(entry.transfers) || entry.transfers<0 || entry.cancelled===true || entry.from.cancelled===true || entry.to.cancelled===true ||
        !Array.isArray(entry.sections) || entry.sections.some((s:Data)=>s.cancelled===true || s.journey?.cancelled===true || s.departure?.cancelled===true || s.arrival?.cancelled===true))return [];
      return [origin+' '+departure.slice(0,16).replace('T',' ')+' → '+destination+' '+arrival.slice(0,16).replace('T',' ')+' · '+entry.products.join(', ')+' · '+entry.transfers+' changes'];
    });
    return rows.length?reply('Swiss rail connections for your stations. Check the operator for tickets and fares.',rows.slice(0,3),url):reply('The timetable returned no verified connection for those exact stations and departure time.',[],url);
  }catch{return reply('The Swiss timetable is unavailable. Check again for a current connection.',[],url);}
}
