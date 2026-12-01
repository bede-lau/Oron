import { observationConnectionGuard } from './commitment-action-observers';
import { readLumaSignupReceipt, type LumaSignupReceipt } from './calendar-evidence';
import { googleToken } from './google';
import { assertOperation } from './integration-operations';
import { GoogleClient } from './providers';
import { settings } from './store';
import { googleConnection } from './workflow-lineage';

const READ_SCOPE='https://www.googleapis.com/auth/gmail.readonly';
export type GmailRegistrationProof = LumaSignupReceipt & {
  connection:NonNullable<Awaited<ReturnType<typeof googleConnection>>>['ref'];
};

export async function signupGmailReady(owner: string) {
  const snapshot=await settings(owner);
  return !!snapshot.googleAccessToken&&Array.isArray(snapshot.googleScopes)&&snapshot.googleScopes.includes(READ_SCOPE);
}

export async function signupGmailGuard(owner:string,ref:GmailRegistrationProof['connection']) {
  const connection=await observationConnectionGuard(owner,ref);
  if(!connection||!await signupGmailReady(owner))return null;
  return {
    sql:connection.sql+" AND EXISTS (SELECT 1 FROM keys settings, json_each(json_extract(settings.value,'$.googleScopes')) scope WHERE settings.key=? AND scope.value=?)",
    bindings:[...connection.bindings,'settings:'+owner,READ_SCOPE],
  };
}

export async function observeLumaSignup(owner:string, slug:string, reviewedAt:number):Promise<GmailRegistrationProof|null> {
  if(!await signupGmailReady(owner))return null;
  const before=await googleConnection(owner);
  if(!before)return null;
  const budget=AbortSignal.timeout(12_000);
  const token=await googleToken(owner,budget);
  const after=await googleConnection(owner);
  if(!after||after.ref.field!==before.ref.field||after.ref.fingerprint!==before.ref.fingerprint)return null;
  assertOperation('gmail.read',{kind:'read',provider:'gmail'});
  const query=`after:${Math.floor(reviewedAt/1000)} {from:luma-mail.com from:support@luma.com} {subject:registration subject:waitlist subject:waitlisted} -in:spam -in:trash`;
  const messages=await new GoogleClient(token,{maxContentChars:24_000,timeoutMs:7_000,signal:budget}).listGmailWithCalendarParts(query,12);
  // A truncated result could hide a newer decline or cancellation.
  if(messages.some(message=>message.metadata?.partial===true))return null;
  const matches=messages.flatMap(message=>{
    const proof=readLumaSignupReceipt(message,slug,reviewedAt);
    return proof?[proof]:[];
  }).sort((a,b)=>b.at-a.at||Number(b.status!=='confirmed')-Number(a.status!=='confirmed')||a.id.localeCompare(b.id));
  return matches[0]?{...matches[0],connection:after.ref}:null;
}
