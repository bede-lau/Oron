import {HttpError} from './auth';
import {reviewStudentMemory,resolveStudentMemory,studentMemoryRecall,studentMemoryReviewNonce} from './student-memory';
import {studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';
import type {StudentGrant} from './student-workspace';

export async function studentMemoryChat(g:StudentGrant,binding:StudentDeliveryBinding,text:string):Promise<string|null>{
 const message=text.trim();
 const resolve=/^(confirm|cancel) memory[.!]?$/i.exec(message);
 const remember=/^(?:please )?remember(?: that)?\s+([\s\S]+)$/i.exec(message);
 const recall=/^(?:(?:recall|find)(?: my)? memor(?:y|ies)(?: (?:about|for))?|what do you remember(?: about)?)(?:\s+(.+?))?[?!.]?$/i.exec(message);
 const change=/^(?:edit|correct|change) (?:my )?memory (?:“([^”]+)”|"([^"]+)"|(.+?)) (?:to|so it says) ([\s\S]+)$/i.exec(message);
 const forget=/^forget (?:my |the )?memory (?:“([^”]+)”|"([^"]+)"|(.+?))[.!]?$/i.exec(message);
 if(!resolve&&!remember&&!recall&&!change&&!forget)return null;
 const channel='telegram:'+binding.version,guard=studentDeliveryGuard(g,binding);
 try{
  if(resolve){
   const nonce=await studentMemoryReviewNonce(g,channel);
   if(!nonce)return 'There is no current memory review in this chat.';
   const result=await resolveStudentMemory(g,nonce,resolve[1].toLowerCase()==='confirm',channel,guard);
   return result.status==='saved'?'Memory saved in your private workspace.':result.status==='forgotten'?'Your memory was forgotten.':'Memory review cancelled.';
  }
  if(recall){
   const rows=await studentMemoryRecall(g,recall[1]??'',3);
   return rows.length?rows.map(m=>m.title+' · '+m.text).join('\n'):'No saved memory matches those words.';
  }
  if(remember){
   const value=remember[1],separator=value.indexOf(':');
   const title=separator>0?value.slice(0,separator).trim():value.trim().slice(0,70);
   const body=separator>0?value.slice(separator+1).trim():value.trim();
   const r=await reviewStudentMemory(g,{action:'save',title,text:body},channel,guard);
   return 'Review this memory in your private chat:\n'+r.title+' · '+r.text+'\nReply “confirm memory” to save, or “cancel memory”.';
  }
  const words=change??forget!;
  const label=(words[1]??words[2]??words[3]).trim();
  const matches=(await studentMemoryRecall(g,label)).filter(m=>m.title.toLowerCase()===label.toLowerCase());
  if(matches.length!==1)return matches.length?'More than one memory has that title. Choose the exact one in your workspace.':'There is no saved memory with that exact title.';
  const old=matches[0];
  const r=await reviewStudentMemory(g,{action:change?'save':'forget',id:old.id,version:old.version,title:old.title,text:change?.[4]},channel,guard);
  return (change?'Review this correction: ':'Forget this memory? ')+r.title+' · '+r.text+'\nReply “confirm memory” or “cancel memory”.';
 }catch(error){if(error instanceof HttpError&&[400,404,409].includes(error.status))return error.message;throw error;}
}
