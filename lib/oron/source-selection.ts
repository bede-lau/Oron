import { SUPPORTED_DRIVE_TYPES } from './providers.ts';
export type SourceSelection = {limit:number;lookbackDays?:number;upcomingDays?:number;query?:string;labelIds?:string[];after?:string;before?:string;folderId?:string;mimeTypes?:string[];includeIssues?:boolean;includePulls?:boolean;includeReleases?:boolean;codeQuery?:string;paths?:string[];calendarId?:string;timeMin?:string;timeMax?:string};
const text=(value:unknown,label:string,max=200)=>{if(typeof value!=='string'||value.length>max||/[\r\n\0]/.test(value))throw new TypeError(`Invalid ${label}.`);return value.trim();};
export function normalizeSourceSelection(provider:string,value:unknown={}):SourceSelection {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('Source selection must be an object.');
 const input=value as Record<string,unknown>;const limit=input.limit??50;if(!Number.isInteger(limit)||Number(limit)<1||Number(limit)>100)throw new TypeError('Import limit must be between 1 and 100.');const result:SourceSelection={limit:Number(limit)};
 if(provider==='gmail'){
  result.query=input.query===undefined?'in:inbox newer_than:30d':text(input.query,'Gmail query');
  result.labelIds=input.labelIds===undefined?[]:stringArray(input.labelIds,'Gmail labels',20);
  if(result.labelIds.some(id=>!/^[A-Za-z0-9_-]{1,200}$/.test(id)))throw new TypeError('Invalid Gmail label IDs.');
  for(const key of ['after','before'] as const)if(input[key]){const value=text(input[key],key,10);const parsed=new Date(value);if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw new TypeError('Dates must be valid YYYY-MM-DD values.');result[key]=value;}
  if(input.lookbackDays!==undefined){const days=Number(input.lookbackDays);if(!Number.isInteger(days)||days<1||days>3650)throw new TypeError('Lookback days must be between 1 and 3650.');result.lookbackDays=days;result.after=new Date(Date.now()-days*86400000).toISOString().slice(0,10);result.before=new Date(Date.now()+86400000).toISOString().slice(0,10);}
  if(result.after&&result.before&&result.after>=result.before)throw new TypeError('The end date must follow the start date.');
 }
 if(provider==='drive'){
  if(input.folderId){result.folderId=text(input.folderId,'Drive folder ID');if(!/^[A-Za-z0-9_-]{5,200}$/.test(result.folderId))throw new TypeError('Invalid Drive folder ID.');}
  result.mimeTypes=input.mimeTypes===undefined?['application/vnd.google-apps.document']:stringArray(input.mimeTypes,'Drive types',5);
  if(!result.mimeTypes.length||result.mimeTypes.some(type=>!SUPPORTED_DRIVE_TYPES.includes(type)))throw new TypeError('Choose supported Drive text types.');
 }
 if(provider==='github'){
  for(const key of ['includeIssues','includePulls','includeReleases'] as const){if(input[key]!==undefined&&typeof input[key]!=='boolean')throw new TypeError(`Invalid ${key} choice.`);result[key]=input[key]===undefined?true:input[key] as boolean;}
  if(input.codeQuery){result.codeQuery=text(input.codeQuery,'code search',160);if(/\b(?:repo|user|org):|\b(?:OR|AND|NOT)\b/i.test(result.codeQuery))throw new TypeError('Code search cannot override repository scope.');}
  result.paths=input.paths===undefined?[]:stringArray(input.paths,'repository paths',10,1024);
  if(result.paths.some(path=>path.startsWith('/')||path.includes('\\')||path.split('/').some(part=>!part||part==='.'||part==='..'||/%2f|%5c/i.test(part))))throw new TypeError('Invalid repository file path.');
 }
 if(provider==='calendar'){
  result.calendarId=input.calendarId===undefined?'primary':text(input.calendarId,'calendar ID');
  for(const key of ['timeMin','timeMax'] as const)if(input[key]){result[key]=text(input[key],key,50);if(!Number.isFinite(Date.parse(result[key]!)))throw new TypeError('Invalid calendar time range.');}
  if(input.upcomingDays!==undefined){const days=Number(input.upcomingDays);if(!Number.isInteger(days)||days<1||days>365)throw new TypeError('Upcoming days must be between 1 and 365.');result.upcomingDays=days;result.timeMin=new Date().toISOString();result.timeMax=new Date(Date.now()+days*86400000).toISOString();}
  if(result.timeMin&&result.timeMax&&Date.parse(result.timeMin)>=Date.parse(result.timeMax))throw new TypeError('The calendar end must follow its start.');
 }
 return result;
}
function stringArray(value:unknown,label:string,limit:number,max=200):string[]{if(!Array.isArray(value)||value.length>limit)throw new TypeError(`Invalid ${label}.`);return [...new Set(value.map(item=>text(item,label,max)))];}
export function normalizeNotionReference(value:unknown):string {
 const raw=text(value,'Notion page',2048);let path=raw;
 if(/^https?:/i.test(raw)){const url=new URL(raw);if(url.protocol!=='https:'||!['www.notion.so','notion.so','www.notion.site','notion.site','app.notion.com'].includes(url.hostname)||url.port||url.username||url.password)throw new TypeError('Use a Notion page URL or ID.');if(url.hostname==='app.notion.com'&&!/^\/p\//.test(url.pathname))throw new TypeError('Use a Notion page URL or ID.');path=url.pathname;}
 const id=path.match(/(?:^|[^a-f0-9])([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:$|[^a-f0-9])/i)?.[1];
 if(!id)throw new TypeError('Paste a Notion page link or page ID.');return id;
}
/** Classify access loss separately from safe temporary snapshot use. */
export function sourceFailureKind(error:unknown):'revoked'|'transient'|'invalid' {
 const value=error as {status?:number;retryAfterSeconds?:number;message?:string;code?:string};
 if(value?.status===409&&value.code==='connection_settings_changed')return 'transient';
 if(value?.status===429||value?.status===0||Number(value?.status)>=500)return 'transient';
 if(value?.status===403&&(value.retryAfterSeconds!==undefined||/rate limit/i.test(value.message??'')))return 'transient';
 if([401,403,404,409].includes(value?.status??0))return 'revoked';
 if(error instanceof TypeError||Number(value?.status)>=400)return 'invalid';
 return 'transient';
}
