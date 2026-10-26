import {isSourceEligible} from './knowledge';
import type {RecordItem} from './store';

type Provider='gmail'|'drive';
/** Saved-capture counts are metadata, never a mailbox-wide or Drive-wide total. */
export function savedSourceCountRequest(message:string):{providers:Provider[];calendarClause:string|null}|null{
 if(message.length>600||/[\r\n]/.test(message)||! /\b(?:count|counts|how many|number of)\b/i.test(message)||! /\b(?:saved|selected|imported|captured)\b/i.test(message)||! /\bmy\b/i.test(message))return null;
 if(/https?:|["“”{}]|\b(?:send|write|draft|create|update|delete|remove|book|schedule|submit|share|research|compare|summari[sz]e|notion|github|vault|ignore|never|don['’]?t|do not|hypothetically|imagine|suppose|his|her|their)\b/i.test(message))return null;
 const providers:Provider[]=[];
 if(/\b(?:gmail|inbox)\b/i.test(message))providers.push('gmail');
 if(/\b(?:google\s+)?drive\b/i.test(message))providers.push('drive');
 if(!providers.length)return null;
 const calendarClause=/\b(?:calendar|agenda)\b/i.test(message)?message:null;
 return {providers,calendarClause};
}

export function savedSourceCountRows(sources:RecordItem[],providers:Provider[]){
 const used:RecordItem[]=[];
 const items:string[]=[];
 let complete=true;
 for(const provider of providers){
  const selected=sources.filter(source=>source.provider===provider&&isSourceEligible(source));
  const defaultTitle=provider==='gmail'?'Selected Gmail messages':'Selected Drive files';
  const named=selected.filter(source=>source.title===defaultTitle);
  const candidates=named.length?named:selected;
  if(!candidates.length){items.push(`${provider==='gmail'?'Gmail':'Drive'}: no available saved capture`);complete=false;continue;}
  for(const source of candidates.slice(0,2)){
   const count=source.documentCount;
   if(source.status!=='ready'||source.accessStatus!=='available'||!Number.isSafeInteger(count)||count<0){items.push(`${String(source.title||defaultTitle)}: saved count unavailable, refresh this source`);complete=false;continue;}
   used.push(source);
   const timestamp=source.syncedAt?new Date(source.syncedAt).getTime():NaN;
   const captured=Number.isFinite(timestamp)?new Date(timestamp).toISOString():null;
   items.push(`${String(source.title||defaultTitle)}: ${count} saved ${provider==='gmail'?'messages':'items'}${source.partial===true||source.indexTruncated===true?' (partial capture)':''}${captured?`\nCaptured: ${captured}`:''}`);
  }
  if(candidates.length>2){items.push(`${candidates.length-2} more ${provider==='gmail'?'Gmail':'Drive'} captures aren’t shown. Name a capture to check it`);complete=false;}
 }
 return {items,used,complete};
}
