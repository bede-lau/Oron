const privateOrDeictic = /\b(?:i|me|my|mine|we|us|our|ours|you|your|yours|he|she|they|them|their|it|its|this|that|these|those|here|there|same|usual|previous|earlier|above|below|event|calendar|booking|meeting|dinner|lunch|restaurant|venue|location|address|branch|campus|office|attendee|participant|description|notes|draft|action|pending|consent|approval|private|personal|home|house|email|phone|password|secret|token|credential)\b/i;
const vagueDefiniteReference = /\b(?:the|that|this|same|usual|previous)\s+(?:building|property|office|restaurant|hotel|venue|place|address|location|branch|campus|home|house|meeting|event|draft|calendar|facilit(?:y|ies)|establishment(?:s)?|premises|site)\b(?!\s+(?:market|tax|law|code|insurance|management|development|rights|values|valuation|prices|industry|sector|investment|loop|horizon|sourcing)\b)/i;
const unsafePayload = /https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[\d ().-]{7,}\d)|\b\d{1,5}\s+(?:[\p{L}\p{N}.'-]+\s+){0,5}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|court|ct|way|close|crescent|place|pl|terrace|square|sq|highway|hwy)\b|\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b|\b(?:api[_ -]?key|bearer|sk-[A-Za-z0-9_-]{8,})\b/iu;
const stopWords = new Set(['a','i','an','am','as','at','be','by','do','go','he','if','is','it','me','my','no','of','ok','on','or','so','to','up','us','we','yes','about','after','also','before','being','between','could','does','from','have','into','just','more','most','much','what','when','where','which','while','with','would','your','the','and','for','are','was','were','who','how','why','did','has','had','can','will','not','than','then','that','this','there','their','they','them','its','you','she','her','his','him','our','out','over','under','near','around','online','internet','search','look','find','web','market','event']);
const cjkStopWords = new Set(['天气','天氣','天気','날씨','今天','明天','昨天','今日','明日','昨日','今天','什么','什麼','哪里','哪裡','怎样','怎樣','如何','时间','時間','现在','現在','时候','時候','上午','下午','晚上','历史','歷史','地址','哪里','哪裡']);

function words(value: string) {
 return (value.normalize('NFKC').toLocaleLowerCase().replace(/\p{Cf}/gu,'').match(/[\p{L}\p{N}]+/gu)||[]).filter(word=>!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)&&[...word].length>=3&&!stopWords.has(word));
}

function shortLatinTerms(value:string){
 return (value.normalize('NFKC').toLocaleLowerCase().replace(/\p{Cf}/gu,'').match(/[\p{L}\p{N}]+/gu)||[]).filter(word=>/^\p{Script=Latin}+$/u.test(word)&&[...word].length<=2&&!stopWords.has(word));
}

function separatedLatinOverlap(query:string,protectedValue:string){
 return words(protectedValue).filter(term=>/^\p{Script=Latin}+$/u.test(term)&&[...term].length<=48).some(term=>{
  const pattern=[...term].join('[\\p{P}\\p{Z}]*');
  const normalizedQuery=query.normalize('NFKC').replace(/\p{Cf}/gu,'');
  return new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`,'iu').test(normalizedQuery);
 });
}

function hasOverLimitCjk(value:string){
 const runs=value.normalize('NFKC').replace(/\p{Cf}/gu,'').match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)||[];
 let total=0;
 for(const run of runs){total+=[...run].length;if([...run].length>120||total>120)return true;}
 return false;
}

function cjkTerms(value:string){
 const terms=new Set<string>();
 const cjk='[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]';
 const normalized=value.normalize('NFKC').toLocaleLowerCase().replace(/\p{Cf}/gu,'').replace(new RegExp(`(?<=${cjk})[\\p{P}\\p{Z}]+(?=${cjk})`,'gu'),'');
 const runs=normalized.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)||[];
 for(const run of runs){
  const chars=[...run];
  for(let size=2;size<=chars.length;size++)for(let start=0;start+size<=chars.length;start++){
   const term=chars.slice(start,start+size).join('');
   if(!cjkStopWords.has(term))terms.add(term);
  }
 }
 return terms;
}

/** Removes only valid IANA timezone identifiers from free-form protected context. */
export function withoutIanaTimeZones(value: string) {
 return value.replace(/\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+)*\b|\bUTC\b/gu,zone=>{
  try{new Intl.DateTimeFormat('en',{timeZone:zone}).format();return ' ';}catch{return zone;}
 });
}

/** Limits the consent detour to search commands and standalone factual questions. */
export function independentPublicSearchCandidate(message: string) {
 const text=message.trim();
 return /^(?:(?:please|can you|could you|would you)\s+)*(?:search\b|look\s+up\b)/i.test(text)
  ||/^(?:what|who|when|where|why|how|which)\b/i.test(text)&&text.endsWith('?');
}

/** Returns only literal, self-contained public intent from the current turn. */
export function independentPublicSearchQuery(message: string, protectedText: string[] = []): string | null {
 const text=message.trim().normalize('NFKC').replace(/\p{Cf}/gu,'');
 if(!text||text.length>700||/[\r\n]/.test(text)||unsafePayload.test(text))return null;
 const explicit=/^(?:(?:please|can you|could you|would you)\s+)*(?:search\s+(?:the\s+)?(?:web|internet|online)\s+for|search\s+for|look\s+up)\s+(.+?)(?:\s+(?:online|on the web|on the internet))?[.!?]*$/i.exec(text);
 const query=(explicit?.[1]||(/^(?:what|who|when|where|why|how|which)\b/i.test(text)&&text.endsWith('?')?text:'' )).trim().replace(/[.!?]+$/,'').trim();
 const compoundSafeQuery=query.replace(/\b(?:event loop|event horizon|event sourcing|event planning trends?)\b/gi,' ');
 if(!query||query.length<5||query.length>500||hasOverLimitCjk(query)||privateOrDeictic.test(compoundSafeQuery)||vagueDefiniteReference.test(compoundSafeQuery)||unsafePayload.test(query))return null;
 if(!explicit&&!/^(?:what|who|when|where|why|how|which)\b/i.test(query))return null;
 if(!explicit&&/\bweather\b/i.test(query)&&! /\b(?:in|near|around)\s+[\p{L}][\p{L}\p{M} .'-]{1,50}/iu.test(text))return null;
 const queryWords=new Set(words(query)),queryShortLatin=new Set(shortLatinTerms(query)),queryCjk=cjkTerms(query);
 if(!queryWords.size&&!queryShortLatin.size&&!queryCjk.size)return null;
 for(const protectedValue of protectedText){
  if(typeof protectedValue!=='string'||!protectedValue.trim())continue;
  if(hasOverLimitCjk(protectedValue))return null;
  const privateWords=new Set(words(protectedValue)),privateShortLatin=new Set(shortLatinTerms(protectedValue)),privateCjk=cjkTerms(protectedValue);
  if([...queryWords].some(word=>privateWords.has(word))||[...queryShortLatin].some(word=>privateShortLatin.has(word))||[...queryCjk].some(term=>privateCjk.has(term))||separatedLatinOverlap(query,protectedValue))return null;
 }
 return query;
}
