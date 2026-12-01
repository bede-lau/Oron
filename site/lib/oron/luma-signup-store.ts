import { forgottenContextGuard } from './private-context-guard';
import { db } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql } from './turn-guard';
import type { CommitmentReplyPair } from './commitment-outcome-store';
import type { GmailRegistrationProof } from './luma-signup-evidence';

export const SIGNUP_KIND='luma-signup';
export type LumaSignupProposal={slug:string;url:string;reviewedAt:number;expiresAt:number};
export type LumaFormApproval={revision:number;grantId:string;url:string;conversationId:string};
export type SignupRecord=LumaSignupProposal & {
  conversationId:string; reviewId:string; consentId:string; privacyRevision:number; formApproval?:LumaFormApproval;
  state:'checking'|'waiting'|'confirmed'|'declined'|'cancelled'|'stopped';
  connection:GmailRegistrationProof['connection']; telegram?:CommitmentReplyPair;
  nextCheckAt:number; proof?:GmailRegistrationProof; noticeClaimedAt?:number;
};
export type StoredSignup={id:string; raw:string; value:SignupRecord};
export type SignupGuard={sql:string;bindings:(number|string)[]};
export type LumaSignupChange=
  | {operation:'track';id:string;draft:Omit<SignupRecord,'consentId'>;previous?:StoredSignup}
  | {operation:'stop';previous:StoredSignup};

export async function signupId(owner:string, conversationId:string, slug:string) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,conversationId,slug])));
  return 'luma-signup:'+Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export const signupPairGuard=(owner:string,pair:CommitmentReplyPair):SignupGuard=>({
  sql:" AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramChatId')=? AND json_extract(value,'$.telegramUserId')=?)",
  bindings:['settings:'+owner,pair.chatId,pair.userId],
});

type SignupAnchor=Pick<SignupRecord,'conversationId'|'reviewId'|'privacyRevision'|'formApproval'> & {consentId?:string};
export function signupMessageRefs(signup:SignupAnchor) {
  return [...(signup.formApproval?[]:[signup.reviewId]),...(signup.consentId?[signup.consentId]:[])]
    .map(id=>({id,conversationId:signup.conversationId}));
}

export function signupContextGuard(owner:string,signup:SignupAnchor):SignupGuard {
  const refs=signupMessageRefs(signup);
  const messages=contextMessagesGuard(owner,refs);
  const form=signup.formApproval;
  const forgotten=forgottenContextGuard(owner,[
    ...refs.map(ref=>({kind:'message',id:ref.id})),
    ...(form?[{kind:'browser-form-review',id:signup.reviewId}]:[]),
  ]);
  const companionGuard=form?` AND EXISTS (SELECT 1 FROM records review JOIN records grant_record
    ON grant_record.owner=review.owner AND grant_record.kind='browser-grant' AND grant_record.id=?
    WHERE review.owner=? AND review.kind='browser-form-review' AND review.id=? AND json_extract(review.data,'$.status')='approved'
      AND json_extract(review.data,'$.revision')=? AND json_extract(review.data,'$.url')=?
      AND json_extract(review.data,'$.conversationId')=? AND json_extract(review.data,'$.grantId')=?
      AND json_extract(grant_record.data,'$.formReviewId')=review.id AND json_extract(grant_record.data,'$.formReviewRevision')=?
      AND json_extract(grant_record.data,'$.operation')='browser.form.fill' AND json_extract(grant_record.data,'$.privacyRevision')=?)`:'';
  return {
    sql:` AND ?=${currentPrivacyRevisionSql('?')}`+messages.sql+forgotten.sql+companionGuard,
    bindings:[signup.privacyRevision,owner,...messages.bindings,...forgotten.bindings,
      ...(form?[form.grantId,owner,signup.reviewId,form.revision,form.url,form.conversationId,form.grantId,form.revision,signup.privacyRevision]:[])],
  };
}

export function currentSignupGuard(owner:string,previous:StoredSignup):SignupGuard {
  return {sql:` AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='${SIGNUP_KIND}' AND id=? AND data=?)`,bindings:[owner,previous.id,previous.raw]};
}

export async function findSignups(owner:string, conversationId:string, slug?:string):Promise<StoredSignup[]> {
  const result=await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind='${SIGNUP_KIND}'
    AND CASE WHEN json_valid(data) THEN json_extract(data,'$.conversationId')=? AND (? IS NULL OR json_extract(data,'$.slug')=?) ELSE 0 END
    ORDER BY updated_at DESC,id LIMIT 8`).bind(owner,conversationId,slug??null,slug??null).all<{id:string;data:string}>();
  return (result.results??[]).map(row=>({id:row.id,raw:row.data,value:JSON.parse(row.data) as SignupRecord}));
}

/** The saved consent message and watch transition commit in the same conversation batch. */
export function signupChangeStatement(database:D1Database, owner:string, intent:LumaSignupChange, assistantId:string, now:number) {
  const anchor=" AND EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message' AND m.id=?)";
  if(intent.operation==='stop'){
    return database.prepare(`UPDATE records SET data=CASE WHEN json_extract(data,'$.state') IN ('checking','waiting')
        THEN json_set(data,'$.state','stopped') ELSE json_set(data,'$.noticeClaimedAt',?) END,updated_at=MAX(updated_at+1,?)
      WHERE owner=? AND kind='${SIGNUP_KIND}' AND id=? AND data=?`+anchor)
      .bind(now,now,owner,intent.previous.id,intent.previous.raw,owner,assistantId);
  }
  const data=JSON.stringify({...intent.draft,consentId:assistantId});
  if(intent.previous){
    return database.prepare(`UPDATE records SET data=?,updated_at=MAX(updated_at+1,?)
      WHERE owner=? AND kind='${SIGNUP_KIND}' AND id=? AND data=?`+anchor)
      .bind(data,now,owner,intent.id,intent.previous.raw,owner,assistantId);
  }
  return database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,'${SIGNUP_KIND}',?,?,? WHERE 1=1`+anchor)
    .bind(intent.id,owner,data,now,now,owner,assistantId);
}

export async function replaceSignup(owner:string,row:StoredSignup,value:SignupRecord,now:number,guards:SignupGuard[]) {
  const updated=await db().prepare(`UPDATE records SET data=?,updated_at=MAX(updated_at+1,?)
    WHERE owner=? AND kind='${SIGNUP_KIND}' AND id=? AND data=?`+guards.map(guard=>guard.sql).join(' '))
    .bind(JSON.stringify(value),now,owner,row.id,row.raw,...guards.flatMap(guard=>guard.bindings)).run();
  return !!updated.meta.changes;
}
