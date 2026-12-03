import {addLocalDays,localDateTime,validTimeZone} from './schedule-time';

export type CommitmentTime={date:string;time:string;timeZone:string};
export type PublicDeadlineEvidence={url:string;quote:string;checkedAt:number};
export type CommitmentFields={task:string;person:string;personState:'named'|'none'|'unresolved';date:string;time:string;timeZone:string;followUp?:CommitmentTime|null};
const spokenLead=(text:string)=>text.trim().replace(/^(?:um|uh|okay|ok),?\s+/iu,'');
export const startsStudentCommitment=(text:string)=>/^(?:capture (?:a |my )?commitment\s*[:–-]|i (?:promised|told)\s)/iu.test(spokenLead(text));
const literal=/^\p{L}[\p{L}\p{M}’'-]*(?:[ -]\p{L}[\p{L}\p{M}’'-]*){0,4}$/u;
const unclear=/\b(?:you|him|her|them|someone|somebody|some|who|my|our|their|the|and|or|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/iu;
export function literalPerson(value:unknown):value is string{
 return typeof value==='string'&&value.trim()===value&&value.length<=100&&literal.test(value)&&!unclear.test(value);
}
export function exactCommitmentZone(value:unknown):value is string{
 return typeof value==='string'&&(value==='UTC'||value==='GMT'||value.includes('/'))&&validTimeZone(value);
}
export function extractStudentCommitment(text:string,timeZone:string,now:number):CommitmentFields{
 if(!validTimeZone(timeZone))throw Error('Choose a valid time zone.');
 let task=spokenLead(text).replace(/^capture (?:a |my )?commitment\s*[:–-]\s*/iu,'').replace(/[.!?]+$/u,'').trim();
 let person='',personState:CommitmentFields['personState']='none';
 let followUp:CommitmentTime|null=null;
 const tail=/[,;]\s*remind me (?:on )?(\d{4}-\d{2}-\d{2}) at ((?:[01]\d|2[0-3]):[0-5]\d) (UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/iu.exec(task);
 if(tail&&exactCommitmentZone(tail[3])){followUp={date:tail[1],time:tail[2],timeZone:tail[3]};task=task.slice(0,tail.index).trim();}
 // Keep ordinary phrases such as “by hand” in the task. Take the first plausible
 // deadline so a later alternative cannot silently replace what the student said.
 const due=/^([\s\S]+?)\s+(?:by|due(?: on)?|before)\s+((?:today|tomorrow|tonight|(?:this|next)\s+(?:day|week|month|year|term|semester|weekend|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:the )?end of (?:the )?(?:day|week|month|year|term|semester)|noon|midnight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|\d+)(?=\b)[^\n]*)$/iu.exec(task);
 if(due)task=due[1].trim();
 const promised=/^I (?:promised|told)\s+(.+?)\s+(?:that\s+)?I(?:[’'](?:d|ll)|\s+(?:would|will))\s+(.+)$/iu.exec(task);
 if(promised)task=promised[2].trim();
 else task=task.replace(/^(?:I (?:promised to|need to|have to)|need to)\s+/iu,'');
 const recipient=promised?.[1]??(/^(?:send|give|return|show|bring|hand|email|forward)\b/iu.test(task)?/\s+to\s+(.+?)(?=\s+(?:by|via|using)\b|$)/iu.exec(task)?.[1]:undefined)
  ??/^(?:call|email|ask|message|tell|text)\s+(.+?)(?:\s+(?:about|for|to)\b|$)/iu.exec(task)?.[1];
 if(recipient){
  if(literalPerson(recipient)&&/^\p{Lu}/u.test(recipient)&&!/\b(?:maybe|possibly|probably|perhaps|think|guess|actually|sorry|instead|not|either)\b/iu.test(recipient)){person=recipient;personState='named';}
  else personState='unresolved';
 }else if(/\b(?:her|him|them|someone|somebody)\b/iu.test(task)||/^I (?:promised|told)\b/iu.test(task))personState='unresolved';
 let date='',time='';
 const clause=due?.[2]??'';
 const competing=/\b(?:or|actually|instead|sorry|maybe|possibly|perhaps|not)\b|\band\s+(?:today|tomorrow|\d{4}-)|\b(?:by|before|due)\s/iu.test(clause);
 const dateAndTime=competing?null:/^(today|tomorrow|\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(.+))?$/iu.exec(clause);
 if(dateAndTime){
  const day=dateAndTime[1].toLowerCase();
  let clock=(dateAndTime[2]??'').trim();
  // A short label following a complete clock is evidence of a qualifier, even if
  // speech transcription lower-cased it. Only UTC/GMT may be resolved as abbreviations.
  const abbreviation=/(?:\d(?::\d\d)?(?:\s*[ap]\.?m\.?)?|\b[ap]\.?m\.?|\bnoon|\bmidnight)\s+(?:in\s+)?([a-z]{2,5})$/iu.exec(clock);
  const suffix=/\s+(?:in\s+)?(UTC|GMT|[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+|[A-Z]{2,5}|[\p{L} -]+ time)$/u.exec(clock);
  const qualifier=suffix?.[1]??abbreviation?.[1];
  if(qualifier&&!/^(?:AM|PM)$/iu.test(qualifier)){
   const zone=/^(?:utc|gmt)$/iu.test(qualifier)?qualifier.toUpperCase():qualifier;
   timeZone=exactCommitmentZone(zone)?zone:'';
   clock=clock.slice(0,clock.length-qualifier.length).trim().replace(/\s+in$/iu,'');
  }
  if(day==='today'||day==='tomorrow'){
   if(timeZone){const today=localDateTime(now,timeZone).date;date=day==='today'?today:addLocalDays(today,1);}
  }else{
   const stamp=Date.parse(day+'T12:00:00Z');
   if(Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===day)date=day;
  }
  clock=clock.replace(/([ap])\.m\.?$/iu,'$1m');
  const words=['one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
  const spoken=/^([a-z]+)\s+(am|pm)$/iu.exec(clock);
  if(spoken&&words.includes(spoken[1].toLowerCase()))clock=String(words.indexOf(spoken[1].toLowerCase())+1)+spoken[2];
  if(/^noon$/iu.test(clock))clock='12:00';
  if(/^midnight$/iu.test(clock))clock='00:00';
  if(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock))time=clock;
  else{
   const parsed=/^(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)$/iu.exec(clock);
   if(parsed)time=String(Number(parsed[1])%12+(parsed[3].toLowerCase()==='pm'?12:0)).padStart(2,'0')+':'+(parsed[2]??'00');
  }
 }
 return {task,person,personState,date,time,timeZone,followUp};
}

export function extractPastedStudentCommitment(text:string,timeZone:string,now:number):CommitmentFields{
 const fields=extractStudentCommitment(text,timeZone,now);
 const subject=/^([\p{Lu}][\p{L}\p{M}’'-]*(?: [\p{Lu}][\p{L}\p{M}’'-]*){0,4}) asked me to ([\s\S]+)$/u.exec(fields.task);
 if(!subject||!literalPerson(subject[1])||!subject[2].trim())return fields;
 return {...fields,task:subject[2].trim(),person:subject[1],personState:'named'};
}
