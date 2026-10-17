import {db,settings,unseal} from './store';
import {googleToken} from './google';
import {actionsStore,actionHash,ActionError,type ActionConnection} from './actions-store';
import {executeProviderAction,reconcileProviderAction,inspectNotionActionTarget,ActionProviderError} from './action-providers';
import type {ActionCapabilities,ActionPayload} from './action-types';
export {ActionError};
const sendScope='https://www.googleapis.com/auth/gmail.send',calendarScope='https://www.googleapis.com/auth/calendar.events';
export async function actionCapabilities(owner:string):Promise<ActionCapabilities>{
 const s=await settings(owner),scopes=Array.isArray(s.googleScopes)?s.googleScopes:[];
 return {email:{available:!!s.googleAccessToken&&scopes.includes(sendScope),reason:'Enable Google email sending permission before approving an email.'},calendar:{available:!!s.googleAccessToken&&scopes.includes(calendarScope),reason:'Enable Google calendar editing permission before approving an event.'},notion:{available:!!s.notionToken,reason:'Connect Notion in Settings and share the target page with the integration.'}};
}
async function connection(owner:string,payload:ActionPayload):Promise<ActionConnection>{
 let s=await settings(owner);
 if(payload.kind==='notion'){
  if(!s.notionToken)throw new ActionError(409,'Connect Notion and share the target page first.');
  return {target:await inspectNotionActionTarget(payload.pageId,await unseal(s.notionToken,owner)),fingerprint:await actionHash(s.notionToken),guards:[{path:'$.notionToken',value:s.notionToken}]};
 }
 const required=payload.kind==='email'?sendScope:calendarScope;
 if(!s.googleAccessToken||!Array.isArray(s.googleScopes)||!s.googleScopes.includes(required))throw new ActionError(409,'Enable Google action permissions from Action review before approving.');
 const token=await googleToken(owner);s=await settings(owner);
 const profileResponse=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',{headers:{Authorization:`Bearer ${token}`},redirect:'manual',signal:AbortSignal.timeout(10000)});
 if(!profileResponse.ok)throw new ActionError(409,'The connected Google account could not be verified. Reconnect Google.');
 const profile=await profileResponse.json() as {emailAddress?:unknown};
 if(typeof profile.emailAddress!=='string'||profile.emailAddress.length>254||!profile.emailAddress.includes('@'))throw new ActionError(409,'Google did not return a verified account address.');
 const target={id:profile.emailAddress,title:profile.emailAddress,url:payload.kind==='email'?'https://mail.google.com/':'https://calendar.google.com/',type:'account' as const};
 const identity=s.googleConnectionId||s.googleRefreshToken||s.googleAccessToken;
 const identityPath=s.googleConnectionId?'$.googleConnectionId':s.googleRefreshToken?'$.googleRefreshToken':'$.googleAccessToken';
 return {target,fingerprint:await actionHash({identity,scopes:s.googleScopes}),guards:[{path:identityPath,value:identity},{path:'$.googleScopes',value:JSON.stringify(s.googleScopes)}]};
}
async function credentials(owner:string,payload:ActionPayload,approved:ActionConnection){
 const googleAccessToken=payload.kind==='notion'?undefined:await googleToken(owner);
 const s=await settings(owner);
 const fingerprint=payload.kind==='notion'?await actionHash(s.notionToken):await actionHash({identity:s.googleConnectionId||s.googleRefreshToken||s.googleAccessToken,scopes:s.googleScopes});
 if(fingerprint!==approved.fingerprint)throw new ActionError(409,'The provider connection changed after approval.');
 const actualGoogleToken=googleAccessToken?await unseal(s.googleAccessToken,owner):undefined;
 if(actualGoogleToken){const r=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile',{headers:{Authorization:`Bearer ${actualGoogleToken}`},redirect:'manual',signal:AbortSignal.timeout(10000)});if(!r.ok)throw new ActionError(409,'The Google sending account could not be verified.');const profile=await r.json() as {emailAddress?:unknown};if(profile.emailAddress!==approved.target?.id)throw new ActionError(409,'The Google account differs from the approved account.');}
 return {googleAccessToken:actualGoogleToken,notionToken:payload.kind==='notion'?await unseal(s.notionToken,owner):undefined};
}

export function ownerActions(){return actionsStore(db(),{connection,execute:async(owner,payload,id,c)=>{let tokens;try{tokens=await credentials(owner,payload,c);}catch{throw new ActionProviderError(409,'failed','Connection verification failed before any external write.');}return executeProviderAction(payload,tokens,id);},reconcile:async(owner,payload,id,c,options)=>reconcileProviderAction(payload,await credentials(owner,payload,c),id,options)});}
