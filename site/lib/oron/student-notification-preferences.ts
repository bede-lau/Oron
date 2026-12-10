import {HttpError} from './auth';
import {db,seal,unseal} from './store';
import {deliverySchedule,validClockTime,validTimeZone,type QuietHours} from './schedule-time';
import {studentGrantCurrent,studentMutationGuard,studentTelegramGrantEnabled,type StudentGrant} from './student-workspace';

type Settings={timeZone:string|null;quietHours:QuietHours};
export type StudentNotificationPreferences=Settings&{version:string|null;grantVersion:string|null};
type Window={timeZone:string;quietHours:QuietHours};
const defaults:Settings={timeZone:null,quietHours:deliverySchedule({}).quietHours};
const key=(scope:string)=>'student-delivery-preferences:'+scope;
const binding=(scope:string)=>'student-notification-preferences/v1/'+scope;
const version=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const stale=()=>new HttpError(409,'Your settings changed. Refresh quiet hours and review the current times.');
async function authorized(grant:StudentGrant){
  if(!studentTelegramGrantEnabled(grant)||!await studentGrantCurrent(grant))throw new HttpError(404,'Student notification preferences are unavailable.');
}
function settings(input:unknown):Settings{
  const {timeZone,quietHours}=object(input),{start,end}=object(quietHours);
  if(!validClockTime(start)||!validClockTime(end))throw new HttpError(400,'Enter a start and end in 24-hour time.');
  if(timeZone!==null&&(!validTimeZone(timeZone)||!/^(?:UTC|GMT|[A-Za-z][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_.+-]+)+)$/.test(timeZone)))throw new HttpError(400,'Choose the schedule timezone or a named timezone such as Europe/London.');
  return {timeZone,quietHours:{start,end}};
}
async function snapshot(grant:StudentGrant){
  await authorized(grant);
  const storageKey=key(grant.scope);
  const stored=await db().prepare('SELECT value,updated_at FROM keys WHERE key=?').bind(storageKey).first<{value:string;updated_at:number}>();
  const raw=stored?.value??null;
  let saved=defaults,revision:string|null=null;
  if(raw!==null){
    try{
      const envelope=JSON.parse(raw);
      if(!version(envelope.version)||typeof envelope.sealed!=='string')throw Error('invalid preference envelope');
      saved=settings(JSON.parse(await unseal(envelope.sealed,binding(grant.scope)+'/'+envelope.version)));
      revision=envelope.version;
    }catch{throw new HttpError(503,'Your quiet-hour settings could not be read.');}
  }
  await authorized(grant);
  const guard={sql:' AND (SELECT value FROM keys WHERE key=?) IS ?',bindings:[storageKey,raw]};
  return {view:{...saved,version:revision,grantVersion:grant.generation},updatedAt:stored?.updated_at??null,guard};
}
export async function studentNotificationPreferences(grant:StudentGrant):Promise<StudentNotificationPreferences>{
  return (await snapshot(grant)).view;
}
export async function saveStudentNotificationPreferences(grant:StudentGrant,body:unknown):Promise<StudentNotificationPreferences>{
  const input=object(body),next=settings(input),{view,guard}=await snapshot(grant);
  if(input.grantVersion!==grant.generation||input.version!==null&&!version(input.version))throw stale();
  if(input.version!==view.version){
    if(next.timeZone===view.timeZone&&next.quietHours.start===view.quietHours.start&&next.quietHours.end===view.quietHours.end)return view;
    throw stale();
  }
  const revision=crypto.randomUUID();
  const encrypted=await seal(JSON.stringify(next),binding(grant.scope)+'/'+revision);
  const value=JSON.stringify({version:revision,sealed:encrypted});
  const access=studentMutationGuard(grant);
  if(!studentTelegramGrantEnabled(grant))throw new HttpError(404,'Student notification preferences are unavailable.');
  const updated=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1'+access.sql+guard.sql+
    ' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
    .bind(key(grant.scope),value,Date.now(),...access.bindings,...guard.bindings).run();
  await authorized(grant);
  if(!updated.meta.changes)throw stale();
  return {...next,version:revision,grantVersion:grant.generation};
}
export async function studentNotificationPolicy(grant:StudentGrant,fallbackZone='Europe/London'){
  const {view,updatedAt,guard}=await snapshot(grant);
  return {timeZone:view.timeZone??(validTimeZone(fallbackZone)?fallbackZone:'Europe/London'),quietHours:view.quietHours,version:view.version,updatedAt,guard};
}

/** Find the first actual minute outside this local window, including missing or repeated civil times. */
export function studentQuietUntil(timestamp:number,policy:Window):number|null{
  const {start,end}=policy.quietHours;
  if(start===end)return null;
  const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:policy.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const quiet=(instant:number)=>{
    const clock=formatter.format(instant);
    return start<end?clock>=start&&clock<end:clock>=start||clock<end;
  };
  if(!quiet(timestamp))return null;
  const first=Math.floor(timestamp/60000)*60000+60000;
  for(let probe=first;probe<=first+48*3600000;probe+=60000)if(!quiet(probe))return probe;
  throw new Error('The end of the quiet window could not be verified.');
}
