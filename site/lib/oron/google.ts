import {settings,seal,unseal,keyGet,db,runtime} from './store';
import type {Data} from './store';
import {HttpError} from './auth';
import {GoogleClient} from './providers';
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
async function client(owner:string,snapshot?:Data){const s=snapshot??await settings(owner);return {id:runtime().GOOGLE_CLIENT_ID||s.googleClientId,secret:runtime().GOOGLE_CLIENT_SECRET||await unseal(s.googleClientSecret,owner)};}
const googleSettingsFields=['googleAccessToken','googleRefreshToken','googleExpires','googleConnectionId','googleClientId','googleClientSecret','googleScopes'];
const googleSettingsGuard=googleSettingsFields.map(field=>`json_extract(value,'$.${field}') IS json_extract(?,'$.${field}')`).join(' AND ');
const googleConsentFields=['googleConnectionId','googleRefreshToken','googleClientId','googleClientSecret','googleConsentRevision'];
const googleConsentGuard=googleConsentFields.map(field=>`json_extract(value,'$.${field}') IS json_extract(?,'$.${field}')`).join(' AND ');
const consentChanged=()=>new HttpError(409,'Your Google connection changed. Start consent again.');
const googleOAuthKey=(owner:string)=>'google-oauth:'+owner;

export async function disconnectGoogle(owner:string){
 const key='settings:'+owner;
 const removed=['googleAccessToken','googleRefreshToken','googleExpires','googleScopes','googleConnectionId','googleLive'];
 await db().batch([
  db().prepare(`INSERT INTO keys (key,value,updated_at)
   SELECT ?,json_set(json_remove(COALESCE((SELECT value FROM keys WHERE key=?),'{}'),${removed.map(()=>'?').join(',')}),'$.googleConsentRevision',?),?
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
   .bind(key,key,...removed.map(field=>'$.'+field),crypto.randomUUID(),Date.now()),
  db().prepare('DELETE FROM keys WHERE key=?').bind(googleOAuthKey(owner)),
 ]);
}

const connectionChanged=()=>new HttpError(409,'Connection settings changed during token refresh. Try again with the current connection.','connection_settings_changed');
export const googleTasksScope='https://www.googleapis.com/auth/tasks';
const gmailReadScope='https://www.googleapis.com/auth/gmail.readonly';
const tasksConsentChanged=()=>new HttpError(409,'Your Google connection changed. Start Google Tasks consent again.');
type TasksConsent={connectionId:string;clientId:string;profile:string};

async function googleProfileWitness(owner:string,token:string){
 let profile:Data;
 try{
  const result=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress',
   {headers:{Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(!result.ok)throw new Error();
  profile=await result.json() as Data;
 }catch{throw new HttpError(502,'Google could not verify the connected account. Try again.');}
 const address=profile?.emailAddress;
 if(typeof address!=='string'||address.length>254||!/^\S+@\S+$/.test(address))
  throw new HttpError(502,'Google could not verify the connected account.');
 const witness=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,address.toLowerCase()])));
 return [...new Uint8Array(witness)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

async function startTasksConsent(owner:string,clientId:string,current:Data):Promise<TasksConsent>{
 if(!current.googleAccessToken||!current.googleConnectionId||!current.googleScopes?.includes(gmailReadScope))
  throw new HttpError(409,'Connect your Google account in Settings before enabling Google Tasks.');
 const profile=await googleProfileWitness(owner,await googleToken(owner));
 const latest=await settings(owner);
 if(latest.googleConnectionId!==current.googleConnectionId||(await client(owner,latest)).id!==clientId)throw tasksConsentChanged();
 return {connectionId:current.googleConnectionId,clientId,profile};
}

async function saveTasksConsent(owner:string,expected:TasksConsent,tokens:Data,claim:string){
 const current=await settings(owner);
 if(current.googleConnectionId!==expected.connectionId||!current.googleAccessToken||(await client(owner,current)).id!==expected.clientId)
  throw tasksConsentChanged();
 const existing=new Set<string>(Array.isArray(current.googleScopes)?current.googleScopes:[]);
 const granted=new Set<string>(typeof tokens.scope==='string'?tokens.scope.split(/\s+/).filter(Boolean):[]);
 if(!granted.has(googleTasksScope))throw new HttpError(400,'Google Tasks permission was not granted. Your existing Google connection is still active.');
 if(![...existing].every(scope=>granted.has(scope))||[...granted].some(scope=>scope!==googleTasksScope&&!existing.has(scope)))
  throw new HttpError(409,'Google returned a different set of permissions. Your existing Google connection is still active.');
 if(typeof tokens.refresh_token!=='string'||!tokens.refresh_token)
  throw new HttpError(409,'Google did not grant ongoing access for task follow-ups. Try the Google Tasks consent again.');
 if(await googleProfileWitness(owner,tokens.access_token)!==expected.profile)
  throw new HttpError(409,'Choose the same Google account you already connected to Oron.');
 const access=await seal(tokens.access_token,owner);
 const refresh=await unseal(current.googleRefreshToken,owner)===tokens.refresh_token?current.googleRefreshToken:await seal(tokens.refresh_token,owner);
 const expires=Date.now()+(typeof tokens.expires_in==='number'&&tokens.expires_in>0?tokens.expires_in:3600)*1000;
 const snapshot=JSON.stringify(current);
 const saved=await db().prepare(`UPDATE keys SET value=json_remove(json_set(value,'$.googleAccessToken',?,'$.googleRefreshToken',?,'$.googleExpires',?,'$.googleScopes',json(?)),'$.googleLive'),updated_at=?
  WHERE key=? AND ${googleSettingsGuard} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)`)
  .bind(access,refresh,expires,JSON.stringify([...existing, ...(!existing.has(googleTasksScope)?[googleTasksScope]:[])]),
   Date.now(),'settings:'+owner,...googleSettingsFields.map(()=>snapshot),googleOAuthKey(owner),claim).run();
 if(!saved.meta.changes)throw tasksConsentChanged();
}
/** OAuth credentials must stay on the fixed token endpoint, including when it redirects. */
async function exchangeTokens(parameters:URLSearchParams,failure:string,signal?:AbortSignal){
 let response:Response;
 try{const timeout=AbortSignal.timeout(15000);response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:parameters,redirect:'manual',signal:signal?AbortSignal.any([signal,timeout]):timeout});}catch{throw new HttpError(502,failure);}
 if(response.status>=300&&response.status<400)throw new HttpError(502,'Google token endpoint returned an unexpected redirect. No redirected request was sent.');
 let tokens:Data;try{tokens=await response.json() as Data;}catch{if(signal&&response.status===401)return {response,tokens:{}};throw new HttpError(502,failure);}
 if(!tokens||typeof tokens!=='object'||Array.isArray(tokens))throw new HttpError(502,failure);
 return {response,tokens};
}
export async function googleStart(owner:string,origin:string,purpose?:string){
 // The callback uses the configured canonical Site address rather than the request origin.
 void origin;
 const current=await settings(owner);
 const c=await client(owner,current);if(!c.id||!c.secret)throw new HttpError(409,'Add your Google OAuth client ID and secret in Settings first.');
 const state=random();const verifier=random()+random();const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));const challenge=btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
 const canonical=runtime().SITE_ORIGIN;if(!canonical||new URL(canonical).protocol!=='https:')throw new HttpError(503,'The Google callback needs the published Site address.');const redirect=new URL('/api/google/callback',canonical).href;
 const tasks=purpose==='tasks'?await startTasksConsent(owner,c.id,current):undefined;
 const now=Date.now(),snapshot=JSON.stringify(current);
 const pending=JSON.stringify({state,verifier,redirect,expiresAt:now+10*60*1000,tasks,
  connectionId:current.googleConnectionId??null,revision:current.googleConsentRevision??null,clientId:c.id});
 const stored=await db().prepare(`INSERT INTO keys (key,value,updated_at)
  SELECT ?,?,? FROM (SELECT COALESCE((SELECT value FROM keys WHERE key=?),'{}') AS value)
  WHERE ${googleConsentGuard}
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
  .bind(googleOAuthKey(owner),pending,now,'settings:'+owner,...googleConsentFields.map(()=>snapshot)).run();
 if(!stored.meta.changes)throw consentChanged();
 const scope=tasks?googleTasksScope:purpose==='contacts-create'?'https://www.googleapis.com/auth/contacts':purpose==='contacts-read'?'https://www.googleapis.com/auth/contacts.readonly':'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/calendar.events.readonly'+(purpose==='gmail-labels'?' https://www.googleapis.com/auth/gmail.labels':purpose==='actions'?' https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events '+googleTasksScope:'');
 const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');url.search=new URLSearchParams({client_id:c.id,redirect_uri:redirect,response_type:'code',scope,include_granted_scopes:'true',access_type:'offline',prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256'}).toString();return {url:url.href};
}
export async function googleCallback(owner:string,url:URL){
 const key=googleOAuthKey(owner),raw=await keyGet(key),data=raw?JSON.parse(raw):null;
 if(!data||data.expiresAt<Date.now()||data.state!==url.searchParams.get('state'))throw new HttpError(400,'The Google connection expired. Please connect again.');
 if(data.claimed===true)throw new HttpError(400,'That connection link has already been used.');
 const claim=JSON.stringify({...data,claimed:true});
 const consumed=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(claim,Date.now(),key,raw).run();
 if(!consumed.meta.changes)throw new HttpError(400,'That connection link has already been used.');
 try{
  if(url.searchParams.has('error'))throw new HttpError(400,'Google access was not granted.');
  const code=url.searchParams.get('code');if(!code)throw new HttpError(400,'Google did not return an authorization code.');
  const current=await settings(owner),c=await client(owner,current),snapshot=JSON.stringify(current);
  if(data.tasks&&(current.googleConnectionId!==data.tasks.connectionId||c.id!==data.tasks.clientId))throw tasksConsentChanged();
  if(data.revision!==undefined&&((current.googleConsentRevision??null)!==data.revision||
    (current.googleConnectionId??null)!==data.connectionId||c.id!==data.clientId))throw consentChanged();
  const {response:r,tokens}=await exchangeTokens(new URLSearchParams({client_id:c.id,client_secret:c.secret,code,code_verifier:data.verifier,redirect_uri:data.redirect,grant_type:'authorization_code'}),'Google could not complete the connection. Please try again.');
  if(!r.ok||typeof tokens.access_token!=='string'||!tokens.access_token)throw new HttpError(502,'Google could not complete the connection. Please try again.');
  if(data.tasks){await saveTasksConsent(owner,data.tasks,tokens,claim);return 'tasks' as const;}
  const changed=JSON.stringify({googleAccessToken:await seal(tokens.access_token,owner),
   googleRefreshToken:tokens.refresh_token?await seal(tokens.refresh_token,owner):null,
   googleExpires:Date.now()+(tokens.expires_in||3600)*1000,googleScopes:typeof tokens.scope==='string'?tokens.scope.split(/\s+/).filter(Boolean):[],
   googleConnectionId:crypto.randomUUID(),googleLive:null});
  const stored=await db().prepare(`INSERT INTO keys (key,value,updated_at)
   SELECT ?,json_patch(value,?),? FROM (SELECT COALESCE((SELECT value FROM keys WHERE key=?),'{}') AS value)
   WHERE ${googleConsentGuard} AND EXISTS (SELECT 1 FROM keys WHERE key=? AND value=?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
   .bind('settings:'+owner,changed,Date.now(),'settings:'+owner,...googleConsentFields.map(()=>snapshot),key,claim).run();
  if(!stored.meta.changes)throw consentChanged();
 }finally{
  await db().prepare('DELETE FROM keys WHERE key=? AND value=?').bind(key,claim).run().catch(()=>undefined);
 }
}
export async function googleToken(owner:string,signal?:AbortSignal,options:{forceRefresh?:boolean}={}){
 const s=await settings(owner);if(!s.googleAccessToken)throw new HttpError(409,'Connect Google in Settings first.');
 if(!options.forceRefresh&&s.googleExpires>Date.now()+60000)return unseal(s.googleAccessToken,owner);
 if(!s.googleRefreshToken)throw new HttpError(401,'Reconnect Google to refresh access.');
 const snapshot=JSON.stringify(s),snapshotValues=googleSettingsFields.map(()=>snapshot);
 const c=await client(owner,s);const {response:r,tokens}=await exchangeTokens(new URLSearchParams({client_id:c.id,client_secret:c.secret,refresh_token:await unseal(s.googleRefreshToken,owner),grant_type:'refresh_token'}),'Google token refresh is temporarily unavailable. Try again shortly.',signal);
 if(!r.ok||typeof tokens.access_token!=='string'||!tokens.access_token){if(tokens.error==='invalid_grant'||r.status===401||r.status===403){const current=await db().prepare(`SELECT key FROM keys WHERE key=? AND ${googleSettingsGuard}`).bind('settings:'+owner,...snapshotValues).first();if(!current)throw connectionChanged();throw new HttpError(401,'Google access expired or was revoked. Reconnect in Settings.');}throw new HttpError(502,'Google token refresh is temporarily unavailable. Try again shortly.');}
 const access=await seal(tokens.access_token,owner),expires=Date.now()+(tokens.expires_in||3600)*1000;
 // Only Google connection changes invalidate this refresh. Merge into the
 // current settings so unrelated concurrent preferences are not overwritten.
 const hasScopes=typeof tokens.scope==='string';
 const update=hasScopes?"json_set(value,'$.googleAccessToken',?,'$.googleExpires',?,'$.googleScopes',json(?))":"json_set(value,'$.googleAccessToken',?,'$.googleExpires',?)";
 const values=hasScopes?[access,expires,JSON.stringify(tokens.scope.split(/\s+/).filter(Boolean))]:[access,expires];
 const saved=await db().prepare(`UPDATE keys SET value=${update},updated_at=? WHERE key=? AND ${googleSettingsGuard}`).bind(...values,Date.now(),'settings:'+owner,...snapshotValues).run();
 if(!saved.meta.changes)throw connectionChanged();return tokens.access_token as string;
}

export async function googleCalendarEvents(owner:string,days=7){
 return new GoogleClient(await googleToken(owner)).listCalendarEvents({timeMin:new Date().toISOString(),timeMax:new Date(Date.now()+Math.min(Math.max(days,1),30)*86400000).toISOString(),limit:50});
}
