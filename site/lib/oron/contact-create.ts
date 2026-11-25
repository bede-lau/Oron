export type ContactCreateAction = {kind:'contact';name:string;email:string};
type Json = Record<string,unknown>;
type Person = {resourceName?:unknown;metadata?:{deleted?:boolean};names?:{displayName?:string;unstructuredName?:string}[];emailAddresses?:{value?:string}[];clientData?:{key?:string;value?:string}[]};
type RequestPeople = (url:URL, init?:RequestInit, mutation?:boolean) => Promise<Json>;
export const contactsWriteScope='https://www.googleapis.com/auth/contacts';
export const hasContactReadScope=(scopes:unknown)=>Array.isArray(scopes) && (scopes.includes(contactsWriteScope)||scopes.includes(contactsWriteScope+'.readonly'));
const base='https://people.googleapis.com/v1/';
const mask='names,emailAddresses,clientData,metadata';
const marker='oron_contact_action';
const resource = (value:unknown):value is string => typeof value==='string' && /^people\/[A-Za-z0-9_-]{1,128}$/.test(value);
const same=(a?:string,b?:string)=>typeof a==='string' && typeof b==='string' && a.normalize('NFKC').trim().toLowerCase()===b.normalize('NFKC').trim().toLowerCase();

class ContactProblem extends Error {
  readonly outcome:'failed'|'unknown';
  constructor(message:string,outcome:'failed'|'unknown'='failed') {super(message);this.outcome=outcome;}
}

export function contactInput(name:unknown,email:unknown):ContactCreateAction {
  if(typeof name!=='string' || !name.trim() || name.length>140 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u.test(name))throw new ContactProblem('Enter one contact name on a single line.');
  if(typeof email!=='string' || email.length>254 || !/^[A-Za-z0-9_+.'%!-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(email))throw new ContactProblem('Enter one plain email address for this contact.');
  return {kind:'contact',name:name.trim(),email};
}

export function contactCreateRequest(message:string):ContactCreateAction|null {
  const command=/^(?:please\s+)?(?:create|add|save)\s+(?:a\s+|an?\s+new\s+)?(?:Google\s+)?contact\b\s*[:–-]?\s*(?:(?:for|named|called)\s+)?(.*)$/i.exec(message.trim());
  const toAddressBook=/^(?:please\s+)?(?:add|save)\s+(.{1,410}?)\s+to\s+(?:my\s+)?(?:google\s+)?contacts[.!]?$/iu.exec(message.trim());
  const entry=command?.[1]??toAddressBook?.[1];
  if(entry===undefined)return null;
  const fields=/^(?:"([^"]+)"|“([^”]+)”|(.+?))\s*(?:<([^<>\s]+)>|\(([^()\s]+)\)|(?:,\s*|\s+(?:with\s+)?email(?:\s+address)?[:\s]+)([^\s,<>]+))\s*[.!]?$/iu.exec(entry);
  if(!fields)throw new ContactProblem('Provide the contact’s name and one email, for example “Create Google contact Maya Chen <maya@example.org>”.');
  return contactInput(fields[1]??fields[2]??fields[3],fields[4]??fields[5]??fields[6]?.replace(/\.$/,''));
}

const labels=(p:Person) => (p.names??[]).flatMap(n=>[n.unstructuredName,n.displayName]).filter((s):s is string=>typeof s==='string');
const emails=(p:Person) => (p.emailAddresses??[]).map(v=>v.value).filter((s):s is string=>typeof s==='string');
const marked=(p:Person,executionId:string) => p.clientData?.some(v=>v.key===marker && v.value===executionId)===true;
const receipt=(resourceName:string,verified:boolean)=>({provider:'contacts' as const,externalId:resourceName,url:'https://contacts.google.com/person/'+resourceName.slice(7),verified,detail:verified?'Google Contacts returned the reviewed name and email on the contact created by this action.':'The contact creation response needs independent verification.'});

export async function inspectContactsAccount(request:RequestPeople) {
  const url=new URL('people/me',base);
  url.searchParams.set('personFields','names');
  const person=await request(url) as Person;
  if(!resource(person.resourceName) || person.resourceName==='people/me' || person.metadata?.deleted)throw new ContactProblem('Google could not verify the address book. Reconnect before approving.');
  const name=labels(person).find(value=>value.trim())?.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ').slice(0,140);
  return {id:person.resourceName,title:name ? name+' · Google Contacts' : 'Google Contacts · '+person.resourceName,url:'https://contacts.google.com/',type:'account' as const};
}

async function candidates(action:ContactCreateAction, request:RequestPeople) {
  const url=new URL('./people:searchContacts',base);
  url.search=new URLSearchParams({query:'',readMask:mask,pageSize:'30',sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
  await request(url);
  const people=new Map<string,Person>();
  for(const query of [action.name,action.email]){
    url.searchParams.set('query',query);
    const response=await request(url);
    const rows=response.results??[];
    if(!Array.isArray(rows)||rows.length>=30)throw new ContactProblem('Google returned an incomplete or ambiguous contact search. Review your address book before creating this contact.');
    for(const row of rows) {
      const person=row?.person as Person|undefined;
      if(!person || !resource(person.resourceName))throw new ContactProblem('Google returned an unidentified contact. Try the contact search again.');
      if(!person.metadata?.deleted)people.set(person.resourceName,person);
    }
  }
  return [...people.values()];
}

export async function verifyContactCreation(action:ContactCreateAction,executionId:string,request:RequestPeople,knownId?:string) {
  let id=knownId;
  if(id===undefined) {
    const matches=(await candidates(action,request)).filter(p=>marked(p,executionId));
    if(matches.length!==1 || !resource(matches[0]?.resourceName))return null;
    id=matches[0].resourceName;
  }
  if(!resource(id))return null;
  const url=new URL(id,base);
  url.search=new URLSearchParams({personFields:mask,sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
  const p=await request(url) as Person;
  const names=labels(p), addresses=emails(p);
  if(p.resourceName!==id || p.metadata?.deleted || !marked(p,executionId) || !names.includes(action.name) || addresses.length!==1 || addresses[0]!==action.email)return null;
  return receipt(id,true);
}

export async function createReviewedContact(action:ContactCreateAction,executionId:string,request:RequestPeople) {
  const people=await candidates(action,request);
  const duplicate=people.some(p=>labels(p).some(n=>same(n,action.name)) || emails(p).some(e=>same(e,action.email)));
  if(duplicate)throw new ContactProblem('A saved contact already has this name or email. Check Google Contacts before creating another.');
  const url=new URL('./people:createContact',base);
  url.search=new URLSearchParams({personFields:'metadata',sources:'READ_SOURCE_TYPE_CONTACT'}).toString();
  const result=await request(url,{method:'POST',body:JSON.stringify({names:[{unstructuredName:action.name}],emailAddresses:[{value:action.email}],clientData:[{key:marker,value:executionId}]})},true);
  if(!resource(result.resourceName))throw new ContactProblem('Google may have created the contact. Reconcile this action before trying again.','unknown');
  try{return await verifyContactCreation(action,executionId,request,result.resourceName)??receipt(result.resourceName,false);}
  catch{return receipt(result.resourceName,false);}
}
