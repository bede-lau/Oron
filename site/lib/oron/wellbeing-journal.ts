import {studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';
import { HttpError } from './auth';
import { localDateTime, validTimeZone } from './schedule-time';
import { db, get, keyGet, seal, settings, unseal, type Data } from './store';

const KIND = 'wellbeing-journal';
const LIMIT = 200;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const consentKey = (owner: string) => `wellbeing-journal-consent:${owner}`;
const encryptionScope = (owner: string) => `${owner}:wellbeing-journal`;

type Preferences = { enabled: boolean; overview: boolean };
type StoredPreferences = Preferences & { revision?: string; revisionAware?: boolean; generation?:number };
type JournalInput = { date: string; mood: number | null; note: string; prompt?: string; growthGoal?: string; nextStep?: string };
export type JournalEntry = JournalInput & { id: string; revision: string };
type Target = { id: string; revision: string };

type ConsentSnapshot = { raw: string | null; preferences: Preferences; revision: string | null; revisionAware: boolean; generation:number };
async function consentSnapshotFromRaw(raw:string|null):Promise<ConsentSnapshot>{
  if (!raw) return {raw:null,preferences:{enabled:false,overview:false},revision:null,revisionAware:false,generation:0};
  const value = JSON.parse(raw) as StoredPreferences;
  const revision = typeof value.revision === 'string' && ID.test(value.revision)
    ? value.revision
    : 'legacy:' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),byte=>byte.toString(16).padStart(2,'0')).join('');
  return {raw,preferences:{enabled:value.enabled === true,overview:value.enabled === true && value.overview === true},revision,revisionAware:value.revisionAware === true,generation:Number.isSafeInteger(value.generation)&&value.generation!>=0?value.generation!:0};
}
async function consentSnapshot(owner: string): Promise<ConsentSnapshot> { return consentSnapshotFromRaw(await keyGet(consentKey(owner))); }
function assertJournalRevision(value:Data,snapshot:ConsentSnapshot){
  const supplied=Object.hasOwn(value,'preferencesRevision');
  if((supplied&&value.preferencesRevision!==snapshot.revision)||(snapshot.generation>0&&(!supplied||value.preferencesRevision!==snapshot.revision)))
    throw new HttpError(409,'Your journal changed. Refresh before writing.');
}

function noMorePermissive(next:Preferences,current:Preferences) {
  return (!next.enabled||current.enabled)&&(!next.overview||current.overview);
}

async function writePreferences(owner:string,oldRaw:string|null,stored:string,grant?:StudentGrant) {
  const guard=studentMutationGuard(grant),key=consentKey(owner);
  const result=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
    .bind(key,stored,Date.now(),key,oldRaw,...guard.bindings).run();
  if(!result.meta.changes)throw new HttpError(409,'Your journal preferences changed. Refresh before trying again.');
}

export async function saveJournalPreferences(owner: string, value: Partial<Preferences> & {preferencesRevision?:unknown},grant?:StudentGrant) {
  if (typeof value?.enabled !== 'boolean' || typeof value?.overview !== 'boolean') throw new HttpError(400,'Choose your journal and overview preferences.');
  const next = { enabled:value.enabled, overview:value.enabled && value.overview };
  const versioned=Object.prototype.hasOwnProperty.call(value,'preferencesRevision');
  if(versioned&&value.preferencesRevision!==null&&(typeof value.preferencesRevision!=='string'||value.preferencesRevision.length>200))throw new HttpError(400,'Refresh your journal before changing preferences.');
  const current=await consentSnapshot(owner);
  if(versioned&&value.preferencesRevision!==current.revision&&!noMorePermissive(next,current.preferences))throw new HttpError(409,'Your journal preferences changed. Refresh before trying again.');
  if(!versioned&&current.revisionAware&&!noMorePermissive(next,current.preferences))throw new HttpError(409,'Refresh your journal before enabling a paused journal or weekly overview.');
  if(next.enabled===current.preferences.enabled&&next.overview===current.preferences.overview){
    if(versioned&&!current.revisionAware){
      const revision=current.revision&&ID.test(current.revision)?current.revision:crypto.randomUUID();
      await writePreferences(owner,current.raw,JSON.stringify({...next,revision,revisionAware:true,generation:current.generation}),grant);
      return next;
    }
    return next;
  }
  const revision=crypto.randomUUID();
  await writePreferences(owner,current.raw,JSON.stringify({...next,revision,...(versioned||current.revisionAware?{revisionAware:true}:{}),generation:current.generation}),grant);
  return next;
}

async function journalDate(owner: string, now: number) {
  const prefs = await settings(owner);
  const zone = validTimeZone(prefs.timeZone) ? prefs.timeZone : 'Europe/London';
  return localDateTime(now, zone).date;
}

function validateEntry(value: Partial<JournalInput>, today: string): JournalInput {
  const date = value?.date;
  const millis = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date+'T00:00:00Z') : NaN;
  if (!date || !Number.isFinite(millis) || new Date(millis).toISOString().slice(0,10) !== date || date > today) {
    throw new HttpError(400,'Choose a valid date up to today.');
  }
  const mood = value.mood;
  if (mood !== null && (typeof mood !== 'number' || !Number.isInteger(mood) || mood < 1 || mood > 5)) throw new HttpError(400,'Choose a rating from 1 to 5 or leave it blank.');
  const note = typeof value.note === 'string' ? value.note.trim() : '';
  if (typeof value.note !== 'string' || note.length > 2000 || (!note && mood === null)) throw new HttpError(400,'Add a note up to 2,000 characters or a rating.');
  if (value.prompt !== undefined && (typeof value.prompt !== 'string' || value.prompt.length > 200)) {
    throw new HttpError(400,'Keep your reflection question within 200 characters.');
  }
  if (value.growthGoal !== undefined && (typeof value.growthGoal !== 'string' || value.growthGoal.length > 120 || /[\u0000-\u001f\u007f]/u.test(value.growthGoal))) {
    throw new HttpError(400,'Keep your growth goal on one line, up to 120 characters.');
  }
  if (value.nextStep !== undefined && (typeof value.nextStep !== 'string' || value.nextStep.length > 200 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value.nextStep))) {
    throw new HttpError(400,'Keep your next step on one line, up to 200 characters.');
  }
  const nextStep = value.nextStep?.trim();
  const prompt = value.prompt?.trim();
  const growthGoal = value.growthGoal?.trim();
  return {date,mood,note,...(prompt ? {prompt} : {}),...(growthGoal ? {growthGoal} : {}),...(nextStep ? {nextStep} : {})};
}

function targetIsValid(target: Target) {
  return typeof target.id === 'string' && ID.test(target.id) && typeof target.revision === 'string' && ID.test(target.revision);
}

export async function writeJournalEntry(owner: string, value: Partial<JournalInput> & {requestId?:string;preferencesRevision?:unknown}, target: Target | null, now = Date.now(),grant?:StudentGrant): Promise<JournalEntry> {
  const consent=await consentSnapshot(owner);
  if (!consent.preferences.enabled) throw new HttpError(409,'Enable your private journal before adding or editing an entry.');
  assertJournalRevision(value as Data,consent);
  if (target && !targetIsValid(target)) throw new HttpError(400,'Choose a valid journal entry and revision.');
  const entry = validateEntry(value, await journalDate(owner,now));
  if (target && (value.prompt === undefined || value.growthGoal === undefined || value.nextStep === undefined)) {
    // Keep fields omitted by older clients while allowing an intentional clear.
    const prior = await get(owner,KIND,target.id);
    if (prior?.revision !== target.revision) throw new HttpError(409,'This entry or your consent changed. Refresh and try again.');
    const original = JSON.parse(await unseal(String(prior.payload),encryptionScope(owner))) as JournalInput;
    if (value.prompt === undefined && original.prompt) entry.prompt = original.prompt;
    if (value.growthGoal === undefined && original.growthGoal) entry.growthGoal = original.growthGoal;
    if (value.nextStep === undefined && original.nextStep && entry.growthGoal === original.growthGoal) entry.nextStep = original.nextStep;
  }
  if (entry.nextStep && !entry.growthGoal) throw new HttpError(400,'Add a growth goal for this next step.');
  const revision = crypto.randomUUID();
  const id = target?.id ?? crypto.randomUUID();
  const data = JSON.stringify({revision,payload:await seal(JSON.stringify(entry),encryptionScope(owner))});
  const guard=studentMutationGuard(grant);
  if (target) {
    const result = await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}`)
      .bind(data,now,owner,KIND,id,target.revision,consentKey(owner),consent.raw,...guard.bindings).run();
    if (!result.meta.changes) throw new HttpError(409,'This entry or your consent changed. Refresh and try again.');
  } else if (value.requestId !== undefined) {
    if (typeof value.requestId !== 'string' || !ID.test(value.requestId)) throw new HttpError(400,'Reopen the journal to start a new entry.');
    const key = `journal-save-receipt:${owner}:${value.requestId}`;
    // A receipt contains only a random record ID. It prevents a late retry from recreating a removed entry.
    const [, inserted] = await db().batch([
      db().prepare(`INSERT OR IGNORE INTO keys(key,value,updated_at)
        SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}`)
        .bind(key,id,now,consentKey(owner),consent.raw,owner,KIND,LIMIT,...guard.bindings),
      db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?) AND (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}`)
        .bind(id,owner,KIND,data,now,now,key,id,consentKey(owner),consent.raw,...guard.bindings),
    ]);
    if (!inserted.meta.changes) {
      const savedId = await keyGet(key);
      const saved = savedId ? await get(owner,KIND,savedId) : null;
      const current=await consentSnapshot(owner);
      if (saved && current.raw===consent.raw && current.preferences.enabled) {
        const stored = JSON.parse(await unseal(String(saved.payload),encryptionScope(owner))) as JournalInput;
        if (stored.date===entry.date && stored.mood===entry.mood && stored.note===entry.note && stored.prompt===entry.prompt && stored.growthGoal===entry.growthGoal && stored.nextStep===entry.nextStep)
          return {id:saved.id,revision:String(saved.revision),...stored};
      }
      throw new HttpError(409,'Check your saved entries before starting another. The entry, your permission or the journal limit may have changed.');
    }
  } else {
    const result = await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,?,?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ? AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}`)
      .bind(id,owner,KIND,data,now,now,consentKey(owner),consent.raw,owner,KIND,LIMIT,...guard.bindings).run();
    if (!result.meta.changes) throw new HttpError(409,'Your consent changed or the journal has reached 200 entries. Refresh to review.');
  }
  return { id, revision, ...entry };
}

export async function removeJournalEntry(owner: string, target: Target,grant?:StudentGrant) {
  const consent=await consentSnapshot(owner);
  const guard=studentMutationGuard(grant);
  if (!targetIsValid(target)) throw new HttpError(400,'Choose a valid journal entry and revision.');
  const result=await db().prepare(`DELETE FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}`)
    .bind(owner,KIND,target.id,target.revision,consentKey(owner),consent.raw,...guard.bindings).run();
  if (!result.meta.changes && await get(owner,KIND,target.id)) throw new HttpError(409,'This entry changed. Refresh before removing it.');
}

type JournalClearEntry={id:string;revision:string};
type JournalClearReview={id:string;expiresAt:number;preferencesRaw:string|null;preferencesRevision:string|null;generation:number;grantGeneration:string|null;entries:JournalClearEntry[]};
const clearContext=(owner:string)=>owner+':wellbeing-journal-clear';
const clearReceiptKey=(owner:string,id:string)=>`wellbeing-journal-clear-receipt:${owner}:${id}`;
function validClearReview(value:unknown):value is JournalClearReview{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 return typeof row.id==='string'&&ID.test(row.id)&&Number.isSafeInteger(row.expiresAt)&&typeof row.expiresAt==='number'&&
  (row.preferencesRaw===null||typeof row.preferencesRaw==='string')&&(row.preferencesRevision===null||typeof row.preferencesRevision==='string')&&
  Number.isSafeInteger(row.generation)&&typeof row.generation==='number'&&row.generation>=0&&(row.grantGeneration===null||typeof row.grantGeneration==='string')&&Array.isArray(row.entries)&&row.entries.length<=LIMIT&&
  row.entries.every(entry=>!!entry&&typeof entry==='object'&&!Array.isArray(entry)&&typeof entry.id==='string'&&ID.test(entry.id)&&typeof entry.revision==='string'&&ID.test(entry.revision));
}
function clearSetFence(owner:string,entries:JournalClearEntry[]){
 const expected=JSON.stringify(entries.map(entry=>[entry.id,entry.revision]));
 return {sql:" AND (SELECT json_group_array(json_array(id,json_extract(data,'$.revision'))) FROM (SELECT id,data FROM records WHERE owner=? AND kind=? ORDER BY id))=?",bindings:[owner,KIND,expected]};
}
async function clearReceipt(owner:string,id:string){
 const raw=await keyGet(clearReceiptKey(owner,id));
 if(!raw)return null;
 try{const value=JSON.parse(raw) as {id?:unknown;clearedAt?:unknown};return value.id===id&&Number.isSafeInteger(value.clearedAt)?{phase:'cleared' as const,clearedAt:value.clearedAt as number}:null;}catch{return null;}
}
export async function reviewJournalClear(owner:string,value:Data,now=Date.now(),grant?:StudentGrant){
 if(!value||Object.keys(value).some(key=>!['operation','preferencesRevision'].includes(key))||value.operation!=='review')throw new HttpError(400,'Review the exact journal clear request.');
 const consent=await consentSnapshot(owner);
 if(value.preferencesRevision!==consent.revision)throw new HttpError(409,'Your journal changed. Refresh before reviewing a clear.');
 const rows=(await db().prepare('SELECT id,data FROM records WHERE owner=? AND kind=? ORDER BY id LIMIT ?').bind(owner,KIND,LIMIT+1).all<{id:string;data:string}>()).results;
 if(rows.length>LIMIT)throw new HttpError(503,'The journal could not be reviewed for clearing.');
 const entries=rows.map(row=>{const data=JSON.parse(row.data) as {revision?:unknown};if(typeof data.revision!=='string'||!ID.test(row.id)||!ID.test(data.revision))throw new HttpError(503,'The journal could not be reviewed for clearing.');return {id:row.id,revision:data.revision};});
 const current=await consentSnapshot(owner);
 if(current.raw!==consent.raw||current.generation!==consent.generation)throw new HttpError(409,'Your journal changed. Refresh before reviewing a clear.');
 if(grant&&!await studentGrantCurrent(grant))throw new HttpError(404,'Journal unavailable.');
 if(consent.generation>=Number.MAX_SAFE_INTEGER)throw new HttpError(409,'Refresh your journal before clearing it.');
 const review:JournalClearReview={id:crypto.randomUUID(),expiresAt:now+10*60_000,preferencesRaw:consent.raw,preferencesRevision:consent.revision,generation:consent.generation,grantGeneration:grant?.generation??null,entries};
 return {phase:'review' as const,token:await seal(JSON.stringify(review),clearContext(owner)),count:entries.length,expiresAt:review.expiresAt};
}
export async function confirmJournalClear(owner:string,value:Data,now=Date.now(),grant?:StudentGrant){
 if(!value||Object.keys(value).some(key=>key!=='operation'&&key!=='token')||value.operation!=='confirm'||typeof value.token!=='string'||value.token.length>48_000)throw new HttpError(400,'Confirm the current journal clear review.');
 let review:JournalClearReview;
 try{const parsed=JSON.parse(await unseal(value.token,clearContext(owner))) as unknown;if(!validClearReview(parsed))throw new Error('invalid review');review=parsed;}
 catch{throw new HttpError(409,'This journal clear review expired or changed.');}
 if(review.grantGeneration!==(grant?.generation??null))throw new HttpError(409,'Your journal access changed. Review the clear again.');
 const receipt=await clearReceipt(owner,review.id);if(receipt)return receipt;
 if(review.expiresAt<=now)throw new HttpError(409,'This journal clear review expired. Refresh your journal before clearing it.');
 const consent=await consentSnapshot(owner);
 if(consent.raw!==review.preferencesRaw||consent.revision!==review.preferencesRevision||consent.generation!==review.generation){const recovered=await clearReceipt(owner,review.id);if(recovered)return recovered;throw new HttpError(409,'Your journal changed. Refresh before confirming the clear.');}
 if(grant&&!await studentGrantCurrent(grant))throw new HttpError(404,'Journal unavailable.');
 const nextRaw=JSON.stringify({enabled:false,overview:false,revision:review.id,revisionAware:true,generation:review.generation+1});
 const fence=clearSetFence(owner,review.entries),guard=studentMutationGuard(grant),receiptKey=clearReceiptKey(owner,review.id);
 await db().batch([
  db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE ? > round(unixepoch('subsec')*1000) AND (SELECT value FROM keys WHERE key=?) IS ?${fence.sql}${guard.sql} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
   .bind(consentKey(owner),nextRaw,now,review.expiresAt,consentKey(owner),review.preferencesRaw,...fence.bindings,...guard.bindings),
  db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql)
   .bind(owner,KIND,consentKey(owner),nextRaw,...guard.bindings),
  db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?')
   .bind(receiptKey,JSON.stringify({id:review.id,clearedAt:now}),now,consentKey(owner),nextRaw),
 ]);
 const result=await clearReceipt(owner,review.id);
 if(!result)throw new HttpError(409,'Your journal changed. Refresh before confirming the clear.');
 if(grant&&!await studentGrantCurrent(grant))throw new HttpError(404,'Journal unavailable.');
 return result;
}

function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = (ordered.length - 1) / 2;
  return (ordered[Math.floor(middle)] + ordered[Math.ceil(middle)]) / 2;
}

function describeRatedPeriod(entries: JournalEntry[], start: string, end: string) {
  const days = new Map<string, { entryIds: string[]; ratings: number[] }>();
  for (const entry of entries) {
    if (entry.mood === null || entry.date < start || entry.date > end) continue;
    const day = days.get(entry.date) ?? { entryIds: [], ratings: [] };
    day.entryIds.push(entry.id);
    day.ratings.push(entry.mood);
    days.set(entry.date, day);
  }
  const evidence = [...days].map(([date, {entryIds}]) => ({date, entryId:entryIds[0], entryIds}))
    .sort((a, b) => a.date.localeCompare(b.date));
  const middle = days.size >= 3 ? median([...days.values()].map(day => median(day.ratings))) : null;
  return { start, end, median: middle, evidence };
}

function reportThrough(value: unknown, today: string) {
  if (value === undefined) return today;
  const millis = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + 'T00:00:00Z')
    : NaN;
  if (typeof value !== 'string' || !Number.isFinite(millis) || new Date(millis).toISOString().slice(0,10) !== value || value < '0000-01-14' || value > today) {
    throw new HttpError(400,'Choose a valid report date up to today.');
  }
  return value;
}

function addReportDays(date: string, amount: number) {
  const shifted = new Date(Date.parse(date + 'T00:00:00Z'));
  shifted.setUTCDate(shifted.getUTCDate() + amount);
  return shifted.toISOString().slice(0,10);
}

function describeWeek(entries: JournalEntry[], through: string) {
  const earliest = addReportDays(through,-6);
  const recent = entries.filter(entry=>entry.date>=earliest && entry.date<=through);
  const ratings = recent.flatMap(entry=>entry.mood===null?[]:[entry.mood]);
  const dates = [...new Set(recent.map(entry=>entry.date))].sort();
  const current = describeRatedPeriod(recent, earliest, through);
  const range = current.median===null ? null : {low:Math.min(...ratings),high:Math.max(...ratings)};
  const prior = current.median===null ? null : describeRatedPeriod(entries, addReportDays(through,-13), addReportDays(through,-7));
  const comparison = current.median!==null && prior && prior.median!==null
    ? [{...current,median:current.median},{...prior,median:prior.median}] as const
    : null;
  type Growth = {goal:string;evidence:{id:string;date:string}[];nextStep?:{text:string;entryId:string;date:string}};
  const goals = new Map<string,Growth>();
  for (const entry of recent) {
    if (!entry.growthGoal) continue;
    const group:Growth = goals.get(entry.growthGoal) ?? {goal:entry.growthGoal,evidence:[]};
    group.evidence.push({id:entry.id,date:entry.date});
    // Entries arrive by reflection date, then last edit and ID for same-day ties.
    if (entry.nextStep && !group.nextStep) group.nextStep = {text:entry.nextStep,entryId:entry.id,date:entry.date};
    goals.set(entry.growthGoal,group);
  }
  const growth = [...goals.values()];
  return {period:{start:earliest,end:through},entryCount:recent.length,ratingCount:ratings.length,dates,evidence:current.evidence,range,comparison,growth};
}

export async function readJournal(owner: string, now = Date.now(), through?: unknown,grant?:StudentGrant) {
  const selected=await consentSnapshot(owner);
  const today=await journalDate(owner,now);
  const reportEnd=reportThrough(through,today);
  const list=await db().prepare('SELECT id,data FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC,id LIMIT ?').bind(owner,KIND,LIMIT).all<{id:string;data:string}>();
  const entries: JournalEntry[] = [];
  // Avoid fan-out bursts of decryptions on Worker threads.
  for (const row of list.results ?? []) {
    const stored = JSON.parse(row.data) as {revision:string;payload:string};
    const input = JSON.parse(await unseal(stored.payload,encryptionScope(owner))) as JournalInput;
    entries.push({id:row.id,revision:stored.revision,...input});
  }
  entries.sort((a,b)=>b.date.localeCompare(a.date));
  // A consent change in flight cannot turn a finished read into a new report.
  const accessGuard=studentMutationGuard(grant);
  const currentRow=await db().prepare(`SELECT (SELECT value FROM keys WHERE key=?) AS raw WHERE 1=1${accessGuard.sql}`)
    .bind(consentKey(owner),...accessGuard.bindings).first<{raw:string|null}>();
  if(!currentRow)throw new HttpError(404,'Journal unavailable.');
  const current=await consentSnapshotFromRaw(currentRow.raw);
  if(selected.generation!==current.generation)return {preferences:current.preferences,preferencesRevision:current.revision,today,entries:[],overview:null};
  const stableConsent=selected.raw===current.raw;
  return {preferences:current.preferences,preferencesRevision:current.revision,today,entries,overview:stableConsent&&selected.preferences.overview&&current.preferences.overview ? describeWeek(entries,reportEnd) : null};
}
export type JournalView = Awaited<ReturnType<typeof readJournal>>;


/** Return only the explicit next step and a write-time witness, never the reflection. */
export async function journalGrowthSource(grant:StudentGrant,id:unknown,revision:unknown){
 if(typeof id!=='string'||typeof revision!=='string'||!targetIsValid({id,revision}))throw new HttpError(400,'Choose a saved journal next step.');
 const raw=await keyGet(consentKey(grant.scope));
 if(!raw||JSON.parse(raw).enabled!==true)throw new HttpError(409,'The journal entry or consent changed. Review it again.');
 const row=await get(grant.scope,KIND,id);if(!row||row.revision!==revision)throw new HttpError(409,'The journal entry or consent changed. Review it again.');
 const entry=JSON.parse(await unseal(String(row.payload),encryptionScope(grant.scope))) as JournalInput;
 if(!entry.nextStep)throw new HttpError(409,'Choose a saved entry with a next step.');
 return {nextStep:entry.nextStep,guard:{sql:" AND (SELECT value FROM keys WHERE key=?) IS ? AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=?)",bindings:[consentKey(grant.scope),raw,grant.scope,KIND,id,revision]}};
}
