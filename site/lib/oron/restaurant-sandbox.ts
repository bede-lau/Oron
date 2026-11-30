import { actionHash } from './actions-store';
import { approveDining, checkDining, DiningError, reconcileDining, type DiningBooking, type DiningBrowser, type DiningRequest } from './dining';
import type { AssistantReply } from './format';
import { readBounded } from './public-page-watch';
import { db, keyGet, runtime } from './store';

const venue = 'Oron Test Kitchen';
const guestName = 'Oron Fixture';
const terms = { deposit:'none' as const, cancellation:'This disposable restaurant charges no cancellation fee.' };
const route = { kind:'venue_browser' as const, url:'https://restaurant.example.invalid' };
const requestPrefix = /^(?:please )?(?:book|reserve) (?:a )?(?:test|sandbox) table\b/i;
const commandPrefix = /^(?:confirm|decline|check) test table\b/i;
export const isRestaurantSandboxTurn = (text:string) => requestPrefix.test(text.trim()) || commandPrefix.test(text.trim());
type Config = {origin:string; token:string};
function config():Config|null {
  try {
    const c=JSON.parse((runtime() as {RESTAURANT_SANDBOX?:string}).RESTAURANT_SANDBOX || '{}');
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(c.origin) || new URL(c.origin).origin!==c.origin || !/^[a-f0-9]{64}$/.test(c.token)) return null;
    return {origin:c.origin,token:c.token};
  } catch { return null; }
}
function browser(c:Config, request:DiningRequest):DiningBrowser {
  async function call(op:string, key?:string) {
    const response=await fetch(c.origin+'/table', {method:'POST',redirect:'manual',signal:AbortSignal.timeout(12_000),
      headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},body:JSON.stringify({op,key,date:request.date,slot:request.time,party:request.partySize})});
    if(response.status>=300&&response.status<400) { await response.body?.cancel(); throw new Error('Restaurant unavailable'); }
    if(!response.ok) { await response.body?.cancel(); throw new Error('Restaurant unavailable'); }
    const r=JSON.parse(await readBounded(response,4096));
    if(r.provider!=='tastyigniter-local-v1'||r.venue!==venue||r.zone!=='UTC') throw new Error('Wrong restaurant');
    return r;
  }
  const matching=(r:Record<string,unknown>)=>r.date===request.date && r.slot===request.time && r.party===request.partySize;
  function receipt(r:Record<string,unknown>, key:string) {
    return matching(r) && r.state==='record' && r.key===key && r.guest===guestName && r.status==='Confirmed' &&
      typeof r.reference==='string' && /^TI-[1-9]\d*$/.test(r.reference) && Array.isArray(r.tables) &&
      r.tables.length>0 && r.tables.every(id=>Number.isSafeInteger(id) && id>0)
      ? {reference:r.reference,slot:request.time,partySize:request.partySize!}:null;
  }
  return {
    async availability() {
      const r=await call('quote');
      if(!matching(r)) return {state:'uncertain'};
      return r.state==='available'?{state:'available',slot:request.time,terms}:r.state==='unavailable'?{state:'no_slots'}:{state:'uncertain'};
    },
    async book({idempotencyKey}) {
      const r=await call('book',idempotencyKey);
      if(r.state==='unavailable' && matching(r)) return {state:'rejected'};
      const result=receipt(r,idempotencyKey);
      return result?{state:'confirmed',...result}:{state:'uncertain'};
    },
    async readback({idempotencyKey}) { return receipt(await call('read',idempotencyKey),idempotencyKey); },
  };
}
async function save(key:string, raw:string|null, next:DiningBooking) {
  const value=JSON.stringify(next), now=Date.now();
  const change=raw===null
    ? db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key,value,now)
    : db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value,now,key,raw);
  return Number((await change.run()).meta.changes)===1;
}
const reply=(summary:string):AssistantReply=>({summary,sections:[],sources:[],followUp:null});
function describe(b:DiningBooking) {
  const ref=b.id+'-'+b.revision, details=venue+' for '+b.request.partySize+' on '+b.request.date+' at '+b.request.time+' UTC';
  switch(b.status) {
    case 'awaiting_approval': return reply('Sandbox table available at '+details+'. Guest: '+guestName+'. No deposit. '+terms.cancellation+' To reserve it within 10 minutes, reply “Confirm test table '+ref+'”. To drop it, reply “Decline test table '+ref+'”.');
    case 'confirmed': return reply('TastyIgniter confirmed the sandbox reservation at '+details+'. Provider reference '+b.receipt!.reference+'.');
    case 'unknown': case 'booking': return reply('The sandbox reservation outcome is unverified. Reply “Check test table '+ref+'” to read the restaurant record again.');
    case 'no_availability': case 'failed': return reply('The test restaurant could not offer or accept '+details+'.');
    case 'declined': return reply('You declined the sandbox reservation at '+details+'.');
    default: return reply('The test restaurant could not verify availability at '+details+'.');
  }
}
export async function restaurantSandboxTurn(owner:string, conversationId:string, message:string):Promise<AssistantReply|null> {
  if(!isRestaurantSandboxTurn(message)) return null;
  const c=config();
  if(!c) return reply('The local TastyIgniter test restaurant is unavailable.');
  const text=message.trim();
  const fingerprint=await actionHash([c.origin,c.token]);
  const prefix='restaurant-sandbox:'+owner+':'+conversationId+':'+fingerprint+':';
  if(requestPrefix.test(text)) {
    const m=/^(?:please )?(?:book|reserve) (?:a )?(?:test|sandbox) table for (\d{1,2}) on (\d{4}-\d\d-\d\d) at (\d\d:\d\d) UTC[.!]?$/i.exec(text);
    const when=m?Date.parse(m[2]+'T'+m[3]+':00Z'):NaN;
    if(!m || !Number.isFinite(when) || when<=Date.now() || new Date(when).toISOString().slice(0,16)!==m[2]+'T'+m[3] || +m[1]<1 || +m[1]>20)
      return reply('Use “Book a test table for 2 on YYYY-MM-DD at HH:MM UTC” with a future date at Oron Test Kitchen.');
    const request:DiningRequest={intent:'reservation',venue,area:'',partySize:+m[1],date:m[2],time:m[3],timeZone:'UTC',notes:''};
    const id=await actionHash([prefix,request.date,request.time,request.partySize]);
    const key=prefix+id, raw=await keyGet(key), prior:DiningBooking|null=raw?JSON.parse(raw):null;
    if(prior && (['booking','unknown','confirmed'].includes(prior.status) || (prior.status==='awaiting_approval' && prior.expiresAt>Date.now()))) return describe(prior);
    let b:DiningBooking;
    try { b=await checkDining({id,conversationId,request,venueName:venue,route,guestName,browser:browser(c,request),now:Date.now(),revision:(prior?.revision??0)+1}); }
    catch { return reply('The test restaurant could not verify the requested table.'); }
    if(await save(key,raw,b)) return describe(b);
    return reply('The review changed. Ask for the same test table to see its current status.');
  }
  const cmd=/^(confirm|decline|check) test table ([a-f0-9]{64})-([1-9]\d{0,8})[.!]?$/i.exec(text);
  if(!cmd) return reply('Copy the full confirmation or check command from your sandbox table review.');
  const key=prefix+cmd[2], raw=await keyGet(key);
  if(!raw) return reply('That sandbox table review is unavailable in this conversation.');
  const b:DiningBooking=JSON.parse(raw), op=cmd[1].toLowerCase();
  if(b.revision!==Number(cmd[3])) return reply('That review has expired. Use the latest sandbox table review.');
  const driver=browser(c,b.request);
  if(op==='check') {
    if(b.status!=='unknown' && b.status!=='booking') return describe(b);
    const next=await reconcileDining(b,driver,Date.now());
    // An absent read during a live claim must never supersede the writer.
    if(next.status==='confirmed') await save(key,raw,next);
    return describe(JSON.parse((await keyGet(key))!));
  }
  if(b.status!=='awaiting_approval') return describe(b);
  try {
    const {claimed,run}=approveDining(b,{conversationId,revision:b.revision,answer:op==='confirm'?'yes':'no',now:Date.now()});
    if(await save(key,raw,claimed) && run) {
      const result=await run(driver,Date.now);
      await save(key,JSON.stringify(claimed),result);
    }
    return describe(JSON.parse((await keyGet(key))!));
  } catch(e) { if(e instanceof DiningError) return reply(e.message); throw e; }
}
