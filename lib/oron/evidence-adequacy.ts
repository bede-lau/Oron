export type ConfigurationEvidence={urls:string[];identifiers:string[]};
/** Conservative structural gate. Generic blueprints never establish an event's configured model. */
export function configurationEvidence(question:string,pages:Array<{url:string;content:string;truncated:boolean}>):ConfigurationEvidence{
 const eventTask=/\b(?:event|hack(?:athon)?|buildathon|challenge|conference)\b/i.test(question);
 const urls:string[]=[],identifiers:string[]=[];
 for(const page of pages){
  let url:URL;try{url=new URL(page.url);}catch{continue;}
  const parts=url.pathname.split('/').filter(Boolean);
  if(!['github.com','raw.githubusercontent.com'].includes(url.hostname)||parts.length<4)continue;
  const repo=parts[1];
  if(!/(?:config|\.(?:ya?ml|toml|ini)\b)/i.test(parts.slice(2).join('/'))||page.truncated)continue;
  if(/\b(?:generic|blueprint|template|sample|tutorial|demo)\b/i.test(repo.replace(/[-_]/g,' ')))continue;
  if(eventTask&&!/\b(?:event|hack(?:athon)?|buildathon|challenge)\b/i.test((repo+' '+page.content.slice(0,700)).replace(/[-_]/g,' ')))continue;
  const assignments=[...page.content.matchAll(/\b((?:[A-Z][A-Z0-9_]*_)?MODEL(?:_[A-Z0-9_]+)?)["']?\s*[=:]\s*["']?([a-zA-Z0-9][a-zA-Z0-9_./-]{2,})/gi)].map(m=>({key:m[1].toUpperCase(),value:m[2]})).filter(item=>!['true','false','none','null','placeholder'].includes(item.value.toLowerCase())&&!item.value.startsWith('http'));
  const requested=/\bembed(?:ding|dings)?\b/i.test(question)?assignments.filter(item=>/EMBED/.test(item.key)):assignments.some(item=>/REASON/.test(item.key))?assignments.filter(item=>/REASON/.test(item.key)):assignments.filter(item=>!/EMBED/.test(item.key));
  const ids=requested.map(item=>item.value);
  if(!ids.length)continue;
  urls.push(url.href);identifiers.push(...ids);
 }
 return {urls:[...new Set(urls)],identifiers:[...new Set(identifiers)]};
}
export type RepositoryAssociation={repository:string;basisUrl:string;kind:'read_source_link'|'organizer_domain'};
/** Search ordering is not authority: spend the verification budget on the
 * associated project rather than a generic blueprint returned before it. */
export function selectAssociatedRepositories(citations:readonly {url:string}[],pages:Array<{url:string;content:string}>):string[]{
 const candidates=citations.map(c=>associateRepository(c.url,pages)).filter((item):item is RepositoryAssociation=>!!item);
 const name=(item:RepositoryAssociation)=>new URL(item.repository).pathname.split('/').at(-1)!.replace(/[-_]/g,' ');
 const generic=(item:RepositoryAssociation)=>/\b(?:generic|blueprint|template|sample|tutorial|demo)\b/i.test(name(item));
 const score=(item:RepositoryAssociation)=>Number(/\b(?:event|hack(?:athon)?|buildathon|challenge|builders?)\b/i.test(name(item)))*2+Number(item.kind==='organizer_domain');
 return [...new Set(candidates.filter(item=>!generic(item)).sort((a,b)=>score(b)-score(a)).map(item=>item.repository))].slice(0,1);
}
/** Discovery is a lead until it matches a repository already read or a read organizer's domain. */
export function associateRepository(value:string,pages:Array<{url:string;content:string}>):RepositoryAssociation|null{
 let candidate:URL;try{candidate=new URL(value);}catch{return null;}
 const parts=candidate.pathname.split('/').filter(Boolean);
 if(candidate.hostname!=='github.com'||parts.length<2||['topics','search','users','orgs'].includes(parts[0]))return null;
 const repository='https://github.com/'+parts.slice(0,2).join('/');
 const owner=parts[0].toLowerCase().replace(/[^a-z0-9]/g,'');
 for(const page of pages){
  if(!page.content.trim())continue;
  let source:URL;try{source=new URL(page.url);}catch{continue;}
  if(source.hostname==='github.com'&&source.pathname.split('/').filter(Boolean).slice(0,2).join('/')===parts.slice(0,2).join('/'))return {repository,basisUrl:source.href,kind:'read_source_link'};
  const domain=source.hostname.toLowerCase().split('.').slice(-2,-1)[0]?.replace(/[^a-z0-9]/g,'');
  if(domain&&domain.length>=4&&owner===domain&&source.hostname!=='github.com')return {repository,basisUrl:source.href,kind:'organizer_domain'};
 }
 return null;
}
