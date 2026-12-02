export type StudentPublicEventProvider='eventbrite'|'luma';
export type StudentPublicEventUrl={url:URL;provider:StudentPublicEventProvider;id:string};

const eventbriteHosts=new Set(['www.eventbrite.co.uk','eventbrite.co.uk','www.eventbrite.com','eventbrite.com']);
const eventbritePath=/^\/e\/[A-Za-z0-9][A-Za-z0-9-]{0,240}-tickets-(\d+)\/?$/;
const lumaHosts=new Set(['luma.com','lu.ma']);
const lumaPath=/^\/([A-Za-z0-9][A-Za-z0-9-]{0,79})\/?$/;

/** Classify only supported public event URLs; normalize legacy lu.ma links without fetching a redirect. */
export function studentPublicEventUrl(input:unknown):StudentPublicEventUrl|null{
 if(typeof input!=='string'||input.length>2048||/[\u0000-\u0020\u007f?#]/u.test(input))return null;
 if(input.includes('\\'))return null;
 const rawPathMatch=/^https:\/\/[^/?#]+(\/[^?#]*)?/i.exec(input);
 if(!rawPathMatch)return null;
 for(const segment of (rawPathMatch[1]??'/').split('/')){
  try{const decoded=decodeURIComponent(segment);if(decoded==='.'||decoded==='..')return null;}catch{return null;}
 }
 let parsed:URL;
 try{parsed=new URL(input);}catch{return null;}
 if(parsed.protocol!=='https:'||parsed.username||parsed.password||(parsed.port&&parsed.port!=='443')||parsed.search||parsed.hash)return null;
 const host=parsed.hostname.toLowerCase();
 if(eventbriteHosts.has(host)){
  const match=eventbritePath.exec(parsed.pathname);
  if(!match)return null;
  return {url:parsed,provider:'eventbrite',id:match[1]};
 }
 if(lumaHosts.has(host)){
  const match=lumaPath.exec(parsed.pathname);
  if(!match)return null;
  const slug=match[1];
  return {url:new URL(`https://luma.com/${slug}`),provider:'luma',id:slug};
 }
 return null;
}
