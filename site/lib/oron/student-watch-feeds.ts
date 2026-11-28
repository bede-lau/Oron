import {observeConcerts,vortexCoverage,type ConcertListing} from './student-vortex-watch';
import {readVortex,vortexListing} from './vortex-events';
import {secIssuerPage} from './sec-filings';
import {observeSecWatch,secWatchCoverage,secWatchIssuer,type StudentFilingNotice} from './student-sec-watch';
import type {StudentGrant} from './student-workspace';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {observeSlcNews,readStudentSlcNews,slcCoverage,slcUrl,studentNewsLabel,type StudentNewsChange} from './student-loans-news';
import {swishVariantUrl,type PriceTerms} from './retail-variants';
import {observeStudentPrice,priceCoverage} from './student-price-watch';
import {readWordPressPosts} from './wordpress-posts';
import {readYouTubeAtom} from './youtube-atom';
import {isYouTubeFeedId,youtubeChannelUrl,youtubeFeedFromUrl,type YouTubeFeedId} from './youtube-uploads';

import {observeStudentTube,type TubeObservation} from './student-tube-status';
import {exactTubeLine,tubeApiUrl} from './tube-lines';

export const studentBlogHome='https://terrytao.wordpress.com/';
export type StudentFeedSource='slc-news'|'youtube-uploads'|'tfl-line'|'wordpress-posts'|'retail-price'|'sec-filings'|'vortex-concerts'|'public-topic';
type Publication={kind:'Uploaded'|'Posted';id:string;url:string;title:string;published:number};
type TopicChange={kind:'Topic';id:string;url:string;title:string;observed:number};
export type StudentFeedChange=TopicChange|StudentNewsChange|Publication|TubeObservation|StudentFilingNotice|ConcertListing;
export const studentFeedCoverage:Record<StudentFeedSource,string>={
 'public-topic':'Public indexed search results can be incomplete or delayed; the first qualifying search is a silent baseline.',
 'vortex-concerts':vortexCoverage,
 'sec-filings':secWatchCoverage,
 'slc-news':slcCoverage,
 'retail-price':priceCoverage,
 'wordpress-posts':'New public posts on Terence Tao’s mathematics blog What’s new. Each alert includes the original publication date and post link. Edits do not trigger alerts. Posts indexed late or outside the latest 20 can be missed.',
 'tfl-line':'Powered by TfL Open Data. Current status for the selected Tube line. Alerts report a change in service status. Station departures and platform conditions are outside this watch. Changes between scheduled checks can be missed.',
 'youtube-uploads':'Recent public uploads in this exact channel’s official YouTube feed. Alerts show the original upload date and video link. Edited titles are ignored. Videos removed, indexed late or outside the feed window can be missed.',
};
export const studentFeedNames:Record<StudentFeedSource,string>={'public-topic':'Public topic search','vortex-concerts':'Vortex Jazz Club listings','sec-filings':'SEC issuer filings','retail-price':'SwiSh UK price watch','wordpress-posts':'Terence Tao’s blog','slc-news':'Student Loans Company news','youtube-uploads':'YouTube channel uploads','tfl-line':'Tube line status'};

export function studentChannelId(input:unknown):YouTubeFeedId|null {
 if(typeof input!=='string'||input.length>200)return null;
 const value=input.trim(),id='youtube:'+value;
 if(isYouTubeFeedId(id))return id;
 if(!/^https:\/\/(?:www\.)?youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}\/?$/.test(value))return null;
 return youtubeFeedFromUrl(value);
}
export function studentFeedUrl(source:unknown,input:unknown):string|null {
 if(source==='vortex-concerts')return input===undefined||input===vortexListing?vortexListing:null;
 if(source==='sec-filings'){const issuer=secWatchIssuer(input);return issuer?secIssuerPage(issuer):null;}
 if(source==='retail-price')return swishVariantUrl(input);
 if(source==='wordpress-posts')return input===undefined||input===studentBlogHome||input===studentBlogHome.slice(0,-1)?studentBlogHome:null;
 if(source==='tfl-line'){const line=exactTubeLine(input);return line?tubeApiUrl(line):null;}
 if(source==='slc-news')return input===undefined||input===slcUrl?slcUrl:null;
 if(source!=='youtube-uploads')return null;
 const id=studentChannelId(input);return id?youtubeChannelUrl(id):null;
}
export function studentFeedLabel(item:StudentFeedChange) {
 if(item.kind==='Topic')return 'Public search result · '+(/https?:\/\/|www\.|(?:^|\s)@[\w]+/i.test(item.title)?'Source':item.title);
 if(item.kind==='Listed'){
  const title=/https?:\/\/|www\.|(?:^|\s)@[\w]+|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(item.title)?'Venue listing':item.title;
  return title+' · Calendar start '+item.listedStart+' (London)';
 }
 if(item.kind==='Filed')return item.issuer+' Form '+item.form+' · Filed '+item.filedDate;
 if(item.kind==='Observed')return item.title+' · Observed '+new Date(item.observed).toISOString().slice(0,16).replace('T',' ')+' UTC';
 if(item.kind==='Published'||item.kind==='Updated')return studentNewsLabel(item);
 // Keep creator-supplied URLs and Telegram mentions out of notification text.
 const title=/https?:\/\/|www\.|(?:^|\s)@[a-z\d_]+|\b[a-z\d-]+\.[a-z]{2,}(?:\/|\b)/i.test(item.title)?(item.kind==='Posted'?'WordPress post':'YouTube video'):item.title;
 return item.kind+' '+new Date(item.published).toISOString().slice(0,16).replace('T',' ')+' UTC · '+title;
}
export async function observeStudentFeed(grant:StudentGrant,source:StudentFeedSource,url:string,raw:string|null,now:number,terms?:PriceTerms,secBinding?:string,phrase?:string):Promise<{baseline:string;changes:StudentFeedChange[];latest?:StudentFeedChange[];listings?:ConcertListing[];suppressPending?:boolean}>{
 const scope=grant.scope;
 if(source==='sec-filings')return observeSecWatch(grant,url,raw,secBinding);
 if(source==='retail-price')return observeStudentPrice(scope,url,terms,raw,now);
 if(source==='tfl-line')return observeStudentTube(scope,url,raw,now);
 if(source==='slc-news')return observeSlcNews(raw,await readStudentSlcNews(scope,now),now);
 const blog=source==='wordpress-posts',channel=studentChannelId(url);
 if(source==='vortex-concerts'?url!==vortexListing:blog?url!==studentBlogHome:!channel||youtubeChannelUrl(channel)!==url)throw new Error('Invalid public publisher address.');
 const lock='provider:publisher',lease=await claimMonitorFetch(lock,Date.now(),60_000);
 if(!lease)throw new Error('The publisher is busy.');
 try{
  const boundedRead:typeof fetch=async(input,init)=>{
   if(!await reserveMonitorRead('publisher',Date.now(),scope))throw new Error('The publisher read budget is busy.');
   return fetch(input,init);
  };
  if(source==='vortex-concerts')return observeConcerts(raw,await readVortex(boundedRead,now),phrase);
  const snapshot=blog
   ?await readWordPressPosts('wpcom:terrytao',boundedRead,817149,new URL(studentBlogHome).origin)
   :await readYouTubeAtom(channel!,boundedRead);
  const previous:{asOf:number;seen:string[]}=raw?JSON.parse(raw):{asOf:now,seen:[]};
  const seen=new Set(previous.seen),changes:Publication[]=[];
  for(const item of snapshot.items){
   const published=Date.parse(item.publishedAt!);
   if(raw && !seen.has(item.id) && published>previous.asOf && published<=now)
    changes.push({kind:blog?'Posted':'Uploaded',id:item.id,url:item.url,title:item.title,published});
   seen.delete(item.id);seen.add(item.id);
  }
  changes.sort((a,b)=>b.published-a.published);
  return {baseline:JSON.stringify({asOf:Math.max(now,previous.asOf),seen:[...seen].slice(-200)}),changes};
 }finally{await releaseMonitorFetch(lock,lease);}
}
