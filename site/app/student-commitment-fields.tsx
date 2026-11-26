"use client";

import {useId} from 'react';
import type {CommitmentFields} from '@/lib/oron/student-commitment-capture';

export default function StudentCommitmentFields({fields,source,change,disabled}:{fields:CommitmentFields;source:string;change:(value:CommitmentFields)=>void;disabled:boolean}){
 const personControl=useId();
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
  <p>The name is a private label. Saving adds this task and deadline to your workspace.</p>
 </fieldset>;
}
