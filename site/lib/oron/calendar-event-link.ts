import { draftLocation } from './calendar-location';
import { normalizeAction } from './actions-store.ts';
import type { ActionPayload } from './action-types.ts';
import { localDateTime, validClockTime, validTimeZone, zonedTimeToUtc } from './schedule-time.ts';
import { studentPublicEventUrl } from './student-public-event-url';

const MAX_HTML_BYTES = 1_500_000;
const MAX_TOTAL_BYTES = 2_500_000;
const MAX_REQUESTS = 5;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 9_000;
const EVENT_PATH = /^\/e\/[A-Za-z0-9][A-Za-z0-9-]{0,240}-tickets-\d+\/?$/;
const TICKETS_PATH = /^\/mytickets\/\d+\/?$/;
const EVENTBRITE_HOSTS = new Set(['www.eventbrite.co.uk', 'eventbrite.co.uk', 'www.eventbrite.com', 'eventbrite.com']);

type Prepared = { payload: ActionPayload | null; clarification: string | null };
type EventbriteUrl = { url: URL; provider: 'co.uk' | 'com' };

function isCalendarRequest(request: string): boolean {
  return /\b(?:calendar\s+event|event\s+to\s+(?:my\s+)?calendar|add\s+(?:it|this|that|the\s+event)\s+to\s+(?:my\s+)?calendar|schedule\s+(?:it|this|that|the\s+event))\b/i.test(request)
    || /\b(?:create|add|put|book|schedule)\b[\s\S]{0,80}\b(?:calendar|event)\b/i.test(request);
}

function parseAllowedUrl(raw: string): EventbriteUrl | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !EVENTBRITE_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password || (url.port && url.port !== '443')) return null;
    const provider = url.hostname.toLowerCase().endsWith('.com') ? 'com' : 'co.uk';
    if (EVENT_PATH.test(url.pathname) || TICKETS_PATH.test(url.pathname)) return { url, provider };
  } catch { /* Invalid links are not fetchable. */ }
  return null;
}

function suppliedLinks(request: string): { raw: string; parsed: EventbriteUrl | null }[] {
  // Do not interpret arbitrary hostnames. The broad capture only locates a URL;
  // parseAllowedUrl performs the exact host, scheme, and path checks.
  const matches = request.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  const links = new Map<string, { raw: string; parsed: EventbriteUrl | null }>();
  for (const candidate of matches) {
    const raw = candidate.replace(/[),.;!?]+$/, '');
    let host = '';
    try { host = new URL(raw).hostname.toLowerCase(); } catch { continue; }
    if (!EVENTBRITE_HOSTS.has(host)) continue;
    links.set(raw, { raw, parsed: parseAllowedUrl(raw) });
  }
  return [...links.values()];
}

function asksForUnsupportedCalendarChange(request: string): boolean {
  const weekdays = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
  const dateChange = new RegExp(`\\b(?:tomorrow|today|tonight|day after tomorrow|next\\s+(?:${weekdays}|week|month)|(?:on|for)\\s+${weekdays})\\b`, 'i');
  const explicitDateEdit = /\b(?:change|set|move|make|update|reschedule)\b[\s\S]{0,50}\b(?:date|day)\b|\b(?:change|set|move|make|update|reschedule)\s+(?:it\s+)?(?:to|for)\s+\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
  const nonPrimaryCalendar = /\b(?:work|personal|shared|team|secondary|another|different|company|project|outlook)\s+calendar\b|\bcalendar\s+(?:id|named)\b/i;
  const guestRequest = /\b(?:guests?|attendees?)\b|\b(?:invite|add|include)\s+[A-Z][\p{L}'-]{1,40}(?:\s+[A-Z][\p{L}'-]{1,40})?\s+(?:to|as)\s+(?:the\s+)?(?:event|guest|attendee)\b|\bwith\s+[^\s]+@[^\s]+/iu;
  const withoutGuestExclusions=request.replace(/\b(?:no|without|don't add|do not add)\s+(?:any\s+)?(?:guests?|attendees?)\b/gi,'');
  const unsupportedTimeEdit = /\b(?:change|set|move|make|update)\s+(?:the\s+)?(?:start|end)(?:\s+time)?\s+(?:to|at)\s+[^\s,.!?]+/gi;
  const supportedTimeEdit = /\b(?:change|set|move|make|update)\s+(?:the\s+)?(?:start|end)(?:\s+time)?\s+(?:to|at)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi;
  const attempted = [...request.matchAll(unsupportedTimeEdit)].length;
  const supported = [...request.matchAll(supportedTimeEdit)].length;
  return dateChange.test(request) || explicitDateEdit.test(request) || nonPrimaryCalendar.test(request) || guestRequest.test(withoutGuestExclusions) || attempted > supported;
}

function ticketQueryIsSigned(url: URL): boolean {
  return [...url.searchParams.entries()].some(([key, value]) => key.toLowerCase() === 'sig' && value.length > 0);
}

function cleanPublicEventUrl(url: URL): string {
  const clean = new URL(url.href);
  clean.search = '';
  clean.hash = '';
  return clean.toString();
}

function decodeHtml(value: string): string {
  const character = (raw: string, radix: number) => {
    const codePoint = parseInt(raw, radix);
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return '\uFFFD';
    return String.fromCodePoint(codePoint);
  };
  return value.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, number: string) => character(number, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_match, number: string) => character(number, 16));
}

function eventObjects(value: unknown, output: Record<string, unknown>[], depth = 0): void {
  if (depth > 20 || output.length > 100 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) eventObjects(item, output, depth + 1);
    return;
  }
  const object = value as Record<string, unknown>;
  const rawType = object['@type'];
  const types = Array.isArray(rawType) ? rawType : [rawType];
  if (types.some((type) => typeof type === 'string' && /Event$/i.test(type))) output.push(object);
  const graph = object['@graph'];
  if (graph) eventObjects(graph, output, depth + 1);
}

function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (const match of html.matchAll(scripts)) {
    if (!/\btype\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)(?:\s|$)/i.test(match[1])) continue;
    try { blocks.push(JSON.parse(match[2].trim())); } catch { /* Malformed structured data is ignored. */ }
  }
  return blocks;
}

function findEvent(html: string): Record<string, unknown> | null {
  const found: Record<string, unknown>[] = [];
  for (const block of jsonLdBlocks(html)) eventObjects(block, found);
  // Repeated copies of the same Event are common; collapse only structurally
  // identical objects. Distinct events on one page are ambiguous and rejected.
  const unique = new Map(found.map((item) => [JSON.stringify(item), item]));
  return unique.size === 1 ? [...unique.values()][0] : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function hasOffset(value: string): boolean {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
}

function eventTimezone(event: Record<string, unknown>): string | null {
  const schedule = event.eventSchedule;
  if (schedule && typeof schedule === 'object' && !Array.isArray(schedule)) {
    const zone = stringValue((schedule as Record<string, unknown>).scheduleTimezone);
    if (zone) return zone;
  }
  return stringValue(event.timeZone) || stringValue(event.timezone);
}

function explicitTimeOverrides(request: string): Map<'start' | 'end', string> {
  const overrides = new Map<'start' | 'end', string>();
  const pattern = /\b(?:change|set|move|make|update)\s+(?:the\s+)?(start|end)(?:\s+time)?\s+(?:to|at)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/gi;
  for (const match of request.matchAll(pattern)) {
    const field = match[1].toLowerCase() as 'start' | 'end';
    const raw = match[2].replace(/\s+/g, '').toLowerCase();
    let clock: string;
    const ampm = raw.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/);
    if (ampm) {
      let hour = Number(ampm[1]);
      const minute = Number(ampm[2] || '0');
      if (hour < 1 || hour > 12 || minute > 59) continue;
      hour = (hour % 12) + (ampm[3] === 'pm' ? 12 : 0);
      clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    } else {
      const time = raw.match(/^(\d{1,2}):(\d{2})$/);
      if (!time) continue;
      clock = `${String(Number(time[1])).padStart(2, '0')}:${time[2]}`;
    }
    if (validClockTime(clock)) overrides.set(field, clock);
  }
  return overrides;
}

function offsetMinutes(value: string): number | null {
  const suffix = value.match(/(Z|([+-])(\d\d):(\d\d))$/i);
  if (!suffix) return null;
  if (suffix[1].toUpperCase() === 'Z') return 0;
  const amount = Number(suffix[3]) * 60 + Number(suffix[4]);
  if (Number(suffix[3]) > 23 || Number(suffix[4]) > 59) return null;
  return suffix[2] === '+' ? amount : -amount;
}

function zoneOffsetAt(timestamp: number, timeZone: string): number {
  const local = localDateTime(timestamp, timeZone);
  const [year, month, day] = local.date.split('-').map(Number);
  const [hour, minute] = local.time.split(':').map(Number);
  return (Date.UTC(year, month - 1, day, hour, minute) - Math.floor(timestamp / 60_000) * 60_000) / 60_000;
}

function applyTimeOverrides(request: string, start: string, end: string | null, timeZone: string, provider: EventbriteUrl['provider'], hasExplicitZone: boolean): { start: string; end: string } | null {
  const overrides = explicitTimeOverrides(request);
  if (overrides.size === 0) return end ? { start, end } : null;
  if (!validTimeZone(timeZone)) return null;
  if (!hasExplicitZone && (provider !== 'co.uk' || offsetMinutes(start) === null || offsetMinutes(start) !== zoneOffsetAt(Date.parse(start), timeZone))) return null;
  const result = { start, end };
  for (const [field, clock] of overrides) {
    const fieldValue = result[field];
    const anchor = fieldValue && Number.isFinite(Date.parse(fieldValue)) ? fieldValue : (field === 'end' ? result.start : '');
    if (!anchor || !Number.isFinite(Date.parse(anchor))) return null;
    const date = localDateTime(Date.parse(anchor), timeZone).date;
    const timestamp = zonedTimeToUtc(date, clock, timeZone);
    const local = localDateTime(timestamp, timeZone);
    if (local.date !== date || local.time !== clock) return null;
    result[field] = new Date(timestamp).toISOString();
  }
  if (!result.end || Date.parse(result.end) <= Date.parse(result.start)) return null;
  return {start:result.start,end:result.end};
}

function eventLocation(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const place = value as Record<string, unknown>;
  const parts = [stringValue(place.name)];
  const address = place.address;
  if (typeof address === 'string') parts.push(...address.split(',').map((part) => part.trim()));
  else if (address && typeof address === 'object' && !Array.isArray(address)) {
    const a = address as Record<string, unknown>;
    const street = stringValue(a.streetAddress);
    if (street) parts.push(...street.split(',').map((part) => part.trim()));
    parts.push(...['addressLocality', 'addressRegion', 'postalCode', 'addressCountry'].map((key) => stringValue(a[key])));
  }
  const seen = new Set<string>();
  return parts.filter((part): part is string => {
    if (!part) return false;
    const key = part.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).join(', ');
}

function clarification(): Prepared {
  return { payload: null, clarification: 'I couldn’t verify one complete event from that Eventbrite page. Please share a public event link with its exact title, start, and end times.' };
}

async function readHtml(url: URL, fetcher: typeof fetch, controller: AbortController, state: { requests: number; bytes: number }): Promise<{ html: string; finalUrl: URL } | null> {
  let current = new URL(url.href);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (!parseAllowedUrl(current.href) || state.requests >= MAX_REQUESTS || controller.signal.aborted) return null;
    state.requests++;
    let response: Response;
    try {
      response = await fetcher(current.href, {
        method: 'GET', redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
        cache: 'no-store', headers: { Accept: 'text/html' }, signal: controller.signal,
      });
    } catch { return null; }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === MAX_REDIRECTS) return null;
      const location = response.headers.get('location');
      if (!location) return null;
      try { current = new URL(location, current); } catch { return null; }
      continue;
    }
    if (!response.ok || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) return null;
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_HTML_BYTES) return null;
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_HTML_BYTES || state.bytes + bytes > MAX_TOTAL_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    } catch { return null; }
    state.bytes += bytes;
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
    return { html: new TextDecoder('utf-8', { fatal: false }).decode(joined), finalUrl: current };
  }
  return null;
}

function eventHrefCandidates(html: string, base: URL, provider: EventbriteUrl['provider']): URL[] {
  const found = new Map<string, URL>();
  for (const match of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi)) {
    const raw = decodeHtml(match[1] ?? match[2] ?? match[3] ?? '');
    let candidate: URL;
    try { candidate = new URL(raw, base); } catch { continue; }
    const safe = parseAllowedUrl(candidate.href);
    if (!safe || safe.provider !== provider || !EVENT_PATH.test(candidate.pathname)) continue;
    const clean = cleanPublicEventUrl(candidate);
    found.set(clean, new URL(clean));
  }
  return [...found.values()];
}

export async function prepareLinkedCalendarEvent(
  request: string,
  options: { fetcher?: typeof fetch } = {},
): Promise<Prepared | null> {
  if (typeof request !== 'string' || request.length > 12_000 || !isCalendarRequest(request)) return null;
  const links = suppliedLinks(request);
  if (links.length === 0) return null;
  if (links.length !== 1 || asksForUnsupportedCalendarChange(request)) return clarification();
  const supplied = links[0];
  if (!supplied.parsed) return clarification();

  let eventUrl = supplied.parsed.url;
  let originalUrl = supplied.raw;
  if (TICKETS_PATH.test(eventUrl.pathname)) {
    if (!ticketQueryIsSigned(eventUrl)) return clarification();
    originalUrl = supplied.raw;
  } else if (!EVENT_PATH.test(eventUrl.pathname)) return clarification();

  const fetcher = options.fetcher || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const state = { requests: 0, bytes: 0 };
  try {
    let page = await readHtml(eventUrl, fetcher, controller, state);
    if (!page) return clarification();
    if (TICKETS_PATH.test(eventUrl.pathname)) {
      const links = eventHrefCandidates(page.html, page.finalUrl, supplied.parsed.provider);
      if (links.length !== 1) return clarification();
      eventUrl = links[0];
      page = await readHtml(eventUrl, fetcher, controller, state);
      if (!page) return clarification();
    }

    const event = findEvent(page.html);
    if (!event) return clarification();
    const title = stringValue(event.name);
    const start = stringValue(event.startDate);
    const end = stringValue(event.endDate);
    const declaredTimeZone = eventTimezone(event);
    if (!title || !start || !hasOffset(start) || (end !== null && !hasOffset(end) && explicitTimeOverrides(request).size === 0)) return clarification();
    if (end === null && !explicitTimeOverrides(request).has('end')) return clarification();
    const timeZone = declaredTimeZone || 'Europe/London';
    const adjusted = applyTimeOverrides(request, start, end, timeZone, supplied.parsed.provider, declaredTimeZone !== null);
    if (!adjusted) return clarification();
    const candidate = {
      kind: 'calendar', calendarId: 'primary', title, start: adjusted.start, end: adjusted.end, timeZone,
      description: originalUrl, location: eventLocation(event.location),
    };
    try { return { payload: normalizeAction(draftLocation(candidate)), clarification: null }; }
    catch { return clarification(); }
  } finally {
    clearTimeout(timer);
  }
}

/** Read one unsigned public listing as a snapshot, without changing the owner Eventbrite workflow. */
export function publicEventbriteUrl(input:unknown){
 if(typeof input!=='string'||input.length>2048||/[\u0000-\u0020\u007f?#]/u.test(input))throw new TypeError('Use a public Eventbrite event link without a query or fragment.');
 const parsed=parseAllowedUrl(input);
 if(!parsed||!EVENT_PATH.test(parsed.url.pathname)||parsed.url.search||parsed.url.hash||parsed.url.username||parsed.url.password||parsed.url.port)throw new TypeError('Use a public Eventbrite event link without a query or fragment.');
 const id=parsed.url.pathname.match(/-tickets-(\d+)\/?$/)![1];return {url:parsed.url,id};
}
export async function readPublicEventSnapshot(input:unknown,fetcher:typeof fetch=fetch){
 const validated=studentPublicEventUrl(input);
 if(!validated)throw new TypeError('Choose a public Eventbrite or Luma event link without a query or fragment.');
 const parsed={url:validated.url},url=parsed.url.href,signal=AbortSignal.timeout(FETCH_TIMEOUT_MS),{readBounded,robotsAllow,robotsDelayMs}=await import('./public-page-watch');
 const options:RequestInit={method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:'text/html','User-Agent':'OronWatch'},signal};
 const rules=await fetcher(parsed.url.origin+'/robots.txt',options);
 if(rules.status===404||rules.status===410)await rules.body?.cancel();
 else{
  if(!rules.ok||!/^text\/plain(?:\s*;|$)/i.test(rules.headers.get('content-type')??''))throw Error('Public listing access rules are unavailable.');
  const text=await readBounded(rules,64_000);
  if(!robotsAllow(text,parsed.url.pathname))throw Error('Public listing access rules do not permit this read.');
  const delay=robotsDelayMs(text);if(delay>3000)throw Error('The listing requires a longer crawl delay.');
  if(delay)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,delay);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('Public listing timed out.'));},{once:true});});
 }
 const response=await fetcher(url,options);
 if(!response.ok||(validated.provider==='luma'&&response.status!==200)||!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){await response.body?.cancel();throw Error('Public listing unavailable.');}
 const html=await readBounded(response,MAX_HTML_BYTES);
 if(validated.provider==='luma'&&(!lumaPublicVisibility(html)||hasNoindex(html,response.headers)))throw Error('The Luma listing is not publicly available.');
 if(/<title\b[^>]*>\s*(?:just a moment|access denied|attention required|verify you are human)/i.test(html)||/id=["'](?:challenge-form|cf-challenge)/i.test(html))throw Error('Public listing unavailable.');
 const found:Record<string,unknown>[]=[],types=new Set(['Event','BusinessEvent','ChildrensEvent','ComedyEvent','CourseInstance','DanceEvent','DeliveryEvent','EducationEvent','ExhibitionEvent','Festival','FoodEvent','LiteraryEvent','MusicEvent','PublicationEvent','SaleEvent','ScreeningEvent','SocialEvent','SportsEvent','TheaterEvent','VisualArtsEvent']);
 let count=0;
 function visit(value:unknown,depth=0){
  if(depth>20||++count>500)throw Error('Public listing is too complex.');
  if(Array.isArray(value)){for(const item of value)visit(item,depth+1);return;}
  if(!value||typeof value!=='object')return;
  const item=value as Record<string,unknown>,raw=item['@type'],list=Array.isArray(raw)?raw:[raw];
  if(list.some(type=>typeof type==='string'&&types.has(type.replace(/^https?:\/\/schema\.org\//,''))))found.push(item);
  if(item['@graph'])visit(item['@graph'],depth+1);
 }
 for(const block of jsonLdBlocks(html))visit(block);
 const unique=new Map(found.map(item=>[JSON.stringify(item),item]));
 if(unique.size!==1)throw Error('The listing does not identify one event.');
 const item=[...unique.values()][0],status=stringValue(item.eventStatus);
 const scheduledStatuses=['EventScheduled','https://schema.org/EventScheduled','http://schema.org/EventScheduled'];
 if(item.eventStatus!==undefined&&!status||status&&!scheduledStatuses.includes(status)||item.eventSchedule||item.previousStartDate||validated.provider==='luma'&&!status)throw Error('The event is not a single scheduled listing.');
 if(validated.provider==='luma'&&item.url!==url)throw Error('The listing identity is unclear.');
 for(const value of [item.url,item['@id']])if(value!==undefined){
  if(typeof value!=='string')throw Error('The listing identity is unclear.');
  let id:URL;try{id=new URL(value,url);}catch{throw Error('The listing identity is unclear.');}
  if(id.origin!==parsed.url.origin||id.pathname.replace(/\/$/,'')!==parsed.url.pathname.replace(/\/$/,'')||id.search)throw Error('The listing identity is unclear.');
 }
 const title=stringValue(item.name),start=stringValue(item.startDate),end=stringValue(item.endDate);
 if(!title||!start||!end||!hasOffset(start)||!hasOffset(end)||Date.parse(end)<=Date.parse(start))throw Error('The listing needs a title and exact start and end times with offsets.');
 return {url,id:validated.id,provider:validated.provider,checkedAt:Date.now(),title,start,end,location:eventLocation(item.location)};
}

function hasNoindex(html:string,headers:Headers){
 const headerDirectives=(headers.get('x-robots-tag')??'').split(',').map(value=>value.trim().replace(/^[^:]+:\s*/,'').trim());
 if(headerDirectives.some(value=>/^(?:noindex|none)(?:$|[\s;])/i.test(value)))return true;
 const tags=html.match(/<meta\b[^>]*>/gi)??[];
 return tags.some(tag=>{
  const attributes=tag.replace(/^<meta\b/i,'').replace(/>$/,'');
  const name=htmlAttribute(attributes,'name')?.toLowerCase();
  if(name!=='robots'&&!/bot$/i.test(name??''))return false;
  const content=htmlAttribute(attributes,'content')??'';
  return /(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(content);
 });
}
function lumaPublicVisibility(html:string):boolean{
 const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter(match=>htmlAttribute(match[1],'id')==='__NEXT_DATA__');
 if(scripts.length!==1||htmlAttribute(scripts[0][1],'type')?.toLowerCase()!=='application/json')return false;
 try{
  const root=JSON.parse(scripts[0][2].trim()) as Record<string,unknown>;
  const props=root.props as Record<string,unknown>|undefined,pageProps=props?.pageProps as Record<string,unknown>|undefined;
  const initialData=pageProps?.initialData as Record<string,unknown>|undefined,data=initialData?.data as Record<string,unknown>|undefined,event=data?.event as Record<string,unknown>|undefined;
  return event?.visibility==='public';
 }catch{return false;}
}
function htmlAttribute(attributes:string,name:string):string|null{
 const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const match=new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,'i').exec(attributes);
 return match?(match[1]??match[2]??match[3]??''):null;
}
