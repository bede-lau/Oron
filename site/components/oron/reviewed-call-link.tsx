"use client";

import {useCallback,useSyncExternalStore} from 'react';
import {ukCallNumber} from '@/lib/oron/call-number';

export function ReviewedCallLink({number,expires}:{number:string;expires:number}){
  const subscribe=useCallback((notify:()=>void)=>{
    const timer=setTimeout(notify,Math.max(0,expires-Date.now()));
    return ()=>clearTimeout(timer);
  },[expires]);
  const active=useSyncExternalStore(subscribe,()=>Date.now()<expires,()=>false);
  if(ukCallNumber(number)!==number || !Number.isSafeInteger(expires))return null;
  if(!active)return <p>This call link expired. Start a new call review.</p>;
  return <a href={'tel:'+number} onClick={event=>{if(Date.now()>=expires)event.preventDefault();}}>Open calling app for {number}</a>;
}
