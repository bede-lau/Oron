import {confirmStudentContactMatch,searchStudentContacts,type StudentContactMatch} from './student-contacts';
import {studentGoogleStatus} from './student-google-calendar';
import {studentContactsEnabled,type StudentGrant} from './student-workspace';

type Query={name:string;email:boolean}|'clarify';
export type ChatContact=
 | {state:'not-enabled'|'disconnected'|'unavailable'|'clarify'}
 | {state:'ambiguous'|'limited'|'missing';checkedAt:number}
 | {state:'verified';checkedAt:number;match:StudentContactMatch};

// A plain "find X" could be about a venue or product. Only an explicit
// Contacts lookup or a request for a named person's email grants a read.
export function contactQuestion(input:string):Query|null{
 const request=input.trim().replace(/^(?:please )?(?:(?:can|could|would) (?:you|u) )?(?:please )?/iu,'')
  .replace(/[?!.]+$/u,'').trim();
 const emailRequest=request.replace(/ in (?:my )?(?:google )?contacts$/iu,'');
 const email=/^(?:what(?:['’]s| is)|show me|find|give me) (.+?)(?:['’]s|(?<=s)['’]) (?:saved )?e-?mail(?: address)?$/iu.exec(emailRequest);
 const address=/^(?:what(?:['’]s| is)|show me|find|give me) (?:the )?(?:saved )?e-?mail(?: address)? (?:for|of) (.+)$/iu.exec(emailRequest);
 const lookup=/^(?:find|look up|search for|show me) (.+?) in (?:my )?(?:google )?contacts$/iu.exec(request)
  ?? /^(?:search|check) (?:my )?(?:google )?contacts for (.+)$/iu.exec(request);
 if(!email&&!address&&!lookup){
  if(/^(?:what(?:['’]s| is)|show me|find|give me|check|look up|search)\b/iu.test(request)
   && /(?:\b(?:in |search |check )(?:my )?(?:google )?contacts\b|['’]s e-?mail\b|\be-?mail(?: address)? (?:for|of) )/iu.test(request))return 'clarify';
  return null;
 }
 const raw=email?email[1]:(address??lookup)![1];
 const name=raw.trim().replace(/ +/g,' ').normalize('NFC');
 if(name.length>100||!/^\p{L}[\p{L}\p{M}.'’ -]*$/u.test(name)||name.split(' ').length>8||
  /(?:^| )(?:the|a|an|and|or|then|send|share|forward|delete|remove|my|me|his|her|their|your|everyone|all|contacts|inbox|password|address|student|teacher|someone|with|without|from|to|in|on|for|at|about|email|gmail|tomorrow|today)(?:$| )/iu.test(name))return 'clarify';
 return {name,email:!!(email||address)};
}

export async function chatContact(grant:StudentGrant,query:Query,signal:AbortSignal):Promise<ChatContact>{
 if(query==='clarify')return {state:'clarify'};
 if(!studentContactsEnabled(grant.actor))return {state:'not-enabled'};
 const scoped={...grant,readService:'contacts' as const};
 try{
  const status=await studentGoogleStatus(scoped);
  if(status.phase==='stale')return {state:'unavailable'};
  if(status.phase!=='connected')return {state:'disconnected'};
  const result=await searchStudentContacts(grant,status.version,query.name,query.email,true,signal);
  const {checkedAt,matches}=result;
  if(result.atLimit)return {state:'limited',checkedAt};
  if(!matches.length)return {state:'missing',checkedAt};
  if(matches.length!==1)return {state:'ambiguous',checkedAt};
  if(!matches[0].selection)return {state:'unavailable'};
  // Resolve the sealed selection on the server. The search index alone
  // cannot verify a current name or address, even with one exact result.
  const verified=await confirmStudentContactMatch(grant,status.version,matches[0].selection,signal);
  return {state:'verified',checkedAt:verified.checkedAt,match:verified.match};
 }catch{return {state:'unavailable'};}
}
