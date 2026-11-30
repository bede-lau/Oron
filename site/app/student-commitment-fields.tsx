"use client";

import {useId} from 'react';
import type {CommitmentFields} from '@/lib/oron/student-commitment-capture';

export default function StudentCommitmentFields({fields,source,change,disabled}:{fields:CommitmentFields;source:string;change:(value:CommitmentFields)=>void;disabled:boolean}){
 const personControl=useId(),followUpGroup=useId();
 const followUpMode=fields.followUp===undefined?'legacy':fields.followUp===null?'none':'separate';
 return <fieldset disabled={disabled} className="grid gap-2">
  <legend>Commitment details</legend>
  {source&&<blockquote aria-label="Original capture" className="whitespace-pre-line">{source}</blockquote>}
  <label>Task<input required maxLength={120} value={fields.task} onChange={e=>change({...fields,task:e.target.value})}/></label>
  <label htmlFor={personControl}>Person</label><select id={personControl} value={fields.personState} onChange={e=>change({...fields,personState:e.target.value as CommitmentFields['personState'],person:''})}>
   <option value="unresolved">Choose a person or no person</option><option value="named">Enter a name</option><option value="none">No person</option>
  </select>
  {fields.personState==='named'&&<label>Literal person name<input required maxLength={100} value={fields.person} onChange={e=>change({...fields,person:e.target.value})}/></label>}
  <label>Deadline date<input type="date" required value={fields.date} onChange={e=>change({...fields,date:e.target.value})}/></label>
  <label>Deadline time<input type="time" required value={fields.time} onChange={e=>change({...fields,time:e.target.value})}/></label>
  <label>Deadline time zone<input required maxLength={100} value={fields.timeZone} onChange={e=>change({...fields,timeZone:e.target.value})}/></label>
  <fieldset className="grid gap-2">
   <legend>Follow-up reminder</legend>
   {followUpMode==='legacy'&&<label><input type="radio" name={followUpGroup} value="legacy" checked onChange={()=>change({...fields,followUp:undefined})}/> Keep the existing reminder at the deadline</label>}
   <label><input type="radio" name={followUpGroup} value="none" checked={followUpMode==='none'} onChange={()=>change({...fields,followUp:null})}/> No follow-up reminder</label>
   <label><input type="radio" name={followUpGroup} value="separate" checked={followUpMode==='separate'} onChange={()=>change({...fields,followUp:fields.followUp&&fields.followUp!==null?fields.followUp:{date:'',time:'',timeZone:''}})}/> Set a separate follow-up</label>
   {followUpMode==='separate'&&<div className="grid gap-2">
    <label>Follow-up date<input type="date" required value={fields.followUp?.date??''} onChange={e=>change({...fields,followUp:fields.followUp&&fields.followUp!==null?{...fields.followUp,date:e.target.value}:null})}/></label>
    <label>Follow-up time<input type="time" required value={fields.followUp?.time??''} onChange={e=>change({...fields,followUp:fields.followUp&&fields.followUp!==null?{...fields.followUp,time:e.target.value}:null})}/></label>
    <label>Follow-up time zone<input required maxLength={100} value={fields.followUp?.timeZone??''} onChange={e=>change({...fields,followUp:fields.followUp&&fields.followUp!==null?{...fields.followUp,timeZone:e.target.value}:null})}/></label>
   </div>}
  </fieldset>
  <p>The name is a private label. Saving adds this task and deadline to your workspace. A follow-up reminder is scheduled only when you choose one.</p>
 </fieldset>;
}
