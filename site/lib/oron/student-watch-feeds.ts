import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {observeSlcNews,readStudentSlcNews,slcCoverage,slcUrl,studentNewsLabel,type StudentNewsChange} from './student-loans-news';
import {readYouTubeAtom} from './youtube-atom';
import {isYouTubeFeedId,youtubeChannelUrl,youtubeFeedFromUrl,type YouTubeFeedId} from './youtube-uploads';

import {observeStudentTube,type TubeObservation} from './student-tube-status';
import {exactTubeLine,tubeApiUrl} from './tube-lines';

export type StudentFeedSource='slc-news'|'youtube-uploads'|'tfl-line';
type Upload={kind:'Uploaded';id:string;url:string;title:string;published:number};
export type StudentFeedChange=StudentNewsChange|Upload|TubeObservation;
export const studentFeedCoverage:Record<StudentFeedSource,string>={
 'slc-news':slcCoverage,
 'tfl-line':'Powered by TfL Open Data. Current status for the selected Tube line. Alerts report a change in service status. Station departures and platform conditions are outside this watch. Changes between scheduled checks can be missed.',
 'youtube-uploads':'Recent public uploads in this exact channel’s official YouTube feed. Alerts show the original upload date and video link. Edited titles are ignored. Videos removed, indexed late or outside the feed window can be missed.',
};
export const studentFeedNames:Record<StudentFeedSource,string>={'slc-news':'Student Loans Company news','youtube-uploads':'YouTube channel uploads','tfl-line':'Tube line status'};

export function studentChannelId(input:unknown):YouTubeFeedId|null {
 if(typeof input!=='string'||input.length>200)return null;
 const value=input.trim(),id='youtube:'+value;
 if(isYouTubeFeedId(id))return id;
 if(!/^https:\/\/(?:www\.)?youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}\/?$/.test(value))return null;
 return youtubeFeedFromUrl(value);
}
export function studentFeedUrl(source:unknown,input:unknown):string|null {
 if(source==='tfl-line'){const line=exactTubeLine(input);return line?tubeApiUrl(line):null;}
 if(source==='slc-news')return input===undefined||input===slcUrl?slcUrl:null;
 if(source!=='youtube-uploads')return null;
 const id=studentChannelId(input);return id?youtubeChannelUrl(id):null;
}
export function studentFeedLabel(item:StudentFeedChange) {
 if(item.kind==='Observed')return item.title+' · Observed '+new Date(item.observed).toISOString().slice(0,16).replace('T',' ')+' UTC';
 if(item.kind!=='Uploaded')return studentNewsLabel(item);
 // Keep creator-supplied URLs and Telegram mentions out of notification text.
 const title=/https?:\/\/|www\.|(?:^|\s)@[a-z\d_]+|\b[a-z\d-]+\.[a-z]{2,}(?:\/|\b)/i.test(item.title)?'YouTube video':item.title;
 return 'Uploaded '+new Date(item.published).toISOString().slice(0,16).replace('T',' ')+' UTC · '+title;
}
export async function observeStudentFeed(scope:string,source:StudentFeedSource,url:string,raw:string|null,now:number):Promise<{baseline:string;changes:StudentFeedChange[];latest?:StudentFeedChange[]}>{
 if(source==='tfl-line')return observeStudentTube(scope,url,raw,now);
 if(source==='slc-news')return observeSlcNews(raw,await readStudentSlcNews(scope,now),now);
 const id=studentChannelId(url);
 if(!id||youtubeChannelUrl(id)!==url)throw new Error('Invalid YouTube channel.');
 const lock='provider:publisher',lease=await claimMonitorFetch(lock,Date.now(),60_000);
 if(!lease)throw new Error('The publisher is busy.');
 try{
  if(!await reserveMonitorRead('publisher',Date.now(),scope))throw new Error('The publisher read budget is busy.');
  const snapshot=await readYouTubeAtom(id,fetch);
  const previous:{asOf:number;seen:string[]}=raw?JSON.parse(raw):{asOf:now,seen:[]};
  const seen=new Set(previous.seen),changes:Upload[]=[];
  for(const video of snapshot.items){
   const published=Date.parse(video.publishedAt!);
   if(raw && !seen.has(video.id) && published>previous.asOf && published<=now)
    changes.push({kind:'Uploaded',id:video.id,url:video.url,title:video.title,published});
   seen.delete(video.id);seen.add(video.id);
  }
  changes.sort((a,b)=>b.published-a.published);
  return {baseline:JSON.stringify({asOf:Math.max(now,previous.asOf),seen:[...seen].slice(-200)}),changes};
 }finally{await releaseMonitorFetch(lock,lease);}
}
