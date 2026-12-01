import { lumaSignupTarget } from './luma-signup-url';

/**
 * Telegram side of the Forms workflow. A draft is sent as one message; the
 * owner answers by replying to that exact message. The message is bound to
 * one review, one revision, one chat and one Telegram user, so a reply to an
 * older draft, or from anywhere else, never approves anything.
 */
export type FormBinding={reviewId:string;revision:number;chatId:string;userId:string};
export type FormView={id:string;revision:number;status:string;text:string;url?:string;outcome?:string};
export type TelegramFormDeps={
 keyGet:(key:string)=>Promise<string|null>;
 keySet:(key:string,value:string)=>Promise<unknown>;
 send:(chatId:string,text:string)=>Promise<{message_id?:number}>;
 draft:(owner:string,input:{url:string;conversationId:string})=>Promise<FormView>;
 /** Signed-in web address of the exact review. */
 reviewLink:(reviewId:string)=>string;
 reply:(owner:string,input:{reviewId:string;conversationId:string;revision:number;text:string})=>Promise<FormView>;
 now?:()=>number;
};
/** The owner asking Oron to fill the form open in their browser. A question about forms is not a request. */
/** A form request must carry the exact address, so the draft is bound to that one form. */
const FORM_URL=/https:\/\/[^\s<>"']{4,1000}/i;
export function formRequestUrl(text:string):string|null{const found=FORM_URL.exec(text)?.[0].replace(/[),.;!?]+$/,'');if(!found)return null;const rest=text.replace(FORM_URL,' ').replace(/\s+/g,' ').trim();return /^(?:\/form(?:@\w+)?|(?:(?:can|could|would) you |pls |please )?(?:fill(?: in| out)?|complete|draft|do|register(?: me)?(?: on| for| at| using| with)?|sign me up(?: on| for| at| using| with)?|rsvp(?: on| for| at| to| using| with)?)(?: (?:the|this|that|my))?(?: (?:luma|rsvp|registration|sign-?up|web))?(?: (?:form|page|event))?(?: (?:at|on|here|for me|pls|please|:))*)[.!?:\s]*$/i.test(rest)?found:null;}
const FORM_REQUEST=/^(?:\/form(?:@\w+)?|(?:(?:can|could|would) you |pls |please )?(?:fill(?: in| out)?|complete|draft|do|register(?: me)?(?: on| for| using)?|sign me up(?: on| for| using)?|rsvp(?: on| for| using)?) (?:in |out )?(?:the|this|that|my) (?:(?:open|current|luma|rsvp|registration|sign-?up|web|browser) )*(?:form|page|tab)(?: (?:for me|in my browser|i(?: have|'ve| ve) (?:got )?open|pls|please))*)[.!?\s]*$/i;
export const isFormRequest=(text:string)=>FORM_REQUEST.test(text.trim())||!!formRequestUrl(text.trim());
export const formBindingKey=(owner:string,messageId:number)=>`form-review:${owner}:${messageId}`;
export const formConversation=(chatId:string)=>`tg:${chatId}`;
const codeOf=(error:unknown)=>error&&typeof error==='object'&&'code' in error?String((error as {code:unknown}).code):'';
const failure=(error:unknown)=>{const status=error&&typeof error==='object'&&'status' in error?Number((error as {status:unknown}).status):0;return status>=400&&status<500&&error instanceof Error&&error.message?error.message.replace(/\.$/,''):'I couldn’t finish that form step, nothing was filled';};

async function sendBound(deps:TelegramFormDeps,owner:string,chatId:string,userId:string,view:FormView){
 const sent=await deps.send(chatId,view.text);
 if(view.status==='awaiting_owner'&&Number.isSafeInteger(sent.message_id))await deps.keySet(formBindingKey(owner,sent.message_id!),JSON.stringify({reviewId:view.id,revision:view.revision,chatId,userId} satisfies FormBinding));
}
/** Starts a draft for the exact address the owner sent. The review store refuses any inspection that is not that page. */
export async function startTelegramForm(deps:TelegramFormDeps,owner:string,chatId:string,userId:string,url:string|null){
 if(!url){await deps.send(chatId,'Send me the form’s full address (https://...) so I fill exactly that one');return;}
 try{await sendBound(deps,owner,chatId,userId,await deps.draft(owner,{url,conversationId:formConversation(chatId)}));}
 catch(error){await deps.send(chatId,failure(error));}
}
/** Returns false when the replied-to message is not a form draft, so normal handling continues. */
export async function replyTelegramForm(deps:TelegramFormDeps,owner:string,chatId:string,userId:string,replyToMessageId:number,text:string):Promise<boolean>{
 if(!Number.isSafeInteger(replyToMessageId))return false;
 const raw=await deps.keyGet(formBindingKey(owner,replyToMessageId));if(!raw)return false;
 let binding:FormBinding;try{binding=JSON.parse(raw) as FormBinding;}catch{return false;}
 if(binding.chatId!==chatId||binding.userId!==userId){await deps.send(chatId,'That form draft belongs to another chat');return true;}
 try{
  const view=await deps.reply(owner,{reviewId:binding.reviewId,conversationId:formConversation(chatId),revision:binding.revision,text});
  if(view.outcome==='approved'){
   const event=view.url?lumaSignupTarget(view.url):null;
   await deps.send(chatId,view.text.includes('test form')?'Approved. Your browser will fill and submit the test form now':event
    ?`Your answers are ready to copy. Check the ticket is free and submit on Luma. Then say “Track my Luma signup at ${event.url}” if you want me to check for confirmation\n${deps.reviewLink(binding.reviewId)}`
    :`Approved. Run it in the companion to fill a locked preview. That tab can’t send anything, so open the form in a fresh tab and enter it yourself. Copy-ready values are in Oron\n${deps.reviewLink(binding.reviewId)}`);
   return true;
  }
  if(view.outcome==='declined'){await deps.send(chatId,'Dropped, nothing was filled');return true;}
  if(view.outcome==='unclear'){await deps.send(chatId,'Not sure what to change. Reply yes, no, or tell me the field and the new value');return true;}
  await sendBound(deps,owner,chatId,userId,view);
 }catch(error){
  // Masked values can only be approved where they are shown exactly: the signed-in web review.
  if(codeOf(error)==='needs_exact_review')await deps.send(chatId,`This draft uses saved details I’ve hidden here, so I can’t take a yes in chat. Check the exact values and approve in Oron\n${deps.reviewLink(binding.reviewId)}`);
  else await deps.send(chatId,failure(error));
 }
 return true;
}
