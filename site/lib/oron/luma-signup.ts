import type { CommitmentReplyPair } from './commitment-outcome-store';
import type { AssistantReply } from './format';
import { observeLumaSignup, signupGmailGuard, signupGmailReady } from './luma-signup-evidence';
import {
  currentSignupGuard, findSignups, replaceSignup, SIGNUP_KIND, signupContextGuard, signupId, signupMessageRefs, signupPairGuard,
  type LumaFormApproval, type LumaSignupChange, type LumaSignupProposal, type SignupGuard, type SignupRecord, type StoredSignup,
} from './luma-signup-store';
import { lumaSignupTarget as oneEventUrl } from './luma-signup-url';
import { db, type Data } from './store';
import { stripQuotedData } from './workflow-contracts';
import { googleConnection } from './workflow-lineage';
import { currentPrivacyRevision } from './workflow-store';

const REVIEW_LIFETIME=24*60*60_000;
const NEXT_CHECK=30*60_000;
const BATCH_SIZE=3;
const opening=/^\s*(?:(?:please|hey|ok)[, ]+|(?:can|could|would) you\s+|help me\s+)*/i;
const TRACK=/^(?:track|watch|keep an eye on|check for updates on)\s+(?:(?:this|that|my|the)\s+)?(?:free\s+)?luma\s+(?:sign[ -]?up|registration|rsvp)\b/i;
const STOP=/^(?:stop checking|stop tracking|stop watching|stop following up on)\s+(?:(?:this|that|my|the)\s+)?luma\s+(?:sign[ -]?up|registration|rsvp)\b/i;


function requestedOperation(text:string) {
  const directive=stripQuotedData(text).replace(opening,'').trim();
  const bare=directive.replace(/https?:\/\/\S+/gi,'').trim();
  if(/\b(?:don[’']t|do not|not|never|if|hypothetical|example)\b/i.test(bare))return null;
  const commandTail=(pattern:RegExp)=>{
    const match=pattern.exec(bare);
    return !!match&&/^\s*(?:(?:at|for|on)\s*)?(?:please\s*)?[.!?]*$/i.test(bare.slice(match[0].length));
  };
  if(commandTail(STOP))return 'stop';
  if(commandTail(TRACK))return 'track';
  if(/\b(?:luma\s+(?:sign[ -]?up|registration|rsvp))\b/i.test(bare)
    && /^(?:what|how|am i|did i|check|show|is my|has my|status)\b/i.test(bare))return 'status';
  if(/^(?:review|draft|prepare|sign me up|sign up|register me|rsvp)\b/i.test(bare)
    && /\bfree\b/i.test(bare)
    && (/\bluma\b/i.test(bare)||oneEventUrl(directive)))return 'review';
  return null;
}

/** Offer the model a private signup operation only for a genuine owner message about this flow. */
export const offersLumaSignup=(text:string)=>requestedOperation(text)!==null;

const reply=(summary:string,sources:AssistantReply['sources']=[]):AssistantReply=>({summary,sections:[],sources,followUp:null});
const awaiting=(value:SignupRecord)=>value.state==='checking'||value.state==='waiting';
const proofUrl=(id:string)=>'https://mail.google.com/mail/u/0/#all/'+encodeURIComponent(id);
const eligible=async(guards:SignupGuard[])=>!!await db().prepare('SELECT 1 WHERE 1=1'+guards.map(guard=>guard.sql).join(' '))
  .bind(...guards.flatMap(guard=>guard.bindings)).first();

function statusText(value:SignupRecord) {
  switch(value.state){
   case 'confirmed':return `You’re confirmed for “${value.proof?.title}”`;
   case 'waiting':return 'Luma still has you waiting for a spot';
   case 'declined':return 'Luma says the host declined the signup';
   case 'cancelled':return 'Luma says the registration was cancelled';
   case 'stopped':return 'I stopped checking that signup';
   default:return 'Still checking for a confirmation from Luma';
  }
}

async function approvedCompanionReview(owner:string, conversationId:string, event:{slug:string;url:string}, now:number, telegram?:CommitmentReplyPair) {
  const result=await db().prepare(`SELECT id,data,updated_at FROM records WHERE owner=? AND kind='browser-form-review'
    AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='approved'
      AND json_extract(data,'$.submission')='manual_final_click'
      AND json_extract(data,'$.conversationId') IN (?,?)
      AND json_extract(data,'$.url') IN (?,?,?,?) ELSE 0 END
    AND updated_at>? ORDER BY updated_at DESC,id LIMIT 1`).bind(owner,conversationId,telegram?'tg:'+telegram.chatId:conversationId,
      event.url,event.url+'/',event.url.replace('luma.com','lu.ma'),event.url.replace('luma.com','lu.ma')+'/',now-REVIEW_LIFETIME)
    .first<{id:string;data:string;updated_at:number}>();
  if(!result)return null;
  const form=JSON.parse(result.data) as Data;
  if(typeof form.grantId!=='string'||!Number.isSafeInteger(form.revision))return null;
  const proposal={...event,reviewedAt:result.updated_at,expiresAt:result.updated_at+REVIEW_LIFETIME};
  const approval:LumaFormApproval={revision:form.revision,grantId:form.grantId,url:form.url,conversationId:form.conversationId};
  return {id:result.id,proposal,formApproval:approval};
}

type SignupTurn={reply:AssistantReply; proposal?:LumaSignupProposal; change?:LumaSignupChange; guard?:SignupGuard; refs?:{id:string;conversationId:string}[]};
const combine=(guards:SignupGuard[]):SignupGuard=>({sql:guards.map(guard=>guard.sql).join(' '),bindings:guards.flatMap(guard=>guard.bindings)});

export async function lumaSignupForTurn(input:{
  owner:string;conversationId:string;message:string;operation:unknown;eventUrl:unknown;priorTurns:Data[];telegram?:CommitmentReplyPair;
}):Promise<SignupTurn>{
  const {owner,conversationId,message,operation,telegram}=input;
  if(!operation||requestedOperation(message)!==operation)return {reply:reply('What would you like me to do with the Luma signup?')};
  const literal=oneEventUrl(message);
  const modelUrl=typeof input.eventUrl==='string'?oneEventUrl(input.eventUrl):null;
  const hasAddress=/https?:\/\//i.test(message);
  if(hasAddress&&(!literal||literal.slug!==modelUrl?.slug)||!hasAddress&&input.eventUrl!==null) {
    return {reply:reply('Send one public Luma event link, without any invite or ticket codes')};
  }
  const now=Date.now();
  if(operation==='review'){
    if(!literal)return {reply:reply('Send me the public Luma event link')};
    return {
      reply:reply(`Open the Luma signup and check the ticket is free before submitting: ${literal.url}\nThen say “Track this Luma signup” and I’ll look for the confirmation`),
      proposal:{...literal,reviewedAt:now,expiresAt:now+REVIEW_LIFETIME},
    };
  }

  if(operation==='track'){
    const candidates=new Map<string,{id:string;proposal:LumaSignupProposal}>();
    for(const turn of input.priorTurns.toReversed()){
      const candidate=turn.lumaSignupProposal as LumaSignupProposal|undefined;
      if(turn.role!=='assistant'||typeof turn.id!=='string'||!candidate||candidate.expiresAt<=now
        ||candidate.url!==oneEventUrl(candidate.url)?.url||literal&&candidate.slug!==literal.slug||candidates.has(candidate.slug))continue;
      candidates.set(candidate.slug,{id:turn.id,proposal:candidate});
    }
    if(candidates.size>1)return {reply:reply('Which Luma signup? Send its event link')};
    const selectedChat=candidates.values().next().value;
    const matchingForm=!selectedChat&&literal?await approvedCompanionReview(owner,conversationId,literal,now,telegram):null;
    const selected=selectedChat??matchingForm;
    if(!selected)return {reply:reply('Ask me to review the free Luma signup here first')};
    const [previous]=await findSignups(owner,conversationId,selected.proposal.slug);
    if(previous&&previous.value.state!=='stopped'){
      const context=signupContextGuard(owner,previous.value);
      if(await eligible([context]))return {reply:reply(awaiting(previous.value)?'I’m already checking that Luma signup':'That signup already has a result. Ask me for its status')};
    }
    const connection=await signupGmailReady(owner)?await googleConnection(owner):null;
    const emailGuard=connection&&await signupGmailGuard(owner,connection.ref);
    if(!connection||!emailGuard)return {reply:reply('Connect Gmail in Settings and I’ll check for the Luma confirmation')};
    const draft={
      ...selected.proposal,conversationId,reviewId:selected.id,formApproval:matchingForm?.formApproval,privacyRevision:await currentPrivacyRevision(owner),
      state:'checking' as const,connection:connection.ref,telegram,nextCheckAt:now,
    };
    const id=await signupId(owner,conversationId,draft.slug);
    const guard=combine([
      signupContextGuard(owner,draft),emailGuard,
      previous?currentSignupGuard(owner,previous):{sql:' AND NOT EXISTS (SELECT 1 FROM records WHERE id=?)',bindings:[id]},
      ...(telegram?[signupPairGuard(owner,telegram)]:[]),
    ]);
    if(!await eligible([guard]))return {reply:reply('That signup review is out of date. Open a fresh review and try again')};
    return {
      reply:reply('I’ll check Gmail for the signup and tell you what Luma says'),
      change:{operation:'track',id,draft,previous},guard,refs:signupMessageRefs(draft),
    };
  }

  const candidates=await findSignups(owner,conversationId,literal?.slug);
  if(candidates.length!==1)return {reply:reply(candidates.length?'Which Luma signup? Send its event link':'I’m not tracking that Luma signup in this chat')};
  const selected=candidates[0]!;
  const context=signupContextGuard(owner,selected.value);
  if(!await eligible([context]))return {reply:reply('That signup review is out of date. Send its link to start again')};
  const guards=[context,currentSignupGuard(owner,selected)];
  const refs=signupMessageRefs(selected.value);
  if(operation==='stop'){
    return {reply:reply(awaiting(selected.value)?'I’ll stop checking that Luma signup':'I’ve turned off updates for that signup'),change:{operation:'stop',previous:selected},guard:combine(guards),refs};
  }
  const proof=selected.value.proof;
  const connection=await signupGmailGuard(owner,selected.value.connection);
  if(!connection&&selected.value.state!=='stopped')return {reply:reply('Reconnect the Gmail account you used to track this signup'),refs};
  if(connection)guards.push(connection);
  return {reply:reply(statusText(selected.value),proof&&selected.value.state!=='stopped'
    ?[{title:'Luma registration email',url:proofUrl(proof.id)}]:[]),guard:combine(guards),refs};
}

async function getScheduled(owner:string, condition:string, bindings:(number|string)[]) {
  const rows=await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind='${SIGNUP_KIND}'
    AND CASE WHEN json_valid(data) THEN ${condition} ELSE 0 END
    ORDER BY json_extract(data,'$.nextCheckAt'),updated_at,id LIMIT ?`).bind(owner,...bindings,BATCH_SIZE).all<{id:string;data:string}>();
  return (rows.results??[]).map(row=>({id:row.id,raw:row.data,value:JSON.parse(row.data) as SignupRecord}));
}

export async function checkLumaSignups(
  owner:string,now:number,quiet:boolean,send:(text:string,pair:CommitmentReplyPair)=>Promise<void>,
) {
  const due=await getScheduled(owner,"json_extract(data,'$.state') IN ('checking','waiting') AND json_extract(data,'$.nextCheckAt')<=?",[now]);
  await Promise.all(due.map(async row=>{
    const context=signupContextGuard(owner,row.value);
    const next={...row.value,nextCheckAt:now+NEXT_CHECK};
    // Invalid old context cannot take the entire retry batch.
    if(!await eligible([context])){
      await replaceSignup(owner,row,{...next,state:'stopped'},now,[]);
      return;
    }
    const connection=await signupGmailGuard(owner,row.value.connection);
    if(!await replaceSignup(owner,row,next,now,connection?[context,connection]:[context])||!connection)return;
    const proof=await observeLumaSignup(owner,row.value.slug,row.value.reviewedAt).catch(()=>null);
    if(!proof||proof.connection.field!==row.value.connection.field||proof.connection.fingerprint!==row.value.connection.fingerprint)return;
    const latest={...row,raw:JSON.stringify(next),value:next};
    if(next.proof&&next.proof.at>proof.at)return;
    await replaceSignup(owner,latest,{...next,state:proof.status,proof},now,[context,connection]);
  }));
  if(quiet)return;
  const notices=await getScheduled(owner,"json_extract(data,'$.state') IN ('confirmed','declined','cancelled') AND json_type(data,'$.telegram')='object' AND json_extract(data,'$.noticeClaimedAt') IS NULL",[]);
  for(const row of notices){
    const pair=row.value.telegram;
    if(!pair||!row.value.proof)continue;
    const connection=await signupGmailGuard(owner,row.value.connection);
    const guards=connection?[signupContextGuard(owner,row.value),connection,signupPairGuard(owner,pair)]:null;
    const claimed={...row.value,noticeClaimedAt:now};
    if(!guards||!await eligible(guards)){
      const unavailable=guards?combine(guards):null;
      await replaceSignup(owner,row,claimed,now,unavailable?[{sql:` AND NOT (1=1${unavailable.sql})`,bindings:unavailable.bindings}]:[]);
      continue;
    }
    if(await replaceSignup(owner,row,claimed,now,guards))await send(statusText(row.value),pair).catch(()=>undefined);
  }
}
