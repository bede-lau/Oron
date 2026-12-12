import {parseIcsEvents} from './calendar-evidence';
import {HttpError} from './auth';
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {db,keyGet,seal,unseal} from './store';
import {studentGrantCurrent,studentMutationGuard,studentStudyGrantEnabled,type StudentGrant} from './student-workspace';

type Event={uid:string;sequence:number;title:string;start:number|null;end:number|null;date:string|null;endDate:string|null;cancelled:boolean};
type Saved=Event&{file:string};
type Draft={invitation?:string;events:Event[];file:string;base:string|null;generation:string|null;expires:number;zone:string};
type View={index:number;title:string;start:number|null;end:number|null;date:string|null;endDate:string|null;cancelled:boolean;sequence:number};
const cap=64_000, maxEvents=80;
const stateKey=(g:StudentGrant)=>'student-calendar:'+g.scope;
const reviewKey=(g:StudentGrant)=>'student-calendar-review:'+g.scope;
const safeName=(name:string)=>name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,100);
const conflict=()=>new HttpError(409,'This calendar review expired or changed. Start a new review.');
async function current(g:StudentGrant){
 if(!studentStudyGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student calendar is unavailable.');
}
async function load(g:StudentGrant){
 const raw=await keyGet(stateKey(g));
 if(!raw)return {raw,version:null as string|null,events:[] as Saved[]};
 const parsed=JSON.parse(raw) as {version:string;sealed?:string;forgotten?:boolean};
 if(parsed.forgotten===true)return {raw,version:parsed.version,events:[] as Saved[]};
 if(!parsed.sealed)throw conflict();
 return {raw,version:parsed.version,events:JSON.parse(await unseal(parsed.sealed,stateKey(g))) as Saved[]};
}
function stamp(value:string){
 const y=value.slice(0,4),m=value.slice(4,6),d=value.slice(6,8),date=y+'-'+m+'-'+d;
 const instant=Date.parse(date+'T00:00:00Z');
 return Number.isFinite(instant)&&new Date(instant).toISOString().slice(0,10)===date?date:null;
}
function parseEvent(lines:string[],zone:string,cancelled:boolean):Event|null{
 const fields=new Map<string,{line:string;value:string;head:string}>();
 for(const line of lines){
  const i=line.indexOf(':');if(i<=0)continue;
  const head=line.slice(0,i),name=head.split(';')[0].toUpperCase();
  if(['RRULE','RDATE','RECURRENCE-ID','EXDATE','DURATION'].includes(name))return null;
  if(!['UID','SUMMARY','STATUS','DTSTART','DTEND','SEQUENCE'].includes(name))continue;
  if(fields.has(name))return null;
  fields.set(name,{line:name+head.slice(name.length)+line.slice(i),head,value:line.slice(i+1)});
 }
 const value=(k:string)=>fields.get(k)?.value??'';
 if((fields.get('UID')?.head.includes(';'))||(fields.get('SEQUENCE')?.head.includes(';')))return null;
 const uid=value('UID'),seq=value('SEQUENCE')||'0';
 if(!uid||uid.length>240||/[\u0000-\u001f]/.test(uid)||!/^\d{1,9}$/.test(seq))return null;
 if(value('STATUS')&&!['CONFIRMED','TENTATIVE','CANCELLED'].includes(value('STATUS').toUpperCase()))return null;
 const cancel=cancelled||value('STATUS').toUpperCase()==='CANCELLED';
 const empty={uid,sequence:Number(seq),title:'',start:null,end:null,date:null,endDate:null,cancelled:cancel};
 if(cancel)return empty;
 if(!value('SUMMARY').trim()||!value('DTSTART'))return null;
 let allDay=false,firstDate:string|null=null,lastDate:string|null=null;
 for(const key of ['DTSTART','DTEND']){
  const field=fields.get(key);if(!field)continue;
  const raw=field.value;
  const date=stamp(raw);if(!date)return null;
  const isDate=/^\d{8}$/.test(raw);
  if(key==='DTSTART'){allDay=isDate;firstDate=date;}else{if(isDate!==allDay)return null;lastDate=date;}
  const params=field.head.split(';').slice(1),tz=params.find(p=>/^TZID=/i.test(p))?.slice(5).replace(/^"|"$/g,'');
  if(params.some(p=>!(/^(?:TZID=.+|VALUE=(?:DATE|DATE-TIME))$/i.test(p)))||params.filter(p=>/^TZID=/i.test(p)).length>1||
    (tz&&!validTimeZone(tz))||(isDate&&tz)||(/Z$/.test(raw)&&tz))return null;
  if(params.some(p=>/^VALUE=DATE$/i.test(p))!==isDate && params.some(p=>/^VALUE=/i.test(p)))return null;
  if(isDate)continue;
  const match=/^\d{8}T([01]\d|2[0-3])([0-5]\d)([0-5]\d)(Z?)$/.exec(raw);
  if(!match)return null;
  if(!match[4]){
   const time=match[1]+':'+match[2],tzName=tz??zone,at=zonedTimeToUtc(date,time,tzName);
   const same=(n:number)=>{const local=localDateTime(n,tzName);return local.date===date&&local.time===time;};
   if(!same(at)||[-120,-60,-30,30,60,120].some(offset=>same(at+offset*60000)))return null;
  }
 }
 const [parsed]=parseIcsEvents(['BEGIN:VEVENT',...[...fields.values()].map(f=>f.line),'END:VEVENT'].join('\n'),zone);
 if(!parsed?.title||parsed.start===null)return null;
 const instant=(key:string)=>{
  const f=fields.get(key)!;
  if(f.value.endsWith('Z'))return Date.parse(f.value.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
  const tz=f.head.match(/;TZID=("[^"]+"|[^;]+)/i)?.[1].replace(/^"|"$/g,'')??zone;
  return zonedTimeToUtc(stamp(f.value)!,f.value.slice(9,11)+':'+f.value.slice(11,13),tz)+Number(f.value.slice(13,15))*1000;
 };
 const start=allDay?parsed.start:instant('DTSTART');
 let end=allDay?null:fields.has('DTEND')?instant('DTEND'):null;
 if(end!==null&&end<=start)return null;
 if(allDay){lastDate=lastDate??addLocalDays(firstDate!,1);if(lastDate<=firstDate!)return null;end=zonedTimeToUtc(lastDate,'00:00',zone);}
 return {...empty,title:parsed.title,start,end,date:allDay?firstDate:null,endDate:allDay?lastDate:null};
}
function parseFile(raw:string,zone:string){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).length>cap)throw new HttpError(400,'Choose an iCalendar file up to 64 KB.');
 const lines=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').replace(/\n[ \t]/g,'').trim().split('\n');
 if(lines[0]?.toUpperCase()!=='BEGIN:VCALENDAR'||lines.at(-1)?.toUpperCase()!=='END:VCALENDAR')throw new HttpError(400,'Choose a complete .ics calendar file.');
 const stack:string[]=[],blocks:string[][]=[];let block:string[]|null=null,method='',containers=0;
 for(const line of lines){
  const open=/^BEGIN:([\w-]+)$/i.exec(line),close=/^END:([\w-]+)$/i.exec(line);
  if(open){const type=open[1].toUpperCase();if(type==='VCALENDAR'&&(stack.length||++containers!==1))throw new HttpError(400,'Choose one calendar file at a time.');if(!stack.length&&type!=='VCALENDAR')throw new HttpError(400,'Choose a complete calendar.');if(type==='VEVENT'&&stack.join('/')==='VCALENDAR')block=[];stack.push(type);if(stack.length>12)throw new HttpError(400,'This calendar is too deeply nested.');continue;}
  if(close){const type=close[1].toUpperCase();if(stack.pop()!==type)throw new HttpError(400,'This calendar is incomplete.');
   if(type==='VEVENT'&&stack.length===1&&block){blocks.push(block);block=null;}continue;}
  if(!stack.length&&line.trim())throw new HttpError(400,'Choose a single calendar.');
  if(stack.length===1&&/^METHOD:/i.test(line)){if(method)throw new HttpError(400,'This file contains conflicting calendar methods.');method=line.slice(7).trim().toUpperCase();}
  if(stack.length===2&&stack[1]==='VEVENT'&&block)block.push(line);
 }
 if(stack.length||blocks.length>maxEvents)throw new HttpError(400,'Choose a complete file with at most 80 events.');
 if(method&&!['PUBLISH','REQUEST','CANCEL'].includes(method))throw new HttpError(400,'This calendar method is not supported.');
 const entries=blocks.map(lines=>parseEvent(lines,zone,method==='CANCEL'));
 const uids=new Set<string>(),duplicate=new Set<string>();
 for(const x of entries){if(x){if(uids.has(x.uid))duplicate.add(x.uid);uids.add(x.uid);}}
 const events=entries.filter((x):x is Event=>!!x&&!duplicate.has(x.uid));
 return {events,skipped:blocks.length-events.length};
}
export async function reviewCalendarFile(g:StudentGrant,file:string,raw:string,zone:string){
 await current(g);if(typeof file!=='string'||!file.toLowerCase().endsWith('.ics')||!validTimeZone(zone))throw new HttpError(400,'Choose an .ics file and a valid time zone for local event times.');
 const source=safeName(file),parsed=parseFile(raw,zone),state=await load(g),existing=new Map(state.events.map(x=>[x.uid,x]));
 let skipped=parsed.skipped;
 const events=parsed.events.filter(event=>{
  const old=existing.get(event.uid);
  if((!old&&event.cancelled)||(old&&event.sequence<old.sequence)||(old&&event.sequence===old.sequence&&(!event.cancelled||old.cancelled))){skipped++;return false;}
  if(old&&event.cancelled){event.title=old.title;event.date=old.date;event.endDate=old.endDate;event.start=old.start;event.end=old.end;}
  return true;
 });
 const token=crypto.randomUUID(),expires=Date.now()+10*60_000,key=reviewKey(g);
 const draft:Draft={events,file:source,base:state.version,generation:g.generation,invitation:g.invitation,expires,zone};
 const sealed=await seal(JSON.stringify(draft),key),guard=studentMutationGuard(g);
 const saved=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(key,JSON.stringify({token,expires,sealed}),Date.now(),stateKey(g),state.raw,...guard.bindings).run();
 if(!saved.meta.changes)throw conflict();
 return {token,file:source,zone,skipped,events:events.map(({title,start,end,date,endDate,cancelled,sequence},index):View=>({index,title,start,end,date,endDate,cancelled,sequence}))};
}
export async function resolveCalendarFile(g:StudentGrant,token:unknown,selected:unknown,cancel=false){
 await current(g);const key=reviewKey(g),raw=await keyGet(key),record=raw?JSON.parse(raw):null;
 if(!record||typeof token!=='string'||record.token!==token||record.expires<=Date.now())throw conflict();
 if(record.operation==='forget')throw conflict();
 const proposal=JSON.parse(await unseal(record.sealed,key)) as Draft;
 if(proposal.generation!==g.generation||proposal.invitation!==g.invitation||proposal.expires!==record.expires)throw conflict();
 const guard=studentMutationGuard(g),clear=db().prepare('DELETE FROM keys WHERE key=? AND value=?'+guard.sql).bind(key,raw,...guard.bindings);
 if(cancel){if(!(await clear.run()).meta.changes)throw conflict();return {status:'cancelled'};}
 if(!Array.isArray(selected)||!selected.length||selected.length>maxEvents||new Set(selected).size!==selected.length||selected.some(i=>!Number.isSafeInteger(i)||i<0||i>=proposal.events.length))throw new HttpError(400,'Choose at least one reviewed event.');
 const state=await load(g);if(state.version!==proposal.base)throw conflict();
 const events=new Map(state.events.map(e=>[e.uid,e]));
 for(const i of selected){const e=proposal.events[i];events.set(e.uid,{...e,file:proposal.file});}
 if(events.size>300)throw new HttpError(400,'This workspace supports up to 300 imported event identities.');
 const stateId=stateKey(g),value=JSON.stringify({version:crypto.randomUUID(),sealed:await seal(JSON.stringify([...events.values()]),stateId)});
 const write=db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND (SELECT value FROM keys WHERE key=?)=? AND ?>round(unixepoch(\'subsec\')*1000)'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(stateId,value,Date.now(),stateId,state.raw,key,raw,proposal.expires,...guard.bindings);
 const [saved]=await db().batch([write,clear]);if(!saved.meta.changes)throw conflict();
 return {status:'imported',count:selected.length};
}
export async function reviewForgetCalendar(g:StudentGrant,version:unknown){
 await current(g);const state=await load(g);if(!state.events.length||typeof version!=='string'||state.version!==version)throw conflict();
 const token=crypto.randomUUID(),expires=Date.now()+10*60_000,guard=studentMutationGuard(g);
 const raw=JSON.stringify({operation:'forget',token,expires,base:version,generation:g.generation,invitation:g.invitation});
 // Replacing the single pending import also discards its unselected event text.
 const write=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?)=?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(reviewKey(g),raw,Date.now(),stateKey(g),state.raw,...guard.bindings).run();
 if(!write.meta.changes)throw conflict();
 return {token,active:state.events.filter(e=>!e.cancelled).length,cancellations:state.events.filter(e=>e.cancelled).length,files:[...new Set(state.events.map(e=>e.file))]};
}
export async function resolveForgetCalendar(g:StudentGrant,token:unknown,confirm:boolean){
 await current(g);const key=reviewKey(g),id=stateKey(g),raw=await keyGet(key),review=raw?JSON.parse(raw):null;
 if(!review||review.operation!=='forget'||typeof token!=='string'||review.token!==token||review.expires<=Date.now()||review.generation!==g.generation||review.invitation!==g.invitation)throw conflict();
 const guard=studentMutationGuard(g),clear=db().prepare('DELETE FROM keys WHERE key=? AND value=?'+guard.sql).bind(key,raw,...guard.bindings);
 if(!confirm){if(!(await clear.run()).meta.changes)throw conflict();return {status:'cancelled'};}
 // A fresh content-free revision prevents any stale snapshot or file preview
 // from restoring removed data, including a proposal initiated during forgetting.
 const revision=JSON.stringify({version:crypto.randomUUID(),forgotten:true});
 const erase=db().prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND json_extract(value,'$.version')=? AND (SELECT value FROM keys WHERE key=?)=? AND ?>round(unixepoch('subsec')*1000)"+guard.sql)
  .bind(revision,Date.now(),id,review.base,key,raw,review.expires,...guard.bindings);
 const [result]=await db().batch([erase,clear]);if(!result.meta.changes)throw conflict();
 return {status:'forgotten'};
}
export async function purgeStudentCalendarReviews(now=Date.now()){
 return db().prepare("DELETE FROM keys WHERE key GLOB 'student-calendar-review:*' AND json_extract(value,'$.expires')<=?").bind(now).run();
}
export async function studentCalendarDay(g:StudentGrant,date:string,start:number,end:number,zone:string){
 await current(g);const state=await load(g);
 return {hasImport:state.events.length>0,version:state.events.length?state.version:null,events:state.events.filter(e=>!e.cancelled&&(e.date?e.date<=date&&e.endDate!>date:e.start!==null&&e.start<end&&(e.end===null?e.start>=start:e.end>start)))
  .map(e=>({title:e.title,at:e.date?start:Math.max(e.start!,start),time:e.date?'All day':e.start!<start?'Ongoing':localDateTime(e.start!,zone).time,file:e.file}))};
}
