import {hasContactReadScope} from './contact-create';
import { GoogleClient } from './providers';
import { googleToken } from './google';
import { settings } from './store';
import type { GoogleConnectionGuard } from './conversations';
import type { AssistantReply } from './format';

export function contactLookupRequest(message: string) {
  const text = message.trim().replace(/[?!.]+$/u,'');
  const email = /^(?:what(?:’s|'s| is)|find|look up|show me)\s+(.{1,100}?)(?:’s|'s)\s+(?:email|email address)(?: in my (?:google )?contacts)?$/iu.exec(text);
  const named = /^(?:please\s+)?(?:find|look up|search for|show me)\s+(.{1,100}?)\s+in (?:my|google|my google) contacts$/iu.exec(text)
    ?? /^(?:please\s+)?search (?:my |my google |google )?contacts for\s+(.{1,100})$/iu.exec(text);
  const term = (email?.[1] ?? named?.[1])?.trim();
  return term && !/[\u0000-\u001f\u007f]/u.test(term) ? {term, includeEmail:Boolean(email)} : null;
}

type Lookup = {reply:AssistantReply; guard?:GoogleConnectionGuard; connectionId?:string; matches?:{name:string;url:string}[]; status:'evidence_ready'|'incomplete'};
const unavailable = (summary:string):Lookup => ({reply:{summary,sections:[],sources:[],followUp:null},status:'incomplete'});

export async function readContacts<T>(owner:string, operation:(client:GoogleClient)=>Promise<T>, expectedConnection?:string) {
  const initial = await settings(owner);
  if (!initial.googleAccessToken || !initial.googleConnectionId || (expectedConnection && initial.googleConnectionId !== expectedConnection) || !hasContactReadScope(initial.googleScopes)) return null;
  const token = await googleToken(owner);
  const current = await settings(owner);
  if (current.googleConnectionId !== initial.googleConnectionId || !hasContactReadScope(current.googleScopes)) return null;
  const guard:GoogleConnectionGuard = current.googleRefreshToken ? {field:'googleRefreshToken',value:current.googleRefreshToken} : {field:'googleAccessToken',value:current.googleAccessToken};
  const data = await operation(new GoogleClient(token));
  const latest = await settings(owner);
  if (latest.googleConnectionId !== current.googleConnectionId || latest[guard.field] !== guard.value || !hasContactReadScope(latest.googleScopes)) return null;
  return {data,guard:{...guard,contactsConnectionId:String(current.googleConnectionId)},connectionId:String(current.googleConnectionId)};
}

export async function verifyChosenContact(owner:string, choice:{connectionId:string;name:string;url:string}) {
  try {
    const verified = await readContacts(owner,client=>client.readSavedContact(choice.url),choice.connectionId);
    return verified?.data.name === choice.name && verified.data.url === choice.url ? verified.guard : undefined;
  } catch { return undefined; }
}

export async function lookupContacts(owner:string, query:{term:string;includeEmail:boolean}):Promise<Lookup> {
  const initial=await settings(owner);
  if(!initial.googleAccessToken || !hasContactReadScope(initial.googleScopes)) return unavailable('In Settings, connect Google and choose “Authorize read-only contact search” so I can check your address book');
  let result;
  try { result=await readContacts(owner, client=>client.searchSavedContacts(query.term,query.includeEmail),initial.googleConnectionId); }
  catch { return unavailable('I couldn’t read Google Contacts. Check the connection and People API access in Settings, then try again'); }
  if(!result) return unavailable('Your Google connection changed. Try the contact search again');
  const {data:contacts,guard,connectionId}=result;
  const rows = contacts.map(contact=>query.includeEmail ? contact.name+' · '+(contact.emails.join(', ') || 'No saved email address') : contact.name);
  return {status:'evidence_ready',guard,connectionId,matches:contacts.map(({name,url})=>({name,url})),reply:{
    summary:contacts.length === 0 ? 'Google Contacts returned no saved matches for '+query.term : contacts.length === 1 ? 'I found one matching contact' : 'I found multiple matching contacts',
    sections:rows.length ? [{title:'Google Contacts matches',items:rows}] : [], sources:contacts.map(contact=>({title:contact.name,url:contact.url})),followUp:null,
  }};
}
