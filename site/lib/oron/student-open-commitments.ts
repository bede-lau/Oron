import {addLocalDays,localDateTime} from './schedule-time';
import {literalPerson} from './student-commitment-capture';
import {commitmentItem,type CommitmentItem} from './student-commitment-lifecycle';
import {studentStudyGoals} from './student-study-goals';
import type {StudentGrant} from './student-workspace';

type Lookup = {filter:'all'|'overdue'|'today'|'tomorrow'} | {filter:'person';person:string};
export type OpenCommitments = Lookup & {
  items: Array<Pick<CommitmentItem,'id'|'version'|'overdue'> & {
    task:string;person:string;date:string;time:string;timeZone:string;
  }>;
};

// A question asks for a private snapshot. A task, reminder or change request
// must still go through the existing review flow.
export function commitmentQuestion(text:string):Lookup|null {
  const q=text.trim().replace(/’/gu,"'").replace(/\s+/gu,' ').replace(/[?!.]+$/u,'')
    .replace(/^(?:can|could|would) (?:you|u) /iu,'').replace(/^please /iu,'')
    .replace(/^(?:show(?: me)?|list|check|pull up) /iu,'').trim();
  if (/^what (?:haven't i|i haven't|have i not|i have not) (?:finished|done|completed)(?: yet)?$/iu.test(q) ||
      /^what (?:do i (?:still )?(?:have|need) to (?:finish|do)|(?:do i have|have i (?:still )?got) left(?: to do)?)$/iu.test(q) ||
      /^what(?:'s| is) (?:still )?(?:unfinished|outstanding|left(?: to do)?|pending|on my (?:plate|to-do list|todo list))$/iu.test(q))
    return {filter:'all'};
  if (/^(?:what(?:'s| is) (?:still )?|is anything )(?:overdue|past due)$/iu.test(q))
    return {filter:'overdue'};

  const list=/^(?:what (?:are )?)?(?:all )?(?:my )?(?:(unfinished|open|outstanding|pending|overdue) )?(?:commitments|promises|tasks|to-dos|todos)(?: (?:(?:are )?due |for )?(today|tomorrow|tmr))?$/iu.exec(q);
  const day=list?.[2]??/^(?:what(?:'s| is) due|what do i have due|what do i (?:still )?need to finish) (today|tomorrow|tmr)$/iu.exec(q)?.[1];
  if(list?.[1]?.toLowerCase()==='overdue')return day?null:{filter:'overdue'};
  if(day)return {filter:day.toLowerCase()==='today'?'today':'tomorrow'};
  if(list)return {filter:'all'};

  const name=/^(?:what do i (?:still )?owe|what did i promise|what have i promised|(?:my )?(?:(?:open|unfinished) )?commitments (?:to|for|with)) (.+)$/iu.exec(q)?.[1];
  return literalPerson(name)?{filter:'person',person:name}:null;
}

const personKey=(name:string)=>name.normalize('NFC').replace(/’/gu,"'").toLowerCase();

export async function openStudentCommitments(grant:StudentGrant,query:Lookup,zone:string,now=Date.now()):Promise<OpenCommitments> {
  const today=localDateTime(now,zone).date;
  const date=query.filter==='today'?today:query.filter==='tomorrow'?addLocalDays(today,1):null;
  const items=(await studentStudyGoals(grant,now))
    .map(goal=>commitmentItem(goal,now))
    .filter((item):item is CommitmentItem=>item?.status==='Unfinished')
    .filter(item=>{
      if(query.filter==='person')return personKey(item.fields.person)===personKey(query.person);
      if(query.filter==='overdue')return item.overdue;
      return date===null||localDateTime(item.deadlineAt,zone).date===date;
    })
    .sort((a,b)=>a.deadlineAt-b.deadlineAt||a.id.localeCompare(b.id))
    .map(({id,version,overdue,fields:{task,person,date,time,timeZone}})=>({id,version,overdue,task,person,date,time,timeZone}));
  return {...query,items};
}
