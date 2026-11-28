import { readBounded } from './public-page-watch';
import { parseXml, type XmlNode, type PublisherFeedSnapshot } from './publisher-feed';
import { uploadFingerprint, youtubeChannelUrl, type YouTubeFeedId } from './youtube-uploads';

const ATOM='http://www.w3.org/2005/Atom';
const YOUTUBE='http://www.youtube.com/xml/schemas/2015';
const invalid=()=>new Error('YouTube returned an unverified public channel feed.');
const children=(node:XmlNode, name:string)=>node.children.filter(child=>child.name===name);
function single(nodes:XmlNode[]) {
  if(nodes.length!==1) throw invalid();
  return nodes[0];
}
function field(node:XmlNode, name:string, max=160) {
  const child=single(children(node,name));
  if(child.children.length || !child.text.trim() || child.text.length>max) throw invalid();
  return child.text.trim();
}
function alternate(node:XmlNode) {
  return single(children(node,'link').filter(link=>link.attributes.rel==='alternate')).attributes.href;
}
function stamp(node:XmlNode, name:string) {
  const value=field(node,name,40);
  const parts=/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  const time=Date.parse(value);
  if(!parts||!Number.isFinite(time)||new Date(parts[1]+'T00:00:00Z').toISOString().slice(0,10)!==parts[1]) throw invalid();
  return time;
}

// Only the namespace layout published by YouTube is supported. Rebinding a prefix
// or hiding an Atom entry behind another namespace must never produce an empty baseline.
function verifyNamespaces(node:XmlNode, prefixes:Set<string>, depth=0) {
  if(node.name==='feed' && depth!==0 || node.name==='entry' && depth!==1) throw invalid();
  for(const name of [node.name,...Object.keys(node.attributes)]) {
    if(name==='xmlns'||name.startsWith('xmlns:')) { if(depth!==0) throw invalid(); continue; }
    const parts=name.split(':');
    if(parts.length>2 || parts.some(part=>!part) || (parts.length===2 && !prefixes.has(parts[0]))) throw invalid();
  }
  if(node.name.includes(':') && ['feed','entry','id','title','link','published','updated','author','uri','videoId','channelId'].includes(node.name.split(':').pop()!)
      && !['yt:channelId','yt:videoId','media:title'].includes(node.name)) throw invalid();
  for(const child of node.children) verifyNamespaces(child,prefixes,depth+1);
}

export async function readYouTubeAtom(feedId:YouTubeFeedId, fetcher:typeof fetch):Promise<PublisherFeedSnapshot> {
  const feedUrl=youtubeChannelUrl(feedId), channel=feedId.slice(8);
  const response=await fetcher('https://www.youtube.com/feeds/videos.xml?channel_id='+channel,{
    headers:{Accept:'application/atom+xml, application/xml, text/xml'},redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(15_000),
  });
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('YouTube feed returned a redirect.');}
  if(!response.ok || !/^(?:application\/(?:atom\+xml|xml)|text\/xml)(?:\s*;|$)/i.test(response.headers.get('Content-Type')||'')) {
    await response.body?.cancel();
    throw new Error('YouTube could not verify the channel feed (HTTP '+response.status+').');
  }
  const xml=await readBounded(response,300_000);
  if(xml.includes('\uFFFD')) throw invalid();
  const root=parseXml(xml);
  if(root.name!=='feed' || root.attributes.xmlns!==ATOM || root.attributes['xmlns:yt']!==YOUTUBE) throw invalid();
  const prefixes=new Set(['xml',...Object.keys(root.attributes).filter(k=>k.startsWith('xmlns:')&&root.attributes[k]).map(k=>k.slice(6))]);
  verifyNamespaces(root,prefixes);
  // The public feed currently omits "UC" in its feed-level ID. Entries and
  // the canonical channel link carry the complete channel ID.
  const rootChannel=field(root,'yt:channelId');
  if(![channel,channel.slice(2)].includes(rootChannel)||field(root,'id')!=='yt:channel:'+rootChannel||alternate(root)!==feedUrl) throw invalid();
  const entries=children(root,'entry'), checkedAt=Date.now();
  if(entries.length>50) throw invalid();
  const seen=new Set<string>(), items=[];
  for(const entry of entries) {
    const video=field(entry,'yt:videoId');
    const url='https://www.youtube.com/watch?v='+video, link=alternate(entry);
    if(!/^[A-Za-z0-9_-]{11}$/.test(video) || seen.has(video) || field(entry,'id')!=='yt:video:'+video
        || field(entry,'yt:channelId')!==channel || field(single(children(entry,'author')),'uri')!==feedUrl
        || (link!==url && link!=='https://www.youtube.com/shorts/'+video)) throw invalid();
    seen.add(video);
    const title=field(entry,'title',240);
    if(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(title)) throw invalid();
    const published=stamp(entry,'published');
    stamp(entry,'updated');
    if(published>checkedAt) continue;
    items.push({id:await uploadFingerprint(video),title,url,summary:'',publishedAt:new Date(published).toISOString(),updatedAt:null,publisher:'YouTube'});
  }
  return {feedId,feedUrl,feedTitle:'YouTube uploads · '+channel,items,checkedAt,
    coverage:'Recent public uploads listed in the official channel Atom feed. Rapid upload bursts, removed videos and gaps between checks can leave some uploads unseen.'};
}
