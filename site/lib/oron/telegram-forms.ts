/**
 * Telegram side of the Forms workflow. A draft is sent as one message; the
 * owner answers by replying to that exact message. The message is bound to
 * one review, one revision, one chat and one Telegram user, so a reply to an
 * older draft, or from anywhere else, never approves anything.
 */
export type FormBinding={reviewId:string;revision:number;chatId:string;userId:string};
export type FormView={id:string;revision:number;status:string;text:string;outcome?:string};
export type TelegramFormDeps={
 keyGet:(key:string)=>Promise<string|null>;
 keySet:(key:string,value:string)=>Promise<unknown>;
 send:(chatId:string,text:string)=>Promise<{message_id?:number}>;
 latestInspection:(owner:string)=>Promise<{id:string;createdAt:number}|null>;
 draft:(owner:string,input:{inspectionId:string;conversationId:string})=>Promise<FormView>;
 reply:(owner:string,input:{reviewId:string;conversationId:string;revision:number;text:string})=>Promise<FormView>;
 now?:()=>number;
};
/** The owner asking Oron to fill the form open in their browser. A question about forms is not a request. */
const FORM_REQUEST=/^(?:\/form(?:@\w+)?|(?:(?:can|could|would) you |pls |please )?(?:fill(?: in| out)?|complete|draft|do|register(?: me)?(?: on| for| using)?|sign me up(?: on| for| using)?|rsvp(?: on| for| using)?) (?:in |out )?(?:the|this|that|my) (?:(?:open|current|luma|rsvp|registration|sign-?up|web|browser) )*(?:form|page|tab)(?: (?:for me|in my browser|i(?: have|'ve| ve) (?:got )?open|pls|please))*)[.!?\s]*$/i;
export const isFormRequest=(text:string)=>FORM_REQUEST.test(text.trim());
export const formBindingKey=(owner:string,messageId:number)=>`form-review:${owner}:${messageId}`;
export const formConversation=(chatId:string)=>`tg:${chatId}`;
const INSPECTION_MAX_AGE_MS=10*60_000;
const failure=(error:unknown)=>{const status=error&&typeof error==='object'&&'status' in error?Number((error as {status:unknown}).status):0;return status>=400&&status<500&&error instanceof Error&&error.message?error.message.replace(/\.$/,''):'I couldn’t finish that form step, nothing was filled';};

async function sendBound(deps:TelegramFormDeps,owner:string,chatId:string,userId:string,view:FormView){
 const sent=await deps.send(chatId,view.text);
 if(view.status==='awaiting_owner'&&Number.isSafeInteger(sent.message_id))await deps.keySet(formBindingKey(owner,sent.message_id!),JSON.stringify({reviewId:view.id,revision:view.revision,chatId,userId} satisfies FormBinding));
}
/** Starts a draft from the form the owner most recently inspected with their own Browser Companion. */
export async function startTelegramForm(deps:TelegramFormDeps,owner:string,chatId:string,userId:string){
 const inspection=await deps.latestInspection(owner),now=(deps.now??Date.now)();
 if(!inspection||inspection.createdAt+INSPECTION_MAX_AGE_MS<=now){await deps.send(chatId,'Open the form in your browser and press Inspect in the Oron companion first, then ask me again');return;}
 try{await sendBound(deps,owner,chatId,userId,await deps.draft(owner,{inspectionId:inspection.id,conversationId:formConversation(chatId)}));}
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
  if(view.outcome==='approved'){await deps.send(chatId,view.text.includes('test form')?'Approved. Your browser will fill and submit the test form now':'Approved. Your browser will fill it in now, then you check it and press the final button yourself');return true;}
  if(view.outcome==='declined'){await deps.send(chatId,'Dropped, nothing was filled');return true;}
  if(view.outcome==='unclear'){await deps.send(chatId,'Not sure what to change. Reply yes, no, or tell me the field and the new value');return true;}
  await sendBound(deps,owner,chatId,userId,view);
 }catch(error){await deps.send(chatId,failure(error));}
 return true;
}
