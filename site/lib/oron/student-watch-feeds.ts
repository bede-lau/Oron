import {observeConcerts,vortexCoverage,type ConcertListing} from './student-vortex-watch';
import {readVortex,vortexListing} from './vortex-events';
import {hopeAnchorCoverage,hopeAnchorListing,observeHopeAnchor} from './student-hope-anchor-watch';
import {secIssuerPage} from './sec-filings';
import {observeSecWatch,secWatchCoverage,secWatchIssuer,type StudentFilingNotice} from './student-sec-watch';
import {studentGrantCurrent,studentWatchEnabled,type StudentGrant} from './student-workspace';
import {claimMonitorFetch,releaseMonitorFetch,reserveMonitorRead} from './monitor-limits';
import {observeSlcNews,readStudentSlcNews,slcCoverage,slcUrl,studentNewsLabel,type StudentNewsChange} from './student-loans-news';
import {swishVariantUrl,type PriceTerms} from './retail-variants';
import {observeStudentPrice,priceCoverage} from './student-price-watch';
import {readWordPressPosts,wordPressFeedFromUrl,wordPressHome} from './wordpress-posts';
import {readYouTubeVideoChannel} from './youtube-video-channel';
import {readYouTubePushUploads,type YouTubePushReference} from './youtube-websub';
import {HttpError} from './auth';
import {runtime} from './store';
import {GOV_APPRENTICESHIPS_FEED,readGovApprenticeshipNews} from './gov-news';
import {isYouTubeFeedId,readYouTubeUploads,youtubeChannelUrl,youtubeFeedFromUrl,type YouTubeFeedId} from './youtube-uploads';
import {PUBLISHER_FEEDS,googleNewsFeedUrl,readGoogleNewsFeed,readPublisherFeed} from './publisher-feed';
import type {PremierLeagueFixture,PremierLeagueResult} from './student-premier-league';
import {observeStudentLemmy as observeLemmy,studentLemmyUrl,verifyStudentLemmy as verifyLemmy,type StudentLemmyBinding,type StudentLemmyPost} from './student-lemmy-watch';
export {studentLemmyUrl};
export type {StudentLemmyBinding};

import {observeStudentTube,type TubeObservation} from './student-tube-status';
import {exactTubeLine,tubeApiUrl} from './tube-lines';

export const studentBlogHome='https://terrytao.wordpress.com/';
export type StudentWordPressBinding={siteId:number;title:string};
const legacyStudentBlog:StudentWordPressBinding={siteId:817149,title:'What’s new by Terence Tao'};
export type StudentFeedSource='google-news'|'slc-news'|'youtube-uploads'|'tfl-line'|'wordpress-posts'|'techcrunch-news'|'govuk-apprenticeships'|'retail-price'|'sec-filings'|'vortex-concerts'|'hope-anchor-concerts'|'public-topic'|'premier-league-results'|'premier-league-fixtures'|'lemmy-community';
type Publication={kind:'Uploaded'|'Posted';id:string;url:string;title:string;published:number;publisher?:'techcrunch'|'google-news'|'govuk';sourceName?:string};
type TopicChange={kind:'Topic';id:string;url:string;title:string;observed:number};
export type StudentFeedChange=TopicChange|StudentNewsChange|Publication|TubeObservation|StudentFilingNotice|ConcertListing|PremierLeagueResult|PremierLeagueFixture|StudentLemmyPost;
export const studentFeedCoverage:Record<StudentFeedSource,string>={
 'public-topic':'Public indexed search results can be incomplete or delayed; the first qualifying search is a silent baseline.',
 'google-news':'Up to 50 recent Google News indexed results for this query; coverage may be incomplete or delayed. Your query is sent to Google. The first successful check sets a quiet baseline; links open the Google News result.',
 'premier-league-results':'Final Premier League scores for one selected team from the current and previous round. OpenLigaDB data is community-maintained and can be delayed. The first successful check sets a quiet baseline.',
 'premier-league-fixtures':'Upcoming Premier League fixtures and schedule changes for one club in the current and next matchweeks. OpenLigaDB is community-maintained, and fixture times can change or arrive late. The first successful check sets a quiet baseline.',
 'vortex-concerts':vortexCoverage,
 'hope-anchor-concerts':hopeAnchorCoverage,
 'sec-filings':secWatchCoverage,
 'slc-news':slcCoverage,
 'retail-price':priceCoverage,
 'wordpress-posts':'New public posts from the selected WordPress.com blog. Alerts include the original publication date and post link. Posts indexed late or outside the latest 20 can be missed.',
 'techcrunch-news':'New items in TechCrunch’s official RSS feed. Alerts include the original publication date and article link. Items indexed late or outside the latest 50 can be missed.',
 'govuk-apprenticeships':'New announcements in the official GOV.UK apprenticeships, traineeships and internships news feed. Includes the headline, GOV.UK link and feed date for up to 20 recent entries. Individual vacancies require a separate search. The first successful check sets a quiet baseline.',
 'tfl-line':'Powered by TfL Open Data. Current status for the selected Tube line. Alerts report a change in service status. Station departures and platform conditions are outside this watch. Changes between scheduled checks can be missed.',
 'youtube-uploads':'New public uploads from this exact YouTube channel. Alerts show the original upload date and video link. Title-only edits are ignored. YouTube can delay or miss updates.',
 'lemmy-community':'Checks the latest 20 posts returned for this community. Only public local posts are shown. Federated, removed, deleted, and NSFW posts are excluded.',
};
export const studentFeedNames:Record<StudentFeedSource,string>={'google-news':'Google News','public-topic':'Public topic search','premier-league-results':'Premier League results','premier-league-fixtures':'Premier League fixtures','vortex-concerts':'Vortex Jazz Club listings','hope-anchor-concerts':'Hope & Anchor listings','sec-filings':'SEC issuer filings','retail-price':'SwiSh UK price watch','wordpress-posts':'WordPress.com blog posts','techcrunch-news':'TechCrunch news','govuk-apprenticeships':'GOV.UK apprenticeship news','slc-news':'Student Loans Company news','youtube-uploads':'YouTube channel uploads','tfl-line':'Tube line status','lemmy-community':'Lemmy.World community'};
export const govApprenticeshipAttribution='GOV.UK · Contains public sector information licensed under the Open Government Licence v3.0 · https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';

export function studentChannelId(input:unknown):YouTubeFeedId|null {
 if(typeof input!=='string'||input.length>200)return null;
 const value=input.trim(),id='youtube:'+value;
 if(isYouTubeFeedId(id))return id;
 if(!/^https:\/\/(?:www\.)?youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}\/?$/.test(value))return null;
 return youtubeFeedFromUrl(value);
}
export function studentFeedUrl(source:unknown,input:unknown):string|null {
 if(source==='google-news'){if(typeof input!=='string')return null;try{return googleNewsFeedUrl(input);}catch{return null;}}
 if(source==='vortex-concerts')return input===undefined||input===vortexListing?vortexListing:null;
 if(source==='hope-anchor-concerts')return input===undefined||input===hopeAnchorListing?hopeAnchorListing:null;
 if(source==='sec-filings'){const issuer=secWatchIssuer(input);return issuer?secIssuerPage(issuer):null;}
 if(source==='retail-price')return swishVariantUrl(input);
 if(source==='wordpress-posts'){
  if(input===undefined)return studentBlogHome;
  const id=typeof input==='string'?wordPressFeedFromUrl(input):null;
  return id?wordPressHome(id):null;
 }
 if(source==='techcrunch-news')return input===undefined||input===PUBLISHER_FEEDS.techcrunch.feedUrl?PUBLISHER_FEEDS.techcrunch.feedUrl:null;
 if(source==='govuk-apprenticeships')return input===undefined||input===GOV_APPRENTICESHIPS_FEED?GOV_APPRENTICESHIPS_FEED:null;
 if(source==='tfl-line'){const line=exactTubeLine(input);return line?tubeApiUrl(line):null;}
 if(source==='slc-news')return input===undefined||input===slcUrl?slcUrl:null;
 if(source==='lemmy-community')return studentLemmyUrl(input);
 if(source!=='youtube-uploads')return null;
 const id=studentChannelId(input);return id?youtubeChannelUrl(id):null;
}
export function studentFeedLabel(item:StudentFeedChange) {
 if(item.kind==='FootballFinal')return (item.correction?'Corrected final':'Final')+' · '+item.home+' '+item.homeGoals+'–'+item.awayGoals+' '+item.away+' · '+new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'Europe/London'}).format(item.playedAt);
 if(item.kind==='FootballFixture'){
  const clock=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'});
  const pairing=item.home+' v '+item.away;
  const teams=/https?:\/\/|www\.|(?:^|\s)@[\w]+|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(pairing)?'Premier League match':pairing;
  const title=item.change==='updated'?'Fixture updated':item.change==='added'?'Fixture added':'Upcoming fixture';
  const previous=item.previous&&item.previous.kickoffAt!==item.kickoffAt?' · Was '+clock.format(item.previous.kickoffAt):'';
  return title+' · '+teams+' · '+clock.format(item.kickoffAt)+' London'+previous;
 }
 if(item.kind==='Topic')return 'Public search result · '+(/https?:\/\/|www\.|(?:^|\s)@[\w]+/i.test(item.title)?'Source':item.title);
 if(item.kind==='Listed'){
  const title=/https?:\/\/|www\.|(?:^|\s)@[\w]+|\b[a-z\d-]+\.[a-z]{2,}\b/i.test(item.title)?'Venue listing':item.title;
  return title+' · '+(item.timeLabel==='doors'?'Doors ':'Calendar start ')+item.listedStart+' (London)';
 }
 if(item.kind==='Filed')return item.issuer+' Form '+item.form+' · Filed '+item.filedDate;
 if(item.kind==='Observed')return item.title+' · Observed '+new Date(item.observed).toISOString().slice(0,16).replace('T',' ')+' UTC';
 if(item.kind==='LemmyPost'){
  const title=/https?:\/\/|www\.|(?:^|\s)@[a-z\d_]+|\b[a-z\d-]+\.[a-z]{2,}(?:\/|\b)/i.test(item.title)?'Community post':item.title;
  return 'Lemmy post · '+new Date(item.published).toISOString().slice(0,16).replace('T',' ')+' UTC · '+title;
 }
 if(item.kind==='Published'||item.kind==='Updated')return studentNewsLabel(item);
 if(item.kind==='Posted'&&item.publisher==='govuk'){
  const title=/https?:\/\/|www\.|(?:^|\s)@[a-z\d_]+|\b[a-z\d-]+\.[a-z]{2,}(?:\/|\b)/i.test(item.title)?'GOV.UK announcement':item.title;
  return 'Feed date '+new Date(item.published).toISOString().slice(0,16).replace('T',' ')+' UTC · '+title;
 }
 // Keep creator-supplied URLs and Telegram mentions out of notification text.
 const title=/https?:\/\/|www\.|(?:^|\s)@[a-z\d_]+|\b[a-z\d-]+\.[a-z]{2,}(?:\/|\b)/i.test(item.title)?(item.kind==='Posted'&&item.publisher==='techcrunch'?'Publisher post':item.kind==='Posted'&&item.publisher==='google-news'?'News headline':item.kind==='Posted'?'WordPress post':'YouTube video'):item.title;
 return (item.kind==='Posted'&&item.publisher==='google-news'?'Google News'+(item.sourceName?' · '+item.sourceName:'')+' · ':'')+item.kind+' '+new Date(item.published).toISOString().slice(0,16).replace('T',' ')+' UTC · '+title;
}
async function publisherRead<T>(grant:StudentGrant,read:(fetcher:typeof fetch)=>Promise<T>){
 const allowed=async()=>studentWatchEnabled(grant.actor)&&await studentGrantCurrent(grant);
 if(!await allowed())throw new Error('Student watch unavailable.');
 const lock='provider:publisher',lease=await claimMonitorFetch(lock,Date.now(),60_000);
 if(!lease)throw new Error('The publisher is busy.');
 try{
  const boundedRead:typeof fetch=async(input,init)=>{
   if(!await allowed())throw new Error('Student watch unavailable.');
   if(!await reserveMonitorRead('publisher',Date.now(),grant.scope))throw new Error('The publisher read budget is busy.');
   if(!await allowed())throw new Error('Student watch unavailable.');
   return fetch(input,init);
  };
  const value=await read(boundedRead);
  if(!await allowed())throw new Error('Student watch unavailable.');
  return value;
 }finally{await releaseMonitorFetch(lock,lease);}
}
export async function verifyStudentWordPress(grant:StudentGrant,url:string):Promise<StudentWordPressBinding>{
 const id=wordPressFeedFromUrl(url);
 if(!id||wordPressHome(id)!==url)throw new Error('Choose an exact WordPress.com blog home page.');
 const value=await publisherRead(grant,reader=>readWordPressPosts(id,reader,undefined,new URL(url).origin));
 return {siteId:value.siteId,title:value.feedTitle};
}
export async function verifyStudentYouTubeVideo(grant:StudentGrant,url:string){
 if(!studentWatchEnabled(grant.actor)||!await studentGrantCurrent(grant))throw new Error('Student watch unavailable.');
 const apiKey=runtime().YOUTUBE_DATA_API_KEY;
 if(!apiKey)throw new HttpError(503,'YouTube video-link watches need a connected YouTube Data API.');
 return publisherRead(grant,fetcher=>readYouTubeVideoChannel(url,{apiKey,fetcher}));
}
export async function verifyStudentLemmy(grant:StudentGrant,url:string):Promise<StudentLemmyBinding>{
 if(studentLemmyUrl(url)!==url)throw new Error('Choose one exact Lemmy.World community page.');
 return publisherRead(grant,reader=>verifyLemmy(url,reader));
}
export async function observeStudentFeed(grant:StudentGrant,source:StudentFeedSource,url:string,raw:string|null,now:number,terms?:PriceTerms,secBinding?:string,phrase?:string,blog?:StudentWordPressBinding,lemmy?:StudentLemmyBinding,youtubeApiOnly=false,youtubeMode?:'push'|'data-api',youtubeNotBefore?:number,youtubePushReference?:YouTubePushReference):Promise<{baseline:string;changes:StudentFeedChange[];latest?:StudentFeedChange[];listings?:ConcertListing[];suppressPending?:boolean}>{
 const scope=grant.scope;
 if(source==='sec-filings')return observeSecWatch(grant,url,raw,secBinding);
 if(source==='retail-price')return observeStudentPrice(scope,url,terms,raw,now);
 if(source==='tfl-line')return observeStudentTube(scope,url,raw,now);
 if(source==='slc-news')return observeSlcNews(raw,await readStudentSlcNews(scope,now),now);
 if(source==='hope-anchor-concerts'){
  if(url!==hopeAnchorListing)throw new Error('Invalid public venue address.');
  return publisherRead(grant,fetcher=>observeHopeAnchor(raw,now,phrase,fetcher));
 }
 if(source==='govuk-apprenticeships'){
  if(url!==GOV_APPRENTICESHIPS_FEED)throw new Error('Invalid public publisher address.');
  const snapshot=await publisherRead(grant,reader=>readGovApprenticeshipNews(reader));
  const previous:{asOf:number;seen:string[]}=raw?JSON.parse(raw):{asOf:now,seen:[]};
  const seen=new Set(previous.seen),changes:Publication[]=[];
  for(const item of snapshot.items){
   const published=Date.parse(item.updatedAt);
   if(published>now)continue;
   if(raw&&published>previous.asOf&&!seen.has(item.id))
    changes.push({kind:'Posted',publisher:'govuk',id:item.id,url:item.url,title:item.title,published});
   seen.delete(item.id);seen.add(item.id);
  }
  changes.sort((a,b)=>b.published-a.published);
  return {baseline:JSON.stringify({asOf:Math.max(now,previous.asOf),seen:[...seen].slice(-200)}),changes};
 }
 const wordpress=source==='wordpress-posts',techcrunch=source==='techcrunch-news',googleNews=source==='google-news',lemmySource=source==='lemmy-community',channel=studentChannelId(url),blogId=wordpress?wordPressFeedFromUrl(url):null;
 const googleQuery=googleNews?new URL(url).searchParams.get('q')??'':null;
 const binding=blog??(url===studentBlogHome?legacyStudentBlog:null);
 if(source==='vortex-concerts'?url!==vortexListing:wordpress?!blogId||!binding||wordPressHome(blogId)!==url:techcrunch?url!==PUBLISHER_FEEDS.techcrunch.feedUrl:googleNews?googleQuery===null||studentFeedUrl('google-news',googleQuery)!==url:lemmySource?!lemmy||studentFeedUrl('lemmy-community',url)!==url:!channel||youtubeChannelUrl(channel)!==url)throw new Error('Invalid public publisher address.');
 return publisherRead(grant,async boundedRead=>{
  if(source==='vortex-concerts')return observeConcerts(raw,await readVortex(boundedRead,now),phrase);
  if(lemmySource)return observeLemmy(lemmy!,url,raw,boundedRead,now);
  const youtubeKey=source==='youtube-uploads'?runtime().YOUTUBE_DATA_API_KEY:undefined;
  const resolvedYoutubeMode=source==='youtube-uploads'?(youtubeApiOnly?'data-api':youtubeMode??(youtubeKey?'data-api':'push')):undefined;
  if(source==='youtube-uploads'&&resolvedYoutubeMode==='data-api'&&!youtubeKey)throw new Error('The YouTube Data API connection is unavailable.');
  if(source==='youtube-uploads'&&resolvedYoutubeMode==='push'&&!youtubePushReference)throw new Error('A saved YouTube watch is required for the official push subscription.');
  const snapshot=wordpress
   ?await readWordPressPosts(blogId!,boundedRead,binding!.siteId,new URL(url).origin)
   :techcrunch
   ?await readPublisherFeed('techcrunch',boundedRead)
   :googleNews
   ?await readGoogleNewsFeed(googleQuery!,boundedRead)
   :resolvedYoutubeMode==='push'?await readYouTubePushUploads(channel!,now,youtubeNotBefore??0,youtubePushReference!,boundedRead)
   :await readYouTubeUploads(channel!,youtubeKey!,boundedRead);
  const previous:{asOf:number;seen:string[];urls?:string[]}=raw?JSON.parse(raw):{asOf:now,seen:[]};
  const seen=new Set(previous.seen),urls=new Set(techcrunch||googleNews?previous.urls??[]:[]),changes:Publication[]=[];
  for(const item of snapshot.items){
   const published=Date.parse(item.publishedAt!);
   if((raw||resolvedYoutubeMode==='push') && !seen.has(item.id) && (!(techcrunch||googleNews)||!urls.has(item.url)) && (resolvedYoutubeMode==='push'||published>previous.asOf) && published<=now)
    changes.push({kind:wordpress||techcrunch||googleNews?'Posted':'Uploaded',id:item.id,url:item.url,title:item.title,published,...(techcrunch?{publisher:'techcrunch' as const}:googleNews?{publisher:'google-news' as const,...(item.sourceName?{sourceName:item.sourceName}:{})}:{})});
   seen.delete(item.id);seen.add(item.id);
   if(techcrunch||googleNews){urls.delete(item.url);urls.add(item.url);}
  }
  changes.sort((a,b)=>b.published-a.published);
  return {baseline:JSON.stringify({asOf:Math.max(now,previous.asOf),seen:[...seen].slice(-200),...(techcrunch||googleNews?{urls:[...urls].slice(-200)}:{})}),changes};
 });
}
