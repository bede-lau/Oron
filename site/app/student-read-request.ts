'use client';

import {useEffect,useRef,useState} from 'react';
import {request} from './oron-shared';

type ReadOptions={cache?:RequestCache;exclusive?:true;fallbackIfEmpty?:true};

/** Abort superseded reads and only publish a response to its still-current panel. */
export function useStudentRead<Kind extends string='check'>(endpoint:string,fallback:string,options:ReadOptions={}){
 const [busy,setBusy]=useState<Kind|null>(null),[error,setError]=useState('');
 const serial=useRef(0),active=useRef<AbortController|null>(null);
 const generation=()=>serial.current;
 const inFlight=()=>active.current!==null;
 function cancel(){
  serial.current++;
  active.current?.abort();
  active.current=null;
  setBusy(null);
 }
 useEffect(()=>()=>{serial.current++;active.current?.abort();},[]);
 async function run<T>(kind:Kind,body:object,accept?:(value:T)=>void):Promise<T|null>{
  if(options.exclusive&&inFlight())return null;
  cancel();
  const id=serial.current,controller=new AbortController();
  active.current=controller;
  setBusy(kind);
  setError('');
  const current=()=>!controller.signal.aborted&&serial.current===id;
  try{
   const value=await request<T>(endpoint,{method:'POST',...(options.cache?{cache:options.cache}:{}),signal:controller.signal,body:JSON.stringify(body)});
   if(!current())return null;
   accept?.(value);
   return value;
  }catch(reason){
   const message=reason instanceof Error?reason.message:fallback;
   if(current())setError(options.fallbackIfEmpty&&!message?fallback:message);
   return null;
  }finally{
   if(active.current===controller){active.current=null;setBusy(null);}
  }
 }
 return {busy,error,setError,cancel,run,generation,inFlight};
}

export type TfLSelection={name:string;token:string};
export function validTfLSelection(value:unknown):value is TfLSelection{
 return !!value&&typeof value==='object'&&typeof (value as TfLSelection).name==='string'&&!!(value as TfLSelection).name.trim()
  &&typeof (value as TfLSelection).token==='string'&&!!(value as TfLSelection).token;
}
export function readTimestamp(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value)&&value>0;}
export function londonTime(value:number){return new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/London'}).format(new Date(value));}
export function londonCheckTime(value:number){return new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));}
export function verifiedTfLSource(value:unknown,path:RegExp){
 try{
  const url=new URL(String(value));
  return url.href===value&&url.origin==='https://api.tfl.gov.uk'&&!url.username&&!url.password&&!url.search&&!url.hash&&path.test(url.pathname)?url.href:null;
 }catch{return null;}
}
