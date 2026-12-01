import {HttpError} from './auth';
import {readBounded} from './public-page-watch';

const base='https://gmail.googleapis.com/gmail/v1/users/me';
const providerDown=()=>new HttpError(503,'Gmail labels are temporarily unavailable. Try again.');
const messageChanged=()=>new HttpError(409,'The selected message is no longer in Inbox. Read the Inbox again.');
const idPattern=/^[-A-Za-z0-9_]{1,200}$/;
type Obj=Record<string,unknown>;
function object(value:unknown):Obj|null{return value&&typeof value==='object'&&!Array.isArray(value)?value as Obj:null;}
async function request(path:string,access:string,method?:'GET'|'POST',body?:unknown,missingOk?:false):Promise<Obj>;
async function request(path:string,access:string,method:'GET'|'POST',body:unknown,missingOk:true):Promise<Obj|null>;
async function request(path:string,access:string,method:'GET'|'POST'='GET',body?:unknown,missingOk=false):Promise<Obj|null>{
 let response:Response;
 try{response=await fetch(base+path,{method,headers:{Authorization:'Bearer '+access,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(8000)});}catch{throw providerDown();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw providerDown();}
 if(response.status===404){await response.body?.cancel().catch(()=>{});if(missingOk)return null;throw messageChanged();}
 if(response.status===401||response.status===403)throw new HttpError(409,'Google could not authorize the selected Inbox message. Check your Google permissions or reconnect.');
 if(!response.ok){await response.body?.cancel().catch(()=>{});throw providerDown();}
 try{
  const text=await readBounded(response,96_000),value=object(JSON.parse(text));
  if(!value)throw providerDown();
  return value;
 }catch{throw providerDown();}
}
export type GmailUserLabel={id:string;name:string;type:'user'};
function parseLabel(value:unknown):GmailUserLabel|null{
 const label=object(value);
 return label&&typeof label.id==='string'&&idPattern.test(label.id)&&typeof label.name==='string'&&label.name.length>0&&label.name.length<=225&&label.type==='user'?{id:label.id,name:label.name,type:'user'}:null;
}
export async function listGmailUserLabels(access:string){
 const result=await request('/labels?fields=labels(id,name,type)',access);
 if(!Array.isArray(result.labels)||result.labels.length>1000)throw providerDown();
 return result.labels.flatMap(label=>{const parsed=parseLabel(label);return parsed?[parsed]:[];});
}
export async function getGmailUserLabel(access:string,id:string){
 if(!idPattern.test(id))throw messageChanged();
 const result=await request('/labels/'+encodeURIComponent(id)+'?fields=id,name,type',access,'GET',undefined,true);
 return result?parseLabel(result):null;
}
export type GmailSelectedMessage={id:string;labelIds:string[]};
export async function getGmailSelectedMessage(access:string,id:string):Promise<GmailSelectedMessage>{
 if(!idPattern.test(id))throw messageChanged();
 const result=await request('/messages/'+encodeURIComponent(id)+'?format=metadata&metadataHeaders=Subject&metadataHeaders=From&fields=id%2ClabelIds%2CinternalDate%2Cpayload%2Fheaders',access);
 if(result.id!==id||!Array.isArray(result.labelIds)||result.labelIds.length>100||result.labelIds.some(label=>typeof label!=='string'||label.length>225))throw providerDown();
 return {id,labelIds:result.labelIds as string[]};
}
export async function applyGmailUserLabel(access:string,messageId:string,labelId:string){
 if(!idPattern.test(messageId)||!idPattern.test(labelId))throw messageChanged();
 await request('/messages/'+encodeURIComponent(messageId)+'/modify?fields=id,labelIds',access,'POST',{addLabelIds:[labelId]});
}
