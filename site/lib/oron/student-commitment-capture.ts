import {addLocalDays,localDateTime,validTimeZone} from './schedule-time';

export type CommitmentFields={task:string;person:string;personState:'named'|'none'|'unresolved';date:string;time:string;timeZone:string};
export const startsStudentCommitment=(text:string)=>/^(?:capture (?:a |my )?commitment\s*[:–-]|i (?:promised|told)\s)/iu.test(text.trim());
const literal=/^\p{L}[\p{L}\p{M}’'-]*(?:[ -]\p{L}[\p{L}\p{M}’'-]*){0,4}$/u;
const unclear=/\b(?:you|him|her|them|someone|somebody|some|who|my|our|their|the|and|or|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/iu;
export function literalPerson(value:unknown):value is string{
 return typeof value==='string'&&value.trim()===value&&value.length<=100&&literal.test(value)&&!unclear.test(value);
}
export function extractStudentCommitment(text:string,timeZone:string,now:number):CommitmentFields{
 if(!validTimeZone(timeZone))throw Error('Choose a valid time zone.');
 let task=text.trim().replace(/^capture (?:a |my )?commitment\s*[:–-]\s*/iu,'').replace(/[.!?]+$/u,'').trim();
 let person='',personState:CommitmentFields['personState']='none';
 const due=/^([\s\S]+)\s+(?:by|due(?: on)?|before)\s+([^\n]+)$/iu.exec(task);
 if(due)task=due[1].trim();
 const promised=/^I (?:promised|told)\s+(.+?)\s+(?:that\s+)?I(?:[’'](?:d|ll)|\s+(?:would|will))\s+(.+)$/iu.exec(task);
 if(promised)task=promised[2].trim();
 else task=task.replace(/^(?:I (?:promised to|need to|have to)|need to)\s+/iu,'');
 const recipient=promised?.[1]??(/^(?:send|give|return|show|bring|hand|email|forward)\b/iu.test(task)?/\s+to\s+(.+)$/iu.exec(task)?.[1]:undefined)
  ??/^(?:call|email|ask|message|tell|text)\s+(.+?)(?:\s+(?:about|for|to)\b|$)/iu.exec(task)?.[1];
 if(recipient){
  if(literalPerson(recipient)&&/^\p{Lu}/u.test(recipient)){person=recipient;personState='named';}
  else personState='unresolved';
 }else if(/\b(?:her|him|them|someone|somebody)\b/iu.test(task)||/^I (?:promised|told)\b/iu.test(task))personState='unresolved';
 let date='',time='';
 const dateAndTime=/^(today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(.+))?$/iu.exec(due?.[2]??'');
 if(dateAndTime){
  const day=dateAndTime[1].toLowerCase(),today=localDateTime(now,timeZone).date;
  date=day==='today'?today:day==='tomorrow'?addLocalDays(today,1):day;
  const clock=(dateAndTime[2]??'').trim();
  if(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock))time=clock;
  else{
   const parsed=/^(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)$/iu.exec(clock);
   if(parsed)time=String(Number(parsed[1])%12+(parsed[3].toLowerCase()==='pm'?12:0)).padStart(2,'0')+':'+(parsed[2]??'00');
  }
 }
 return {task,person,personState,date,time,timeZone};
}
