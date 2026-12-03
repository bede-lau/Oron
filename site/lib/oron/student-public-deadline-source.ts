import {publicPageText,readBounded,robotsAllow,robotsDelayMs} from './public-page-watch';

const MAX_BYTES=250_000;
const ROBOTS_BYTES=64_000;
const READ_TIMEOUT_MS=10_000;
const MAX_CRAWL_DELAY_MS=3_000;
const HOSTS=new Set(['discoveruni.gov.uk','cscuk.fcdo.gov.uk','raw.githubusercontent.com']);
const ACTION_PATH=/(?:^|[/._-])(?:login|signin|sign-in|logout|checkout|payment|unsubscribe|register|delete|oauth|token)(?:[/._-]|$)/i;
const MONTHS=new Map(['january','february','march','april','may','june','july','august','september','october','november','december'].map((month,index)=>[month,index+1]));
const INTENT=/(?:\bclosing\s+date\b|\bapplication\s+deadline\b|\bdeadline\b|\blast\s+(?:date|day)\s+to\s+apply\b|\bapply\s+(?:by|before)\b|\bapplications?\s+(?:close|closes|closed|must\s+be\s+(?:submitted|received)|open|opens|opened)\b|\bopens?\s+(?:for\s+applications|on)\b|\bopening\s+date\b|\bcourse\s+(?:starts?|start\s+date)\b|\bregistration\s+(?:opens?|starts?)\b)/gi;
const TIME=/\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b/gi;
const ZONE=/\b(GMT|UTC|BST|UK\s+time|London\s+time|Europe\/London)\b/gi;

export type PublicDeadlineCandidate={quote:string;date:string;time:string;timeZone:string};
export type PublicDeadlineSource={url:string;checkedAt:number;candidates:PublicDeadlineCandidate[]};

/** Return only a supported public course source. No query, fragment, credentials, aliases or redirects. */
export function publicDeadlineUrl(input:unknown):string|null{
 if(typeof input!=='string'||input.length>2048||/[\u0000-\u0020\u007f?#\\]/u.test(input))return null;
 const raw=/^https:\/\/[^/?#]+(\/[^?#]*)?/i.exec(input);
 if(!raw)return null;
 for(const segment of (raw[1]??'/').split('/')){
  try{const value=decodeURIComponent(segment);if(value==='.'||value==='..')return null;}catch{return null;}
 }
 let url:URL;try{url=new URL(input);}catch{return null;}
 const host=url.hostname.toLowerCase();
 let decodedPath:string;try{decodedPath=decodeURIComponent(url.pathname);}catch{return null;}
 if(url.protocol!=='https:'||!HOSTS.has(host)||url.username||url.password||url.port||url.search||url.hash||ACTION_PATH.test(decodedPath))return null;
 if(host==='raw.githubusercontent.com'&&!/^\/[^/]+\/[^/]+\/(?:main|master|[a-f0-9]{7,40})\/.+/i.test(url.pathname))return null;
 return url.href;
}

function validDate(year:number,month:number,day:number):string|null{
 if(year<1900||year>9999||month<1||month>12||day<1||day>31)return null;
 const date=new Date(Date.UTC(year,month-1,day));
 if(date.getUTCFullYear()!==year||date.getUTCMonth()+1!==month||date.getUTCDate()!==day)return null;
 return `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
type DateToken={start:number;end:number;iso:string};
function dateTokens(text:string):DateToken[]{
 const dates:DateToken[]=[];
 const uk=/(?:\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+)?\b(\d{1,2})(?:st|nd|rd|th)?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/gi;
 for(const match of text.matchAll(uk)){
  const iso=validDate(Number(match[3]),MONTHS.get(match[2].toLowerCase())??0,Number(match[1]));
  if(iso&&match.index!==undefined)dates.push({start:match.index,end:match.index+match[0].length,iso});
 }
 const numeric=/\b(\d{4})-(\d{2})-(\d{2})\b/g;
 for(const match of text.matchAll(numeric)){
  const iso=validDate(Number(match[1]),Number(match[2]),Number(match[3]));
  if(iso&&match.index!==undefined)dates.push({start:match.index,end:match.index+match[0].length,iso});
 }
 return dates.sort((a,b)=>a.start-b.start);
}
function openingOrClosing(text:string,at:number):'closing'|'opening'|null{
 const before=text.slice(0,at),matches=[...before.matchAll(INTENT)];
 if(!matches.length)return null;
 const last=matches[matches.length-1][0].toLowerCase();
 return /\b(?:open|opens|opened|opening|start|starts|start date|registration starts)\b/.test(last)?'opening':'closing';
}
function parseClock(sentence:string,date:DateToken):{time:string;timeZone:string;ambiguous:boolean}{
 const nearbyStart=Math.max(0,date.start-80),nearbyEnd=Math.min(sentence.length,date.end+80),nearby=sentence.slice(nearbyStart,nearbyEnd);
 const matches=[...nearby.matchAll(TIME)].filter(match=>match.index!==undefined&&((match.index+nearbyStart)>=date.end||(match.index+nearbyStart+match[0].length)<=date.start));
 const dated=matches.map(match=>({match,distance:Math.min(Math.abs((match.index??0)+nearbyStart-date.start),Math.abs((match.index??0)+nearbyStart-date.end))})).filter(item=>item.distance<=64).sort((a,b)=>a.distance-b.distance);
 if(!dated.length)return {time:'',timeZone:'',ambiguous:false};
 const distinctTimes=new Set(dated.map(({match})=>`${Number(match[1])}:${match[2]??'00'}:${(match[3]??'').toLowerCase()}`));
 if(distinctTimes.size>1||dated.length>1&&dated[0].distance===dated[1].distance)return {time:'',timeZone:'',ambiguous:true};
 const chosen=dated[0].match,rawHour=Number(chosen[1]),minute=Number(chosen[2]??'0'),meridiem=chosen[3]?.toLowerCase();
 if(meridiem?rawHour<1||rawHour>12:rawHour>23)return {time:'',timeZone:'',ambiguous:false};
 const hour=meridiem?(rawHour%12+(meridiem==='pm'?12:0)):rawHour;
 const time=`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
 const start=Math.max(0,(chosen.index??0)+nearbyStart-48),end=Math.min(sentence.length,(chosen.index??0)+nearbyStart+chosen[0].length+48),zoneText=sentence.slice(start,end);
 const zones=[...zoneText.matchAll(ZONE)].map(match=>match[1].toLowerCase().replace(/\s+/g,' '));
 const mapped=[...new Set(zones.map(zone=>zone==='gmt'||zone==='utc'?'UTC':zone==='bst'||zone==='uk time'||zone==='london time'||zone==='europe/london'?'Europe/London':'' ).filter(Boolean))];
 return {time,timeZone:mapped.length===1?mapped[0]:'',ambiguous:false};
}

/** Parse only explicit closing/deadline evidence; years and times are never inferred. */
export function parsePublicDeadlineEvidence(text:string):PublicDeadlineCandidate[]{
 if(typeof text!=='string'||text.length>MAX_BYTES)return [];
 const candidates:PublicDeadlineCandidate[]=[],seen=new Set<string>();
 const lines=text.split(/\n+/u).map(line=>line.trim()).filter(Boolean);
 let deadlineContext=false,contextQuote='';
 for(const line of lines){
  if(/\b(?:opening\s+dates?|applications?\s+open|registration\s+opens?)\b/i.test(line)){deadlineContext=false;contextQuote='';}
  if(/\b(?:deadlines?\s+for\s+applications?|application\s+deadlines?|closing\s+dates?)\b/i.test(line)&&!dateTokens(line).length){deadlineContext=true;contextQuote=line;continue;}
  const pieces=line.split(/(?<=[.!?])\s+/u);
  for(const piece of pieces){
  const sentence=piece.trim();if(!sentence||sentence.length>1_200)continue;
  const dates=dateTokens(sentence);if(dates.length>1)continue;
  for(const date of dates){
   const intent=openingOrClosing(sentence,date.start);
   const contextualDeadline=deadlineContext&&/\b(?:application|applicant|apply|entry|course|equal consideration|close|closing|deadline)\b/i.test(sentence);
   if(intent==='opening'||intent!=='closing'&&!contextualDeadline)continue;
   const {time,timeZone,ambiguous}=parseClock(sentence,date);if(ambiguous)continue;
   const quote=sentence;
   const exactQuote=intent==='closing'||!contextQuote?quote:contextQuote+'\n'+quote;
   const key=[exactQuote,date.iso,time,timeZone].join('\u0000');if(seen.has(key))continue;seen.add(key);
   candidates.push({quote:exactQuote,date:date.iso,time,timeZone});
   if(candidates.length>=6)return candidates;
  }
  }
 }
 return candidates;
}

function publicDeadlineText(body:string,type:string):string{
 if(type==='text/plain')return body;
 let content=body.replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<!--[\s\S]*?-->/g,' ');
 const main=content.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i);
 if(main)content=main[1];else{const bodyTag=content.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);if(bodyTag)content=bodyTag[1];}
 content=content.replace(/<\/?(?:td|th)\b[^>]*>/gi,' ').replace(/<(?:br|\/?(?:p|li|h[1-6]|div|section|article|tr|dd|dt|blockquote|pre|ul|ol|table|main|header|footer))\b[^>]*>/gi,'\n');
 return content.split(/\n+/u).map(line=>publicPageText(line,'text/html')).filter(Boolean).join('\n');
}

/** Read one allowed source under robots policy and return bounded exact deadline evidence. */
export async function readPublicDeadlineSource(input:unknown,fetcher:typeof fetch=fetch):Promise<PublicDeadlineSource>{
 const url=publicDeadlineUrl(input);if(!url)throw new TypeError('Choose a supported public course deadline page.');
 const parsed=new URL(url),signal=AbortSignal.timeout(READ_TIMEOUT_MS);
 const options:RequestInit={method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',headers:{'User-Agent':'OronWatch',Accept:'text/html, text/plain;q=0.9'},signal};
 const robots=await fetcher(`${parsed.origin}/robots.txt`,options);
 if(!robots.ok||!(robots.headers.get('content-type')??'').toLowerCase().startsWith('text/plain')){await robots.body?.cancel();throw new Error('The page’s robots policy could not be checked.');}
 const rules=await readBounded(robots,ROBOTS_BYTES);
 if(!robotsAllow(rules,parsed.pathname))throw new Error('This page does not allow the requested read.');
 const delay=robotsDelayMs(rules);if(delay>MAX_CRAWL_DELAY_MS)throw new Error('This page requires a longer crawl delay than this read supports.');
 if(delay)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,delay);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('The page read timed out.'));},{once:true});});
 const response=await fetcher(url,options);
 if(response.status!==200){await response.body?.cancel();throw new Error('The public course page could not be read.');}
 const type=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
 if(!['text/html','text/plain'].includes(type)){await response.body?.cancel();throw new Error('Only public HTML or plain-text course pages can be read.');}
 const body=await readBounded(response,MAX_BYTES),text=publicDeadlineText(body,type);
 if(!text)throw new Error('The public course page contains no readable text.');
 return {url,checkedAt:Date.now(),candidates:parsePublicDeadlineEvidence(text)};
}
