import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
export const capturePath='/api/student-workspace/calendar-capture';
export function calendarCaptureFixture(){
 const f=studentFixture(),original=globalThis.fetch;
 Object.assign(env,{STUDENT_CALENDAR_CAPTURE_PARTICIPANTS:'["student-a","student-b"]',OPENAI_MODEL_INTERPRETATION:'gpt-6.1-terra',OPENAI_API_KEY:'synthetic-test-only'});
 const inputs:string[]=[];
 const fields={title:'Algebra seminar',start:'2027-01-18T14:00:00+00:00',end:'2027-01-18T15:00:00+00:00',timeZone:'Europe/London',allDay:false,location:'Science Hall',sourceIndexes:[0] as number[],clarification:null as string|null};
 let during:(()=>Promise<void>)|undefined;
 globalThis.fetch=(async(url,init)=>{
  if(String(url)!=='https://api.openai.com/v1/responses')throw new Error('Unexpected provider access');
  const body=JSON.parse(String(init?.body));
  if(body.store!==false||body.model!=='gpt-6.1-terra')throw new Error('Incorrect extraction route');
  inputs.push(JSON.stringify(body.input));await during?.();
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}]});
 }) as typeof fetch;
 const file=(bytes:BlobPart='Algebra seminar on 18 January, 14:00–15:00 London, Science Hall.',name='private-student-file.txt',type='text/plain')=>{
  const data=new FormData();data.set('consent','extract');data.set('file',new File([bytes],name,{type}));return data;
 };
 const post=(who:string|null,body:object,origin?:string)=>f.request(who,capturePath,'POST',body,origin);
 return {...f,file,post,fields,inputs,during:(cb?:()=>Promise<void>)=>{during=cb;},close:()=>{globalThis.fetch=original;f.close();}};
}
