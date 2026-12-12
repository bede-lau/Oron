const invalid={error:'Choose one check interval, like “every 6 hours”, and one destination. Add “and alert me on Telegram” for a private alert.'};
const start=/^(?:please )?(?:(?:can|could|would) (?:you|u) )?(?:please )?(?:watch|monitor|keep an eye on|track)\s+([\s\S]+)$/iu;
export const startsWatchRequest=(input:string)=>start.exec(input.trim().replace(/[ \t]+/g,' '));
const end=/ (?:through|until) (\d{4}-\d{2}-\d{2})(?: (UTC|[A-Za-z][A-Za-z0-9_+./-]*))?$/iu;
const delivery=/ (?:and )?(?:(?:alert|notify|ping) me (?:on |in )?|(?:send )?alerts? (?:to |on )|on )(?:my )?(telegram|here|workspace)$/iu;

// Normalize only structural words outside the requested source. Query text
// and URL case must survive unchanged for the reviewed source to be exact.
export function chatWatchRequest(text:string,zone:string){
 const match=startsWatchRequest(text);
 if(!match)return null;
 if(/[\r\n]/u.test(text.trim()))return invalid;
 let body=match[1].trim();
 if(/^(?:my |a |the )?(?:movie|film|show|workout|study time|sleep|calories|expenses|spending|budget|progress|habits?)\b/iu.test(body)&&!/https?:\/\/|\bevery\b/iu.test(body))return null;
 if(!/^https?:\/\/\S+$/iu.test(body))body=body.replace(/[.!?]$/u,'');
 let until='',destination='';
 for(let i=0;i<2;i++){
  const date=end.exec(body),channel=delivery.exec(body);
  if(date&&!until){until=' through '+date[1]+' '+(date[2]??zone);body=body.slice(0,date.index);}
  else if(channel&&!destination){destination=channel[1].toLowerCase();body=body.slice(0,channel.index);}
  else break;
 }
 if(/\b(?:through|until|telegram|alert me|notify me|ping me|send (?:me|it)|and (?:book|buy|send|order|post|share))\b/iu.test(body.replace(/https?:\/\/\S+/giu,'')))return invalid;
 body=body.replace(/(?: every (?:one |1 )?hour| hourly)$/iu,' every 1 hour')
  .replace(/(?: every (?:one )?day| daily)$/iu,' every 24 hours')
  .replace(/ every six hours$/iu,' every 6 hours');
 const interval=/ every (\d+) (?:hours?|minutes?)$/iu.exec(body);
 const source=interval?body.slice(0,interval.index):body;
 if(/\b(?:every|hourly|daily|weekly|monthly|each (?:day|hour|week))\b/iu.test(source.replace(/https?:\/\/\S+/giu,'')))return invalid;
 const discover=/\b(?:concerts?|gigs?|festivals?|pop[- ]ups?|student (?:discounts?|deals?|offers?)|scholarship (?:deadlines?|announcements?))\b/iu.test(source)
  && !/https?:\/\/|\b(?:news|hope (?:&|and) anchor|youtube|premier league|instagram|facebook|tiktok|public topic|x posts?|linkedin|vortex|when|under|below|cheaper|less than|only|if)\b|[£$€]/iu.test(source);
 const named=(discover?'public topic: '+source.replace(/^for /iu,''):source).replace(/^(?:the )?news (?:for|about|on) /iu,'Google News for ')
  .replace(/^google news (?:about|on) /iu,'Google News for ')
  .replace(/^(?:the )?public topic(?: of)?[: ]+|^for /iu,'public topic: ');
 if(/^(?:Google News for |public topic: )/iu.test(named)&&/https?:\/\/|[\r\n]/iu.test(named))return invalid;
 const cadence=interval?.[0]??(/^(?:google news for |public topic: |premier league (?:fixtures|results) for )/iu.test(named)?' every 6 hours':'');
 return {command:'watch '+named+cadence+until,telegram:destination==='telegram'};
}
