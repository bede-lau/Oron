import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
import {timetableStations} from '../lib/oron/tube-timetable-menu.ts';

export const tubePath='/api/student-workspace/tube-timetable';
export const from='940GZZLUWLO',to='940GZZLUBST';
export const selection={from,to,line:'bakerloo',date:'2026-11-27',time:'09:00',when:'depart',consent:true};
export const ordinaryCalendar={'england-and-wales':{division:'england-and-wales',events:[{date:'2026-01-01'},{date:'2026-11-30'},{date:'2027-12-27'}]}};
export function providerTimetable(line='bakerloo',start=from,end=to){
  const outward=start===from;
  const patterns=line==='bakerloo'?['Monday - Friday','Saturdays and Public Holidays','Sunday']:['Monday - Thursday','Friday','Saturday (also Good Friday)','Sunday'];
  const journeys=[{hour:'8',minute:'51',intervalId:3},{hour:'9',minute:'2',intervalId:2},{hour:'9',minute:'3',intervalId:1},{hour:'9',minute:'5',intervalId:2},{hour:'24',minute:'27',intervalId:2}];
  return {lineId:line,direction:outward===(line==='bakerloo')?'outbound':'inbound',stops:[start,end].map(id=>({id,name:timetableStations[id]+' Underground Station'})),
    timetable:{departureStopId:start,routes:[{stationIntervals:[{id:'1',intervals:[]},{id:'2',intervals:[{stopId:end,timeToArrival:10}]},{id:'3',intervals:[{stopId:end,timeToArrival:9}]}],schedules:patterns.map(name=>({name,knownJourneys:journeys}))}]}};
}
export function tubeFixture(){
  const f=studentFixture(),calls:string[]=[];
  const network=globalThis.fetch;
  let provider:(url:URL)=>Response|Promise<Response>=url=>{
    if(url.origin==='https://www.gov.uk')return Response.json(ordinaryCalendar);
    const [, ,line, ,start, ,end]=url.pathname.split('/');
    return Response.json(providerTimetable(line,start,end));
  };
  globalThis.fetch=async(input,init)=>{
    if(init?.method!=='GET'||init.credentials!=='omit'||init.redirect!=='manual'||!init.signal)throw Error('Unexpected provider request');
    const url=new URL(String(input));calls.push(url.toString());
    return provider(url);
  };
  function enroll(...actors:string[]){Object.assign(env,{STUDENT_TUBE_TIMETABLE_PARTICIPANTS:JSON.stringify(actors)});}
  function post(actor:string|null,body:object=selection){return f.request(actor,tubePath,'POST',body);}
  return {...f,calls,post,enroll,provider:(next:typeof provider)=>{provider=next;},close(){globalThis.fetch=network;f.close();}};
}
