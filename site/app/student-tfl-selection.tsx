"use client";

import {useState,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {readTimestamp,useStudentRead,validTfLSelection,type TfLSelection} from './student-read-request';

type SearchPolicy={
 endpoint:string;fallback:string;field:'stations'|'places'|'docks';invalidList:string;
 exclusive?:true;strictList?:true;
};
export function useTfLSearch<Step extends string>(policy:SearchPolicy,resetSelection:()=>void){
 const read=useStudentRead<Step|'search'>(policy.endpoint,policy.fallback,{cache:'no-store',...(policy.exclusive?{exclusive:true}:{fallbackIfEmpty:true})});
 const [query,setQuery]=useState(''),[choices,setChoices]=useState<TfLSelection[]>([]),[checkedAt,setCheckedAt]=useState<number|null>(null);
 function clearSearch(){setChoices([]);setCheckedAt(null);resetSelection();}
 function reset(){read.cancel();clearSearch();read.setError('');}
 function changeQuery(value:string){reset();setQuery(value);}
 async function search(){
  const value=query.trim();
  if(value.length<2||value.length>80||(policy.exclusive?read.inFlight():read.busy))return;
  if(policy.exclusive)reset();else clearSearch();
  const pending=read.run<Record<string,unknown>>('search',{operation:'search',query:value}),id=read.generation(),response=await pending;
  if(!response||policy.exclusive&&(read.generation()!==id||query.trim()!==value))return;
  const list=response[policy.field],at=response.checkedAt;
  if(!Array.isArray(list)||!readTimestamp(at)||policy.strictList&&(list.length>8||!Number.isSafeInteger(at))||!list.every(validTfLSelection)){
   read.setError(policy.invalidList);return;
  }
  setChoices(policy.strictList?list:list.slice(0,8));setCheckedAt(at);
 }
 return {...read,query,choices,checkedAt,search,reset,changeQuery};
}

type PanelSearch=Pick<ReturnType<typeof useTfLSearch>,'query'|'busy'|'error'|'reset'|'search'|'changeQuery'>;
type PanelCopy={id:string;title:string;description:string;label:string;placeholder:string;submit:string;reset:string};
export function TfLPanel({copy,read,retry,showReset,children}:{copy:PanelCopy;read:PanelSearch;retry?:ReactNode;showReset:boolean;children:ReactNode}){
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby={copy.id}>
  <h2 id={copy.id} className="text-lg font-semibold">{copy.title}</h2>
  <p>{copy.description}</p>
  <form className="grid gap-3" onSubmit={event=>{event.preventDefault();void read.search();}}>
   <label>{copy.label}<input autoComplete="off" maxLength={80} value={read.query} onChange={event=>read.changeQuery(event.target.value)} placeholder={copy.placeholder}/></label>
   <Button type="submit" disabled={read.query.trim().length<2||!!read.busy}>{read.busy==='search'?'Searching TfL…':copy.submit}</Button>
  </form>
  {read.error&&<div role="alert" className="space-y-2"><p>{read.error}</p>{retry}</div>}
  <div aria-live="polite" aria-atomic="true" className="space-y-3">{children}</div>
  {showReset&&<Button type="button" variant="outline" disabled={!!read.busy} onClick={read.reset}>{copy.reset}</Button>}
 </Card>;
}

type ChoiceProps<T extends TfLSelection>={choices:readonly T[];disabled:boolean;choose:(item:T)=>void;label?:(item:T)=>ReactNode};
export function TfLChoiceList<T extends TfLSelection>({choices,disabled,choose,label}:ChoiceProps<T>){
 return <ul className="grid gap-2">{choices.map(item=><li key={item.token}><Button type="button" variant="outline" disabled={disabled} onClick={()=>choose(item)}>{label?label(item):item.name}</Button></li>)}</ul>;
}

export function TfLChoices({region,heading,beforeList,...list}:ChoiceProps<TfLSelection>&{region:string;heading:string;beforeList?:ReactNode}){
 return <section aria-label={region} className="space-y-2"><h3 className="font-medium">{heading}</h3>{beforeList}<TfLChoiceList {...list}/></section>;
}
