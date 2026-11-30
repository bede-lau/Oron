import {ukCallNumber} from './call-number';
import {readContacts} from './contact-lookup';
import type {GoogleConnectionGuard} from './conversations';
import type {AssistantReply} from './format';

type Target = {name:string; number:string; contact?:{url:string; connectionId:string}};
type Review = {expires:number} & ({stage:'lookup'; name:string} | {stage:'review'; target:Target});
type Result = {reply:AssistantReply; pending?:Review; guard?:GoogleConnectionGuard};
const confirm=/^prepare (?:the )?call link[.!]?$/i;
const lookup=/^look up (?:the )?contact for (?:this |the )?call[.!]?$/i;
const startCall=/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:call|phone|dial)\s+([\s\S]+)$/iu;
const cancelCall=/^cancel (?:the )?call(?: handoff)?[.!]?$/iu;
const unrelatedCall=/^(?:it a day|bills?|numbers?|plans?|me (?:by|an? |when|if|back)|a (?:taxi|cab|ride|function)|the (?:function|method)|this (?:function|method))\b/iu;
export function isCallHandoffTurn(message:string){
 const text=message.trim(), start=startCall.exec(text);
 return confirm.test(text)||lookup.test(text)||cancelCall.test(text)||!!start&&!unrelatedCall.test(start[1].trim());
}
const unsafe=/\b(?:emergency|police|ambulance|fire brigade|extension|ext|pin|password|passcode|voicemail|notes?|about|regarding|because|using|account|gate code|access code)\b/iu;
const instructions='Use one UK geographic or mobile number starting with +44, or the exact name of a saved Google contact. Leave out extensions, service codes and private notes.';
const reply=(summary:string):AssistantReply=>({summary,sections:[],sources:[],followUp:null});
function review(target:Target,expires:number,guard?:GoogleConnectionGuard):Result{
  return {pending:{stage:'review',target,expires},guard,reply:{...reply('Review the call destination. Type “Prepare call link” to get a device link, or “Cancel call”.'),
    sections:[{title:target.name,items:[target.number,'Opening the link shares this number with your device’s configured calling app. Your device handles the next step.']}] }};
}

async function phoneFor(owner:string,name:string,expected?:Target['contact']){
  try{
    return await readContacts(owner,async client=>{
      const rows=await client.searchSavedContacts(name,false);
      const exact=rows.filter(row=>row.name.toLowerCase()===name.toLowerCase());
      if(rows.length>=10||exact.length!==1||expected && expected.url!==exact[0].url)return null;
      const person=await client.readSavedContact(exact[0].url,true);
      if(person.name!==exact[0].name || person.phones.length!==1)return null;
      const number=ukCallNumber(person.phones[0]);
      return number?{name:person.name,number,url:person.url}:null;
    },expected?.connectionId);
  }catch{return null;}
}

export async function callHandoffTurn(owner:string,message:string,previous?:Review,now=Date.now()):Promise<Result|null>{
  const text=message.trim();
  const start=startCall.exec(text);
  const pending=previous && previous.expires>now ? previous : null;
  if(cancelCall.test(text))return {reply:reply('Call handoff cancelled.')};
  if(confirm.test(text)){
    if(pending?.stage!=='review')return {reply:reply('Start a new call request to review the destination.')};
    const target=pending.target;
    let guard:GoogleConnectionGuard|undefined;
    if(target.contact){
      const checked=await phoneFor(owner,target.name,target.contact);
      if(!checked?.data || checked.data.number!==target.number || checked.data.name!==target.name)
        return {reply:reply('The saved contact, its number or your Google connection changed. Start a new call review.')};
      guard=checked.guard;
    }
    if(!ukCallNumber(target.number))return {reply:reply(instructions)};
    return {guard,reply:{...reply('Open your calling app when you’re ready. Your device handles the call.'),
      sections:[{title:target.name,items:[target.number]}],callHandoff:{number:target.number,expires:pending.expires}}};
  }
  if(lookup.test(text)){
    if(pending?.stage!=='lookup')return {reply:reply('Start a new call request with the exact saved contact name.')};
    const result=await phoneFor(owner,pending.name);
    if(!result?.data)return {reply:reply('I need one exact saved contact with one supported number and read access to Google Contacts. Enter the number yourself, starting with “Call +44”.')};
    const {name,number,url}=result.data;
    return review({name,number,contact:{url,connectionId:result.connectionId}},pending.expires,result.guard);
  }
  if(!start)return null;
  const raw=start[1].trim().replace(/\?$/u,'');
  if(unrelatedCall.test(raw))return null;
  const number=ukCallNumber(raw);
  if(number)return review({name:'Number you entered',number},now+10*60_000);
  const name=raw.replace(/\s+in my (?:Google )?contacts$/iu,'');
  if(unsafe.test(raw)||!/^\p{L}[\p{L}\p{M}’'-]{0,30}(?: \p{L}[\p{L}\p{M}’'-]{0,30}){0,3}$/u.test(name))return {reply:reply(instructions)};
  return {pending:{stage:'lookup',name,expires:now+10*60_000},reply:reply('Search Google Contacts for “'+name+'”? Type “Look up contact for call” to share that exact name with Google and read its saved number, or enter “Call +44…” yourself.')};
}
