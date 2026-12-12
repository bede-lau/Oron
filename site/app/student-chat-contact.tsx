'use client';

import {useEffect,useRef} from 'react';
import {Button} from '@/components/ui/button';
import type {ChatContact} from '@/lib/oron/student-chat-contacts';

const hints={
 'not-enabled':'Google Contacts isn’t enabled for this workspace.',
 disconnected:'Connect your own Google Contacts account first.',
 unavailable:'I couldn’t verify that contact. Check the connection or try again.',
 clarify:'Try one saved name, like “Find Maya Chen in my contacts” or “What’s Maya Chen’s email?”',
 limited:'Google returned the search limit. I can’t tell if this is a unique match.',
 missing:'I didn’t find that exact saved name in the results Google returned. Check the spelling.',
 ambiguous:'Several contacts have that name. Check the matches in Google Contacts before choosing one.',
} as const;

export function parseChatContact(input:unknown):ChatContact{
 const result=input as ChatContact;
 const invalid=()=>new Error('I couldn’t verify this contact. Try again.');
 if(!result||typeof result.state!=='string')throw invalid();
 if(result.state!=='verified'&&!Object.hasOwn(hints,result.state))throw invalid();
 if(['verified','limited','missing','ambiguous'].includes(result.state)&&(!('checkedAt'in result)||
    !Number.isSafeInteger(result.checkedAt)||!Number.isFinite(new Date(result.checkedAt).getTime())))throw invalid();
 if(result.state==='verified'){
  const person=result.match;
  if(!person||typeof person.name!=='string'||!person.name.trim()||person.name.length>160||
    (person.emails!==undefined&&(!Array.isArray(person.emails)||person.emails.length>50||
      !person.emails.every(value=>typeof value==='string'&&value.length<=254&&/^[^\s<>@]+@[^\s<>@]+$/u.test(value)))))throw invalid();
 }
 return result;
}

export default function StudentChatContact({result,close}:{result:ChatContact;close:()=>void}){
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus();},[]);
 return <section aria-label="Private contact result" className="min-w-0 space-y-2 rounded-xl border p-4 text-sm">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h3 ref={heading} tabIndex={-1} className="font-semibold text-base">Google Contacts</h3>
   <Button type="button" variant="ghost" onClick={close}>Close result</Button>
  </div>
  {result.state==='verified'?<>
   <p className="break-words font-medium"><bdi>{result.match.name}</bdi></p>
   {result.match.emails===undefined?<p>Exact saved name verified. Ask for their email separately if you need it.</p>:
    result.match.emails.length?<ul>{result.match.emails.map(email=><li key={email} className="break-all select-text"><bdi>{email}</bdi></li>)}</ul>:
    <p>This contact has no saved email address.</p>}
  </>:<p>{hints[result.state]}</p>}
  {'checkedAt'in result&&<p className="text-muted-foreground">Checked {new Date(result.checkedAt).toLocaleString('en-GB')} · Up to 10 search results</p>}
  {['ambiguous','limited','disconnected','unavailable'].includes(result.state)&&
    <a className="inline-block underline" href="#student-contacts">Open your Contacts panel</a>}
  <p className="text-muted-foreground">This lookup stays out of chat history and closes after one minute.</p>
 </section>;
}
