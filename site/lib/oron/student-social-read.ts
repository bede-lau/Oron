import {redactCredentials} from './credential-guard';
import {normalizePlainText,type AssistantReply} from './format';
import {socialLinkTurn,summarizeSocialLink} from './social-link';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import {studentSocialReadGrantEnabled,type StudentGrant} from './student-workspace';

type Link=NonNullable<ReturnType<typeof socialLinkTurn>>;
type Review={code:string;link:string;generation:string|null;invitation?:string|null;update:number;expires:number;sealed?:string};
type Reply={text:string|null;beforeSend?:()=>Promise<boolean>};
const unavailable='That social link review is unavailable. Paste the original public post to review it again.';
const supported=new Set(['Instagram','Facebook','X','YouTube']);
const clean=(text:string,max:number)=>normalizePlainText(redactCredentials(text))
 .replace(/[\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu,'')
 .replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s]+|[\w.+-]+@[\w.-]+|@[\w]+|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#][^\s]*)?/giu,'[link or handle omitted]').slice(0,max);

function answer(reply:AssistantReply,limitations:string[],url:string){
 const parts=[clean(reply.summary,720)];
 for(const section of reply.sections){
  if(section.title==='What I could verify')continue;
  parts.push(section.title+'\n'+section.items.map(x=>clean(x,440)).join('\n'));
 }
 const limits=limitations.filter(x=>x!==reply.summary).map(x=>clean(x,150));
 if(limits.length)parts.push('What I could verify\n'+limits.join('\n'));
 const source=clean(reply.sources[0]?.title||'Original post',140);
 return parts.filter(Boolean).join('\n\n').slice(0,3150)+'\n\n'+source+'\n'+url;
}
export async function studentSocialChat(g:StudentGrant,b:StudentDeliveryBinding,id:number,m:Data):Promise<Reply|null>{
 if(typeof m.text!=='string'||!Number.isSafeInteger(id))return null;
 const decision=/^(confirm|cancel) read ([a-f0-9]{8})[.!]?$/i.exec(m.text.trim());
 const link=socialLinkTurn(m.text);
 if(!decision){
  if(!link||!supported.has(link.platform))return null;
  // Existing reminder, memory and standing-watch commands keep their own review flow.
  if(/^(?:(?:please|can you|could you|would you)\s+)*(?:remind|remember|forget|save|track|monitor|set|schedule)\b/i.test(link.prompt)||
     /\b(?:alert|notify) me when\b|^watch\b.*\bevery\b/i.test(link.prompt))return null;
 }
 if(m.forward_origin||m.forward_date||m.forward_from||m.forward_from_chat||m.forward_sender_name||m.is_automatic_forward||m.via_bot||m.sender_business_bot)return {text:null};
 if(!studentSocialReadGrantEnabled(g))return {text:'Social link reading is unavailable in your student pilot.'};

 const key='student-social-read:'+g.scope,invitation=g.invitation??null;
 // Preserve existing static-user tokens while binding invited reviews to the exact admission and channel.
 const context=JSON.stringify(invitation?[key,g.generation,b.version,'telegram',invitation]:[key,g.generation,b.version]);
 const current=async(value:string,expires:number)=>{
  if(Date.now()>=expires||!studentSocialReadGrantEnabled(g))return false;
  const guard=studentDeliveryGuard(g,b);
  return !!await db().prepare("SELECT 1 WHERE (SELECT value FROM keys WHERE key=?)=? AND ?>round(unixepoch('subsec')*1000)"+guard.sql).bind(key,value,expires,...guard.bindings).first();
 };
 const guard=studentDeliveryGuard(g,b),now=Date.now();
 if(!decision&&link){
  const code=crypto.randomUUID().slice(0,8);
  const target={...link,prompt:clean(link.prompt,450)};
  const state:Review={code,link:b.version,generation:g.generation,invitation,update:id,expires:now+600_000,sealed:await seal(JSON.stringify(target),context)};
  const saved=JSON.stringify(state);
  const result=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1${guard.sql}
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.link')<>? OR json_extract(keys.value,'$.update')<? OR json_extract(keys.value,'$.generation') IS NOT ? OR json_extract(keys.value,'$.invitation') IS NOT ?`)
   .bind(key,saved,now,...guard.bindings,b.version,id,g.generation,invitation).run();
  if(!result.meta.changes)return {text:null};
  const text='Review this '+link.platform+' post\n'+link.url+(target.prompt?'\nQuestion: '+target.prompt:'')+
   '\n\nIf you confirm, Oron will send this link to its public post reader once. When available, OpenAI may process your question, post text, up to five video frames or three images, and audio from the first 90 seconds for transcription and a summary. A title-only result skips the model. The reply comes to this private chat. Oron does not save fetched media.'+
   '\n\nReply “confirm read '+code+'” or “cancel read '+code+'” within 10 minutes.';
  return {text,beforeSend:()=>current(saved,state.expires)};
 }
 const raw=await keyGet(key);if(!raw||!decision)return {text:unavailable};
 const review=JSON.parse(raw) as Review;
 if(!review.sealed||review.code!==decision[2].toLowerCase()||review.link!==b.version||review.generation!==g.generation||(review.invitation??null)!==invitation||review.expires<=now||review.update>=id)return {text:unavailable};
 const token=review.sealed;
 const consumed=JSON.stringify({link:b.version,update:id,version:crypto.randomUUID(),generation:g.generation,invitation});
 const result=await db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=? AND json_extract(value,'$.expires')>? AND json_extract(value,'$.invitation') IS ? AND json_extract(value,'$.generation') IS ? AND ?>round(unixepoch('subsec')*1000)"+guard.sql)
  .bind(consumed,now,key,raw,Date.now(),invitation,g.generation,review.expires,...guard.bindings).run();
 if(!result.meta.changes)return {text:unavailable};
 const beforeSend=()=>current(consumed,review.expires);
 if(decision[1].toLowerCase()==='cancel')return {text:'Social link read cancelled.',beforeSend};
 const target:Link=JSON.parse(await unseal(token,context));
 const checked=socialLinkTurn(target.url);
 if(!checked||checked.url!==target.url||checked.platform!==target.platform||!supported.has(checked.platform))return {text:unavailable,beforeSend};
 const resultSource=await summarizeSocialLink(target,beforeSend);
 return {text:answer(resultSource.reply,resultSource.limitations,target.url),beforeSend};
}
