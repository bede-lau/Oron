import {studentMutationGuard,type StudentGrant} from './student-workspace';
import { HttpError } from './auth';
import { localDateTime, validTimeZone } from './schedule-time';
import { db, get, keyGet, seal, settings, unseal } from './store';

const KIND = 'wellbeing-journal';
const LIMIT = 200;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const consentKey = (owner: string) => `wellbeing-journal-consent:${owner}`;
const encryptionScope = (owner: string) => `${owner}:wellbeing-journal`;
const consentSql = "EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.enabled')=1)";

type Preferences = { enabled: boolean; overview: boolean };
type StoredPreferences = Preferences & { revision?: string; revisionAware?: boolean };
type JournalInput = { date: string; mood: number | null; note: string; prompt?: string; growthGoal?: string; nextStep?: string };
export type JournalEntry = JournalInput & { id: string; revision: string };
type Target = { id: string; revision: string };

type ConsentSnapshot = { raw: string | null; preferences: Preferences; revision: string | null; revisionAware: boolean };
async function consentSnapshot(owner: string): Promise<ConsentSnapshot> {
  const raw = await keyGet(consentKey(owner));
  if (!raw) return {raw:null,preferences:{enabled:false,overview:false},revision:null,revisionAware:false};
  const value = JSON.parse(raw) as StoredPreferences;
  const revision = typeof value.revision === 'string' && ID.test(value.revision)
    ? value.revision
    : 'legacy:' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),byte=>byte.toString(16).padStart(2,'0')).join('');
  return {raw,preferences:{enabled:value.enabled === true,overview:value.enabled === true && value.overview === true},revision,revisionAware:value.revisionAware === true};
}
async function preferences(owner: string): Promise<Preferences> { return (await consentSnapshot(owner)).preferences; }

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
      await writePreferences(owner,current.raw,JSON.stringify({...next,revision,revisionAware:true}),grant);
      return next;
    }
    return next;
  }
  const revision=crypto.randomUUID();
  await writePreferences(owner,current.raw,JSON.stringify({...next,revision,...(versioned||current.revisionAware?{revisionAware:true}:{})}),grant);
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

export async function writeJournalEntry(owner: string, value: Partial<JournalInput> & {requestId?:string}, target: Target | null, now = Date.now(),grant?:StudentGrant): Promise<JournalEntry> {
  if (!(await preferences(owner)).enabled) throw new HttpError(409,'Enable your private journal before adding or editing an entry.');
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
    const result = await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=? AND ${consentSql}${guard.sql}`)
      .bind(data,now,owner,KIND,id,target.revision,consentKey(owner),...guard.bindings).run();
    if (!result.meta.changes) throw new HttpError(409,'This entry or your consent changed. Refresh and try again.');
  } else if (value.requestId !== undefined) {
    if (typeof value.requestId !== 'string' || !ID.test(value.requestId)) throw new HttpError(400,'Reopen the journal to start a new entry.');
    const key = `journal-save-receipt:${owner}:${value.requestId}`;
    // A receipt contains only a random record ID. It prevents a late retry from recreating a removed entry.
    const [, inserted] = await db().batch([
      db().prepare(`INSERT OR IGNORE INTO keys(key,value,updated_at)
        SELECT ?,?,? WHERE ${consentSql} AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}`)
        .bind(key,id,now,consentKey(owner),owner,KIND,LIMIT,...guard.bindings),
      db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
        SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?)${guard.sql}`)
        .bind(id,owner,KIND,data,now,now,key,id,...guard.bindings),
    ]);
    if (!inserted.meta.changes) {
      const savedId = await keyGet(key);
      const saved = savedId ? await get(owner,KIND,savedId) : null;
      if (saved && (await preferences(owner)).enabled) {
        const stored = JSON.parse(await unseal(String(saved.payload),encryptionScope(owner))) as JournalInput;
        if (stored.date===entry.date && stored.mood===entry.mood && stored.note===entry.note && stored.prompt===entry.prompt && stored.growthGoal===entry.growthGoal && stored.nextStep===entry.nextStep)
          return {id:saved.id,revision:String(saved.revision),...stored};
      }
      throw new HttpError(409,'Check your saved entries before starting another. The entry, your permission or the journal limit may have changed.');
    }
  } else {
    const result = await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
      SELECT ?,?,?,?,?,? WHERE ${consentSql} AND (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?${guard.sql}`)
      .bind(id,owner,KIND,data,now,now,consentKey(owner),owner,KIND,LIMIT,...guard.bindings).run();
    if (!result.meta.changes) throw new HttpError(409,'Your consent changed or the journal has reached 200 entries. Refresh to review.');
  }
  return { id, revision, ...entry };
}

export async function removeJournalEntry(owner: string, target: Target,grant?:StudentGrant) {
  const guard=studentMutationGuard(grant);
  if (!targetIsValid(target)) throw new HttpError(400,'Choose a valid journal entry and revision.');
  const result=await db().prepare(`DELETE FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.revision')=?${guard.sql}`)
    .bind(owner,KIND,target.id,target.revision,...guard.bindings).run();
  if (!result.meta.changes && await get(owner,KIND,target.id)) throw new HttpError(409,'This entry changed. Refresh before removing it.');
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

export async function readJournal(owner: string, now = Date.now(), through?: unknown) {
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
  const current = await consentSnapshot(owner);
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
