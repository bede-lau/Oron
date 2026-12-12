"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentWatchReview,StudentWatchView,WatchScheduleReview} from '@/lib/oron/student-public-watch';
import {request} from './oron-shared';
import {exactTubeLine,tubeLines,watchInterval} from '@/lib/oron/tube-lines';
import StudentVortexReminder from './student-vortex-reminder';

const path='/api/student-workspace/watches';
const techCrunchFeedUrl='https://techcrunch.com/feed/';
const oglUrl='https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
type RetailMerchant='swish'|'hoopsfix';
const clothingSizes=['S','M','L','XL','XXL'] as const;
type ReviewDetails=Omit<StudentWatchReview,'channel'>;
type Source=NonNullable<StudentWatchReview['source']>|'page';
type YouTubeVideoProof=NonNullable<StudentWatchReview['youtubeVideo']>;
const reviewNames:Record<Source,string>={'public-topic':'Review topic watch','vortex-concerts':'Review concert watch','hope-anchor-concerts':'Review Hope & Anchor watch','sec-filings':'Review filing watch',page:'Review public page watch','retail-price':'Review price watch','wordpress-posts':'Review blog watch','techcrunch-news':'Review TechCrunch news watch','govuk-apprenticeships':'Review GOV.UK apprenticeship news watch','google-news':'Review Google News watch','slc-news':'Review news watch','youtube-uploads':'Review channel watch','tfl-line':'Review Tube watch','premier-league-results':'Review Premier League results watch','premier-league-fixtures':'Review Premier League fixtures watch','lemmy-community':'Review Lemmy.World community watch'};
const filingIssuers={
 AAPL:{name:'Apple (AAPL)',cik:'0000320193'},
 MSFT:{name:'Microsoft (MSFT)',cik:'0000789019'},
} as const;
function filingWatchName(url:string){
 const issuer=Object.values(filingIssuers).find(item=>url==='https://www.sec.gov/edgar/browse/?CIK='+item.cik+'&owner=exclude');
 return issuer?issuer.name+' SEC filings':'SEC filings';
}
const venueSource=(source:Source|undefined)=>source==='vortex-concerts'||source==='hope-anchor-concerts';
function venueWatchName(phrase?:string,source:Source='vortex-concerts'){return (source==='hope-anchor-concerts'?'Hope & Anchor (Islington)':'Vortex Jazz Club')+' · '+(phrase?'Title contains “'+phrase+'”':'All new listings');}
function venueRowName(row:StudentWatchView){const name=row.source==='hope-anchor-concerts'?'Hope & Anchor (Islington)':'Vortex Jazz Club';return row.status==='revoked'?'Revoked '+name+' watch':venueWatchName(row.phrase,row.source);}
function verifiesChannel(source:Source){return source==='sec-filings'||venueSource(source)||source==='public-topic';}
const topicName=(row:StudentWatchView)=>row.query||'Public topic watch';
function wordpressBlogName(value:ReviewDetails|StudentWatchView){return value.blog?.title||(value.url==='https://terrytao.wordpress.com/'?'What’s new by Terence Tao':'WordPress.com blog');}
function retailerFromUrl(value:string):RetailMerchant|null{
 try{const url=new URL(value);if(url.protocol!=='https:')return null;if(url.hostname==='hoopsfix.store')return 'hoopsfix';if(url.hostname==='swishbasketball.co.uk')return 'swish';}catch{}
 return null;
}
function retailMerchant(value:ReviewDetails|StudentWatchView):RetailMerchant{return value.terms?.merchant==='hoopsfix'||retailerFromUrl(value.url)==='hoopsfix'?'hoopsfix':'swish';}
function retailSize(value:ReviewDetails|StudentWatchView){return retailMerchant(value)==='hoopsfix'?'size '+value.terms?.size:'UK '+value.terms?.size;}
function retailIdentity(value:ReviewDetails|StudentWatchView){return retailMerchant(value)==='hoopsfix'?'Same Hoopsfix product: '+value.terms?.title+' · size '+value.terms?.size:'Same SwiSh variant: '+value.terms?.title+' · UK size '+value.terms?.size;}
function retailWatchName(value:ReviewDetails|StudentWatchView){return (retailMerchant(value)==='hoopsfix'?'Hoopsfix':'SwiSh')+' · '+value.terms?.title+' · '+retailSize(value)+' · target £'+((value.terms?.targetPence??0)/100).toFixed(2)+' GBP';}
function hoopsfixSizeFromUrl(value:string):string{
 try{const size=new URL(value).searchParams.get('attribute_pa_size');return size&&clothingSizes.includes(size.toUpperCase() as typeof clothingSizes[number])?size.toUpperCase():'';}catch{return '';}
}
function googleNewsName(value:{query?:string}){return value.query?'Google News (UK) · '+value.query:'Google News (UK)';}
function youtubeVideoProof(value:ReviewDetails):YouTubeVideoProof|null{
 const proof=value.youtubeVideo;
 if(!proof||typeof proof!=='object'||typeof proof.url!=='string'||typeof proof.channelUrl!=='string'||typeof proof.channelName!=='string'||!proof.channelName.trim()||typeof proof.title!=='string'||!proof.title.trim()||!Number.isFinite(proof.checkedAt))return null;
 try{
  const video=new URL(proof.url),channel=new URL(proof.channelUrl);
  if(video.origin!=='https://www.youtube.com'||video.pathname!=='/watch'||!/^[-\w]{11}$/.test(video.searchParams.get('v')||'')||[...video.searchParams.keys()].some(key=>key!=='v')||video.hash||
   channel.origin!=='https://www.youtube.com'||!/^\/channel\/UC[A-Za-z0-9_-]{22}$/.test(channel.pathname)||channel.search||channel.hash)return null;
 }catch{return null;}
 return proof;
}
type FootballBinding={id:number;name:string;season:number};
type FootballFinal={kind:'FootballFinal';id:string;url:string;title:string;playedAt:number;home:string;away:string;homeGoals:number;awayGoals:number;correction?:boolean};
type FootballFixture={kind:'FootballFixture';id:string;url:string;title:string;round:number;kickoffAt:number;home:string;away:string;change?:'added'|'updated';previous?:{round:number;kickoffAt:number;home:string;away:string}};
type FootballWatchValue={football?:FootballBinding};
const footballOf=(value:unknown)=>{
 const football=(value as FootballWatchValue|null)?.football;
 return football&&Number.isInteger(football.id)&&typeof football.name==='string'&&football.name.trim()&&Number.isInteger(football.season)?football:null;
};
const isFootballFinal=(value:unknown):value is FootballFinal=>{
 const item=value as Partial<FootballFinal>|null;
 return !!item&&item.kind==='FootballFinal'&&typeof item.id==='string'&&typeof item.url==='string'&&typeof item.title==='string'&&
  typeof item.playedAt==='number'&&Number.isFinite(item.playedAt)&&typeof item.home==='string'&&typeof item.away==='string'&&
  Number.isInteger(item.homeGoals)&&Number.isInteger(item.awayGoals)&&(item.correction===undefined||typeof item.correction==='boolean');
};
const isFootballFixture=(value:unknown):value is FootballFixture=>{
 const item=value as Partial<FootballFixture>|null,previous=item?.previous;
 return !!item&&item.kind==='FootballFixture'&&typeof item.id==='string'&&typeof item.url==='string'&&typeof item.title==='string'&&
  typeof item.round==='number'&&Number.isInteger(item.round)&&item.round>0&&typeof item.kickoffAt==='number'&&Number.isFinite(item.kickoffAt)&&typeof item.home==='string'&&typeof item.away==='string'&&
  (item.change===undefined||item.change==='added'||item.change==='updated')&&
  (previous===undefined||!!previous&&typeof previous==='object'&&typeof previous.round==='number'&&Number.isInteger(previous.round)&&previous.round>0&&typeof previous.kickoffAt==='number'&&Number.isFinite(previous.kickoffAt)&&typeof previous.home==='string'&&typeof previous.away==='string')&&
  (item.change==='updated'?previous!==undefined:previous===undefined);
};
const footballFixtures=(value:{source?:Source})=>value.source==='premier-league-fixtures';
const footballSource=(value:Source|undefined)=>value==='premier-league-results'||value==='premier-league-fixtures';
function footballName(value:ReviewDetails|StudentWatchView){return footballOf(value)?.name||(footballFixtures(value)?'Premier League fixtures':'Premier League results');}
function footballSeason(value:ReviewDetails|StudentWatchView){const football=footballOf(value);return football?'Season '+football.season+'/'+String(football.season+1).slice(-2):null;}
function deleteWatchName(value:DeleteWatch){
 if(value.source==='public-topic')return value.query||'Public topic watch';
 if(venueSource(value.source))return venueWatchName(value.phrase,value.source);
 if(value.source==='wordpress-posts')return 'WordPress.com blog';
 if(value.source==='techcrunch-news')return 'TechCrunch news';
 if(value.source==='lemmy-community')return value.lemmy?.title||'Lemmy.World community';
 if(value.source==='google-news')return googleNewsName(value);
 if(footballSource(value.source))return footballOf(value)?.name||(value.source==='premier-league-fixtures'?'Premier League fixtures':'Premier League results');
 if(value.source==='slc-news')return 'Student Loans Company news';
 if(value.source==='govuk-apprenticeships')return 'GOV.UK apprenticeship news';
 if(value.source==='youtube-uploads')return 'YouTube channel uploads';
 if(value.source==='tfl-line')return tubeName(value.url);
 return value.url||'Saved watch';
}
function newsSourceName(item:unknown){
 const value=item&&typeof item==='object'?(item as {sourceName?:unknown}).sourceName:null;
 return typeof value==='string'&&value.trim()?value:null;
}
const filedDay=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'});
const publishedDay=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'});
const footballDay=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'Europe/London'});
const footballKickoff=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/London'});
const tubeName=(url:string)=>tubeLines[exactTubeLine(url)!]+' line status';
const watchTimeText=(date:Date)=>date.toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
function watchTime(timestamp:number){
 const date=new Date(timestamp);
 return <time dateTime={date.toISOString()}>{watchTimeText(date)}</time>;
}
const articleId=(id:string)=>'student-watch-'+id;
const post=<T,>(input:object)=>request<T>(path,{method:'POST',body:JSON.stringify(input)});
type ManualRequest={id:string;version:string;requestId:string};
type ManualResult={kind:'checked'|'unavailable'|'checking'|'interrupted'|'cooldown';watch:StudentWatchView;retryAt:number|null};
type TopicSourceResult={title:string;url:string;watchable:boolean};
type TopicSourceResponse={results:TopicSourceResult[];checkedAt:string;partial:boolean};
type WatchList={watches:StudentWatchView[];topicWatches?:true};
type PremierLeagueTeam={id:number;name:string};
type PremierLeagueTeams={season:number;teams:PremierLeagueTeam[];checkedAt:number};
function isPremierLeagueTeams(value:unknown):value is PremierLeagueTeams{
 const roster=value as Partial<PremierLeagueTeams>|null;
 return !!roster&&Number.isInteger(roster.season)&&typeof roster.checkedAt==='number'&&Number.isFinite(roster.checkedAt)&&Array.isArray(roster.teams)&&
  roster.teams.length>0&&roster.teams.every(team=>team&&Number.isInteger(team.id)&&typeof team.name==='string'&&team.name.trim())&&
  new Set(roster.teams.map(team=>team.id)).size===roster.teams.length;
}
type DeleteWatch={id:string;url:string;source?:Source;query?:string;phrase?:string;football?:FootballBinding;lemmy?:StudentWatchView['lemmy'];hours:number;telegram:boolean;status:string};
type DeleteReview={token:string;watch:DeleteWatch;expires:number};
type PendingDelete={review:DeleteReview;version:string};
function isDeleteReview(value:unknown,row:StudentWatchView):value is DeleteReview{
 if(!value||typeof value!=='object')return false;
 const review=value as Partial<DeleteReview>,watch=review.watch;
 return typeof review.token==='string'&&review.token.length>0&&typeof review.expires==='number'&&Number.isFinite(review.expires)&&
  !!watch&&typeof watch==='object'&&watch.id===row.id&&typeof watch.url==='string'&&typeof watch.hours==='number'&&
  typeof watch.telegram==='boolean'&&typeof watch.status==='string'&&
  (watch.source===undefined||typeof watch.source==='string')&&(watch.query===undefined||typeof watch.query==='string')&&(watch.phrase===undefined||typeof watch.phrase==='string')&&
  (watch.lemmy===undefined||(Number.isInteger(watch.lemmy.id)&&typeof watch.lemmy.title==='string'&&!!watch.lemmy.title.trim()))&&
  (watch.football===undefined||footballOf({football:watch.football})!==null);
}
const sourceSearchPath='/api/student-workspace/watch-sources';
const premierLeagueTeamsPath='/api/student-workspace/premier-league-teams';
function publicSearchUrl(value:string){try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;}catch{return null;}}
function ManualSourceCheck({row,disabled,onUpdate}:{row:StudentWatchView;disabled:boolean;onUpdate:(before:string,row:StudentWatchView)=>void}){
 const [waiting,setWaiting]=useState<ManualRequest|null>(null),[running,setRunning]=useState(false),[feedback,setFeedback]=useState('');
 const active=useRef(false);
 const saved=row.manualCheck;
 const retry=waiting&&waiting.id===row.id&&waiting.version===row.version&&waiting.requestId!==saved?.requestId?waiting:null;
 async function check(){
  if(active.current)return;
  const attempt=retry??{id:row.id,version:row.version,requestId:crypto.randomUUID()};
  active.current=true;setRunning(true);setFeedback('');
  try{
   const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'checkNow',...attempt})});
   if(!response.ok){
    if(response.status<500){
     const body=await response.json().catch(()=>({})) as {error?:string};
     setWaiting(null);setFeedback(body.error??'The watch changed. Refresh its saved status.');return;
    }
    throw new Error('Check unacknowledged');
   }
   const result=await response.json() as ManualResult;
   if(result.watch.id!==attempt.id)throw new Error('Watch changed');
   onUpdate(attempt.version,result.watch);
   if(result.kind==='cooldown'){
    setWaiting(null);setFeedback(result.retryAt===null?'The source check is temporarily unavailable.':'Another source check is available '+watchTimeText(new Date(result.retryAt))+'.');return;
   }
   if(result.watch.manualCheck?.requestId!==attempt.requestId){
    setWaiting(null);setFeedback('Another check is already in progress. Refresh the saved status.');return;
   }
   setWaiting(null);setFeedback('');
  }catch{
   // A lost response can follow a completed read. Reconcile this exact attempt before offering a safe replay.
   try{
    const current=(await request<{watches:StudentWatchView[]}>(path)).watches.find(item=>item.id===attempt.id);
    if(!current){setWaiting(null);setFeedback('This watch is unavailable. Refresh the saved status.');return;}
    onUpdate(attempt.version,current);
    if(current.manualCheck?.requestId===attempt.requestId){setWaiting(null);setFeedback('');return;}
    if(current.version!==attempt.version||current.status!=='active'){setWaiting(null);setFeedback('This request could not be confirmed. The saved watch changed.');return;}
   }catch{/* The exact request can still be retried after connectivity returns. */}
   setWaiting(attempt);setFeedback('This source check could not be confirmed. Retry the same request or refresh the saved status.');
  }finally{active.current=false;setRunning(false);}
 }
 return <div className="space-y-2">
  {row.status==='active'&&<><Button type="button" variant="outline" disabled={disabled||running} aria-describedby={row.id+'-manual-help'} onClick={()=>void check()}>{running?'Checking source…':retry?'Retry same source check':'Check source now'}</Button>
   <p id={row.id+'-manual-help'}>Read this source now and keep your scheduled check. Any Telegram alert waits for the scheduler and respects your quiet hours.</p></>}
  <div aria-live="polite" aria-atomic="true">
   {running&&<p>Checking this source…</p>}
   {saved&&<p>Last manual request {watchTime(saved.requestedAt)} · {saved.outcome}{saved.completedAt!=null&&<> · Finished {watchTime(saved.completedAt)}</>}</p>}
   {feedback&&<p>{feedback}</p>}
  </div>
 </div>;
}
function ScheduleEditor({row,onSaved}:{row:StudentWatchView;onSaved:(row:StudentWatchView)=>void}){
 const [open,setOpen]=useState(false),[hours,setHours]=useState(row.hours),[date,setDate]=useState(row.end?.date??'');
 const priceWatch=row.source==='retail-price'&&Number.isSafeInteger(row.terms?.targetPence);
 const [zone,setZone]=useState(row.end?.zone??'Europe/London'),[target,setTarget]=useState(row.terms?.targetPence==null?'':(row.terms.targetPence/100).toFixed(2));
 const [review,setReview]=useState<WatchScheduleReview|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function submit(){
  if(busy)return;setBusy(true);setError('');
  try{
   if(review)onSaved(await post<StudentWatchView>({operation:'confirmSchedule',confirmed:true,token:review.token}));
   else setReview(await post<WatchScheduleReview>({operation:'reviewSchedule',id:row.id,version:row.version,hours,...(priceWatch?{target}:{}),...(date?{endDate:date,endZone:zone}:{})}));
  }catch(e){setError(e instanceof Error?e.message:'Could not change the watch schedule.');}finally{setBusy(false);}
 }
 function endLabel(end?:StudentWatchView['end']){return end?end.date+' in '+end.zone:'No end date';}
 if(!open)return <Button type="button" variant="outline" onClick={()=>setOpen(true)}>{priceWatch?'Change price target':'Change watch schedule'}</Button>;
 return <form className="grid gap-2" aria-label={priceWatch?'Change watch settings':'Change watch schedule'} onSubmit={e=>{e.preventDefault();void submit();}}>
  {review?<><h3>{priceWatch?'Review watch settings':'Review schedule change'}</h3>{venueSource(row.source)&&<p>{venueRowName(row)}</p>}<p>{row.source==='public-topic'?topicName(row):review.url} · {row.telegram?'Your linked private Telegram and workspace':'Workspace only'}</p>
   {priceWatch&&review.before.targetPence!=null&&review.after.targetPence!=null&&review.before.targetPence!==review.after.targetPence&&<><p>{retailIdentity(row)}. Item price excludes delivery.</p><p>Current target: at or below £{(review.before.targetPence/100).toFixed(2)} GBP</p><p>New target: at or below £{(review.after.targetPence/100).toFixed(2)} GBP</p><p>Price history stays with this watch. Alerts need a future verified in-stock price crossing the new target.</p><p>Any alert waiting under the old target will be cleared.</p></>}
   <p>Currently every {watchInterval(review.before.hours)} · {endLabel(review.before.end)}{review.before.end&&<> · stops at {new Date(review.before.end.at).toISOString()}</>}</p>
   <p>Change to every {watchInterval(review.after.hours)} · {endLabel(review.after.end)}</p>
   {review.after.end&&<p>Checks and alerts stop at <time dateTime={new Date(review.after.end.at).toISOString()}>{new Date(review.after.end.at).toISOString()}</time>.</p>}
   {row.pending&&review.after.end&&row.pending.releaseAt>=review.after.end.at&&<p>The current delivery window opens after the proposed end. The waiting alert would expire.</p>}
   {review.status==='paused'?<p>This watch stays paused until you resume it.</p>:review.nextAt!==null?<p>{review.status==='snoozed'?'Snooze ends':'Next source check due'} {watchTime(review.nextAt)}. The new frequency follows the next successful check.</p>:<p>The watch ends before the next scheduled check.</p>}
  </>:<><label>New check frequency<select value={hours} onChange={e=>setHours(Number(e.target.value))}>{(row.source==='tfl-line'?[5/60,0.25,1]:[1,6,24]).map(n=><option key={n} value={n}>Every {watchInterval(n)}</option>)}</select></label>
   <label>New end date (optional)<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
   {date&&<label>New end date time zone<input required value={zone} onChange={e=>setZone(e.target.value)}/></label>}
   {priceWatch&&<label>New target item price in GBP<input required type="number" min="0.01" max="99999.99" step="0.01" value={target} onChange={e=>setTarget(e.target.value)}/></label>}</>}
  <Button type="submit" disabled={busy}>{review?priceWatch?'Confirm watch settings':'Confirm schedule change':priceWatch?'Review watch settings':'Review schedule change'}</Button>
  <Button type="button" variant="outline" disabled={busy} onClick={()=>{setReview(null);setOpen(false);setError('');}}>{priceWatch?'Cancel watch settings':'Cancel schedule change'}</Button>
  {error&&<p role="alert">{error}</p>}
 </form>;
}
export function WatchReviewDetails({review,telegram}:{review:ReviewDetails;telegram:boolean}){
 const reviewedYouTubeVideo=youtubeVideoProof(review);
 return <>
  <h3>Review your watch</h3>{review.source==='public-topic'?<><p>Public topic</p><p>{review.query}</p><p>After confirmation, the search provider receives this topic on each check. Keep personal details out of the query.</p></>:review.source==='hope-anchor-concerts'?<><p>{venueWatchName(review.phrase,review.source)}</p><p>Official event listings: <a href={review.url} target="_blank" rel="noopener noreferrer">Hope &amp; Anchor, Islington</a></p></>:review.source==='retail-price'?<><p>{retailWatchName(review)}</p><p>Verified retailer URL: <a href={review.url} target="_blank" rel="noopener noreferrer">{review.url}</a></p></>:review.source==='govuk-apprenticeships'?<><p>GOV.UK apprenticeship news</p><p><a href={review.url} target="_blank" rel="noopener noreferrer">Open the official GOV.UK feed</a></p><p>Contains public sector information licensed under the <a href={oglUrl} target="_blank" rel="noopener noreferrer">Open Government Licence v3.0</a></p></>:review.source==='wordpress-posts'?<><p>{wordpressBlogName(review)}</p><p>Canonical blog URL: <a href={review.url} target="_blank" rel="noopener noreferrer">{review.url}</a></p></>:review.source==='techcrunch-news'?<><p>TechCrunch news</p><p>Official RSS feed: <a href={techCrunchFeedUrl} target="_blank" rel="noopener noreferrer">{techCrunchFeedUrl}</a></p></>:review.source==='lemmy-community'?<><p>{review.lemmy?.title??'Lemmy.World community'}</p><p>Community: <a href={review.url} target="_blank" rel="noopener noreferrer">{review.url}</a></p></>:review.source==='google-news'?<><p>{googleNewsName(review)}</p><p>UK English RSS: <a href={review.url} target="_blank" rel="noopener noreferrer">{review.url}</a></p></>:footballSource(review.source)?<><p>{footballName(review)} · {footballSeason(review)}</p><p>{review.source==='premier-league-fixtures'?'Upcoming fixtures and kickoff changes from the current and next matchweeks. OpenLigaDB is community-maintained; timing and coverage can be incomplete or delayed.':'Final scores from the current and previous matchweeks only.'} <a href={review.url} target="_blank" rel="noopener noreferrer">OpenLigaDB</a> · ODbL 1.0</p></>:<>{review.source&&<p>{venueSource(review.source)?venueWatchName(review.phrase,review.source):review.source==='sec-filings'?filingWatchName(review.url):review.source==='tfl-line'?tubeName(review.url):review.source==='slc-news'?'Student Loans Company news':'YouTube channel uploads'}</p>}<p>{review.source==='youtube-uploads'&&reviewedYouTubeVideo?null:review.url}</p></>}{review.source==='youtube-uploads'&&reviewedYouTubeVideo&&<div className="grid gap-1"><p>Selected public video: <a href={reviewedYouTubeVideo.url} target="_blank" rel="noopener noreferrer">{reviewedYouTubeVideo.title}</a></p><p>Verified channel: <a href={reviewedYouTubeVideo.channelUrl} target="_blank" rel="noopener noreferrer">{reviewedYouTubeVideo.channelName}</a></p><p>This watch checks future public uploads from this channel. Edited videos and changes to the selected video are outside this watch.</p></div>}<p>{review.coverage}</p>{review.source==='wordpress-posts'&&<p>Only this verified blog is monitored.</p>}<p>Every {watchInterval(review.hours)} · {telegram?'Your verified private chat ending in '+review.chatSuffix+' and workspace':'Workspace only'}</p>
   {review.end&&<p>Watch through {review.end.date} in {review.end.zone}. Checks and alerts stop at <time dateTime={new Date(review.end.at).toISOString()}>{new Date(review.end.at).toISOString()}</time>.</p>}
   <p>The first successful check sets a quiet baseline. Later changes appear here. Telegram groups changes detected during your quiet hours into one alert.</p>
 </>;
}

export default function StudentWatches({telegram=false,secFilings=false,studyGoals=false}:{telegram?:boolean;secFilings?:boolean;studyGoals?:boolean}){
 const [rows,setRows]=useState<StudentWatchView[]>([]),[url,setUrl]=useState(''),[hours,setHours]=useState(6),[notify,setNotify]=useState(false);
 const [endDate,setEndDate]=useState(''),[endZone,setEndZone]=useState('Europe/London');
 const [size,setSize]=useState(''),[target,setTarget]=useState(''),[retailer,setRetailer]=useState<RetailMerchant>('swish');
 const [source,setSource]=useState<Source>('page');
 const [phrase,setPhrase]=useState('');
 const [topicWatches,setTopicWatches]=useState(false),[watchTopic,setWatchTopic]=useState(''),[newsQuery,setNewsQuery]=useState('');
 const [premierLeagueTeams,setPremierLeagueTeams]=useState<PremierLeagueTeams|null>(null),[premierLeagueTeamId,setPremierLeagueTeamId]=useState('');
 const [premierLeagueBusy,setPremierLeagueBusy]=useState(false),[premierLeagueError,setPremierLeagueError]=useState('');
 const [linkedChannel,setLinkedChannel]=useState(false);
 const [topic,setTopic]=useState(''),[sourceResults,setSourceResults]=useState<TopicSourceResponse|null>(null);
 const [sourceSearchBusy,setSourceSearchBusy]=useState(false),[sourceSearchError,setSourceSearchError]=useState(''),[sourceSearchNotice,setSourceSearchNotice]=useState('');
 const sourceSearchSequence=useRef(0),sourceSearchController=useRef<AbortController|null>(null),publicPageUrlInput=useRef<HTMLInputElement|null>(null),watchTopicInput=useRef<HTMLInputElement|null>(null);
 const premierLeagueSequence=useRef(0),premierLeagueController=useRef<AbortController|null>(null);
 const canNotify=telegram&&(!verifiesChannel(source)||linkedChannel);
 useEffect(()=>{
  if(!verifiesChannel(source)||(source==='sec-filings'&&!secFilings)||!telegram)return;
  const controller=new AbortController();
  request<{status:string}>('/api/student-workspace/telegram',{signal:controller.signal})
   .then(channel=>{if(!controller.signal.aborted)setLinkedChannel(channel.status==='linked');})
   .catch(()=>{if(!controller.signal.aborted)setLinkedChannel(false);});
  return ()=>controller.abort();
 },[source,secFilings,telegram]);
 const [review,setReview]=useState<StudentWatchReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [notice,setNotice]=useState<{id:string;message:string;origin:Element|null}|null>(null);
 const [deleteReview,setDeleteReview]=useState<PendingDelete|null>(null);
 const listSequence=useRef(0),watchTitle=useRef<HTMLHeadingElement|null>(null);
 useEffect(()=>{
  if(notice&&(document.activeElement===document.body||document.activeElement===notice.origin))document.getElementById(articleId(notice.id))?.focus();
 },[notice]);
 const readWatchList=useCallback(async(signal?:AbortSignal)=>{
  const sequence=++listSequence.current;
  const result=await request<WatchList>(path,{signal});
  if(!signal?.aborted&&sequence===listSequence.current){
   setRows(result.watches);setTopicWatches(result.topicWatches===true);
   setDeleteReview(current=>current&&result.watches.some(row=>row.id===current.review.watch.id&&row.version===current.version)?current:null);
  }
  return result;
 },[]);
 useEffect(()=>{
  const controller=new AbortController();
  void readWatchList(controller.signal).catch(()=>{if(!controller.signal.aborted)setError('Could not load your watches.');});
  const saved=()=>{void readWatchList(controller.signal).catch(()=>{
   if(!controller.signal.aborted)setError('Could not refresh saved watches. Reload to see the latest list.');
  });};
  window.addEventListener('oron-student-watch-saved',saved);
  return ()=>{controller.abort();window.removeEventListener('oron-student-watch-saved',saved);};
 },[readWatchList]);
 async function act(fn:()=>Promise<void>){
  if(busy)return;
  setBusy(true);setError('');setNotice(null);try{await fn();}catch(e){setError(e instanceof Error?e.message:'Could not update your watch.');}finally{setBusy(false);}
 }
 const refresh=async()=>{await readWatchList();};
 const selectSource=(next:Source)=>{
  premierLeagueSequence.current++;premierLeagueController.current?.abort();premierLeagueController.current=null;
  setPremierLeagueTeams(null);setPremierLeagueTeamId('');setPremierLeagueBusy(false);setPremierLeagueError('');
  if(next!==source&&(verifiesChannel(next)||verifiesChannel(source))){setLinkedChannel(false);setNotify(false);}
  if(next==='tfl-line')setHours(0.25);else if(next==='premier-league-fixtures')setHours(6);else if(source==='tfl-line')setHours(1);
  if(next==='retail-price'&&source!=='retail-price'){setRetailer('swish');setSize('');setTarget('');}
  setSource(next);setUrl(next==='wordpress-posts'?'https://terrytao.wordpress.com/':next==='hope-anchor-concerts'?'https://hopeandanchor.info/':'');setPhrase('');setWatchTopic('');setNewsQuery('');
 };
 const updateRetailUrl=(value:string)=>{
  setUrl(value);const detected=retailerFromUrl(value);if(!detected)return;
  setRetailer(detected);setSize(detected==='hoopsfix'?hoopsfixSizeFromUrl(value):'');
 };
 const changeRetailer=(value:RetailMerchant)=>{setRetailer(value);setUrl('');setSize('');};
 const loadPremierLeagueTeams=async()=>{
  if(!footballSource(source)||premierLeagueBusy)return;
  premierLeagueController.current?.abort();const controller=new AbortController();premierLeagueController.current=controller;
  const sequence=++premierLeagueSequence.current;
  setPremierLeagueBusy(true);setPremierLeagueError('');setPremierLeagueTeams(null);setPremierLeagueTeamId('');
  try{
   const roster=await request<unknown>(premierLeagueTeamsPath,{signal:controller.signal});
   if(!isPremierLeagueTeams(roster))throw new Error('The Premier League team list was incomplete. Try again.');
   if(sequence===premierLeagueSequence.current&&!controller.signal.aborted)setPremierLeagueTeams(roster);
  }catch(error){
   if(sequence===premierLeagueSequence.current&&!controller.signal.aborted)setPremierLeagueError(error instanceof Error?error.message:'Could not load Premier League teams. Try again.');
  }finally{if(sequence===premierLeagueSequence.current){setPremierLeagueBusy(false);premierLeagueController.current=null;}}
 };
 const monitorSearchedTopic=()=>{
  if(!topicWatches||!topic.trim()||review||busy)return;
  selectSource('public-topic');setWatchTopic(topic.trim());setNotify(false);
  window.requestAnimationFrame(()=>watchTopicInput.current?.focus());
 };
 const editTopic=(value:string)=>{
  sourceSearchSequence.current++;sourceSearchController.current?.abort();sourceSearchController.current=null;
  setTopic(value);setSourceResults(null);setSourceSearchError('');setSourceSearchNotice('');setSourceSearchBusy(false);
 };
 const searchPublicSources=async()=>{
  const query=topic.trim();if(!query)return;
  sourceSearchController.current?.abort();const controller=new AbortController();sourceSearchController.current=controller;
  const sequence=++sourceSearchSequence.current;let timedOut=false;
  const timeout=window.setTimeout(()=>{timedOut=true;controller.abort();},30_000);
  setSourceSearchBusy(true);setSourceResults(null);setSourceSearchError('');setSourceSearchNotice('');
  try{
   const response=await fetch(sourceSearchPath,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query,consent:'search-public'}),signal:controller.signal});
   const value=await response.json().catch(()=>null) as TopicSourceResponse|null;
   if(!response.ok)throw new Error((value as unknown as {error?:string}|null)?.error||'Public source search is unavailable. Try again.');
   if(!value||!Array.isArray(value.results)||!value.results.every(item=>item&&typeof item.title==='string'&&typeof item.url==='string'&&typeof item.watchable==='boolean')||typeof value.checkedAt!=='string'||typeof value.partial!=='boolean')throw new Error('Public source search returned incomplete results. Try again.');
   if(sequence===sourceSearchSequence.current&&!controller.signal.aborted)setSourceResults(value);
  }catch(reason){
   if(sequence===sourceSearchSequence.current&&(timedOut||!controller.signal.aborted))setSourceSearchError(timedOut?'Public source search timed out. Try again.':reason instanceof Error?reason.message:'Public source search is unavailable. Try again.');
  }finally{
   window.clearTimeout(timeout);
   if(sequence===sourceSearchSequence.current){setSourceSearchBusy(false);sourceSearchController.current=null;}
  }
 };
 const handleUsePublicSearchResult=(result:TopicSourceResult)=>{
  if(review){setSourceSearchNotice('Finish or close your current watch review before selecting another page.');return;}
  if(!result.watchable||!publicSearchUrl(result.url))return;
  if(source==='tfl-line')setHours(1);
  setSource('page');setUrl(result.url);setPhrase('');setNotify(false);setSourceSearchNotice('Page URL filled. Review the watch details before confirming.');
  window.requestAnimationFrame(()=>publicPageUrlInput.current?.focus());
 };
 useEffect(()=>()=>{sourceSearchSequence.current++;sourceSearchController.current?.abort();},[]);
 useEffect(()=>()=>{premierLeagueSequence.current++;premierLeagueController.current?.abort();},[]);
 const change=(row:StudentWatchView,operation:string,hours?:number)=>act(async()=>{
  const origin=document.activeElement;
  const updated=await post<StudentWatchView>({operation,id:row.id,version:row.version,hours});
  setRows(current=>current.map(item=>item.id===updated.id?updated:item));
  const snoozeEnd=updated.nextAt;
  const messages:Record<string,string>={snooze:snoozeEnd===null?'Watch snoozed.':'Watch snoozed until '+watchTimeText(new Date(snoozeEnd))+'.',pause:'Watch paused.',resume:'Watch resumed. The next successful check sets a new baseline.',stop:'Watch stopped.'};
  setNotice({id:updated.id,message:messages[operation],origin});
 });
 const reviewDelete=async(row:StudentWatchView)=>act(async()=>{
  const response=await post<unknown>({operation:'reviewDelete',id:row.id,version:row.version});
  if(!isDeleteReview(response,row))throw new Error('The deletion review was incomplete. Refresh the saved watch before trying again.');
  setDeleteReview({review:response,version:row.version});
 });
 const cancelDelete=()=>setDeleteReview(null);
 const confirmDelete=async()=>{
  const pending=deleteReview;if(!pending||busy)return;
  const origin=document.activeElement,article=document.getElementById(articleId(pending.review.watch.id));
  const restoreFocus=origin===document.body||!!article?.contains(origin);const deleted=()=>{
   listSequence.current++;
   setRows(current=>current.filter(row=>row.id!==pending.review.watch.id));setDeleteReview(null);
   setNotice({id:pending.review.watch.id,message:'Watch deleted.',origin});
   if(restoreFocus)window.requestAnimationFrame(()=>watchTitle.current?.focus());
  };
  setBusy(true);setError('');setNotice(null);
  try{
   const result=await post<unknown>({operation:'confirmDelete',token:pending.review.token});
   if(!result||typeof result!=='object'||(result as {status?:unknown}).status!=='deleted'||(result as {id?:unknown}).id!==pending.review.watch.id)throw new Error('The deletion receipt was incomplete.');
   deleted();
  }catch{
   setDeleteReview(null);
   try{
    const current=await readWatchList();
    if(!current.watches.some(row=>row.id===pending.review.watch.id)){setNotice({id:pending.review.watch.id,message:'Watch deleted.',origin});if(restoreFocus)window.requestAnimationFrame(()=>watchTitle.current?.focus());}
    else setError('We could not confirm deletion. Your watch is still saved; review deletion again if you want to remove it.');
   }catch{setError('We could not confirm deletion. Refresh the saved watch status before trying again.');}
  }finally{setBusy(false);}
 };
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-watches-title">
  <h2 ref={watchTitle} id="student-watches-title" tabIndex={-1} className="text-lg font-semibold">Public page watches</h2>
  <p>Choose a source and how often Oron should check it.</p>
  <StudentVortexReminder enabled={studyGoals}/>
  <section aria-label="Find public sources" className="grid gap-2 rounded-md border p-3">
   <h3 className="font-medium">Find public sources</h3>
   <p>Your topic goes to the public search provider. Check dates, location and entry details on the linked page before you add a watch.</p>
   <form className="grid gap-2" onSubmit={event=>{event.preventDefault();void searchPublicSources();}}>
    <label>Topic to search <input type="search" autoComplete="off" maxLength={200} value={topic} onChange={event=>editTopic(event.target.value)}/></label>
    <Button type="submit" disabled={sourceSearchBusy||!topic.trim()}>{sourceSearchBusy?'Searching public sources…':'Search public sources'}</Button>
   </form>
    {sourceSearchBusy&&<p role="status">Searching public sources…</p>}
   {sourceSearchError&&<p role="alert">{sourceSearchError}</p>}
   {sourceSearchNotice&&<p role="status">{sourceSearchNotice}</p>}
    {review&&<p>Finish or close the current watch review before selecting a search result.</p>}
   {sourceResults&&<section aria-label="Public source search results" aria-live="polite">
    {topicWatches&&<Button type="button" variant="outline" disabled={busy||!!review} onClick={monitorSearchedTopic}>Watch this topic</Button>}
    <p>Checked <time dateTime={sourceResults.checkedAt}>{Number.isFinite(Date.parse(sourceResults.checkedAt))?new Date(sourceResults.checkedAt).toLocaleString():sourceResults.checkedAt}</time>. Search results are leads; check event details on the source page.</p>
    {sourceResults.partial&&<p>Search was partial. Some matching sources may be missing.</p>}
    {sourceResults.results.length===0?<p>No public sources were found for this topic. Try a broader topic.</p>:<ul className="space-y-2">{sourceResults.results.map((result,index)=>{
     const href=publicSearchUrl(result.url);
     return <li key={result.url+'-'+index} className="flex flex-wrap items-center gap-2">
      {href?<a href={href} target="_blank" rel="noopener noreferrer" className="underline">{result.title}</a>:<span>{result.title}</span>}
      {result.watchable&&href?<Button type="button" variant="outline" disabled={busy||!!review} onClick={()=>handleUsePublicSearchResult(result)}>Use this page</Button>:<span className="text-sm">Open-only result</span>}
     </li>;
    })}</ul>}
   </section>}
  </section>
  {error&&<p role="alert">{error}</p>}
  <p role="status" className="sr-only">{notice?.message}</p>
  {review?<section aria-label={reviewNames[review.source??'page']}>
   <WatchReviewDetails review={review} telegram={!!review.channel}/>
   <Button type="button" disabled={busy} onClick={()=>void act(async()=>{await post({operation:'confirm',token:review.token});if(review.source==='public-topic')setNotify(false);setReview(null);setUrl('');setPhrase('');setWatchTopic('');setNewsQuery('');setEndDate('');await refresh();})}>Confirm watch</Button>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>setReview(null)}>Edit watch review</Button>
  </section>:<form className="grid gap-2" onSubmit={e=>{e.preventDefault();const team=premierLeagueTeams?.teams.find(item=>String(item.id)===premierLeagueTeamId);const context=source==='public-topic'?{query:watchTopic.trim()}:source==='google-news'?{query:newsQuery.trim()}:venueSource(source)?{phrase:phrase.trim()}:footballSource(source)&&team?{teamId:team.id}:source==='slc-news'||source==='techcrunch-news'||source==='govuk-apprenticeships'?{}:{url};void act(async()=>setReview(await post<StudentWatchReview>({operation:'review',...(source==='page'?{}:{source}),...(source==='retail-price'?{size,target,region:'GB',currency:'GBP'}:{}),...context,hours,telegram:canNotify&&notify,...(endDate?{endDate,endZone}:{})})));}}>
   <label>Watch source<select value={source} onChange={e=>selectSource(e.target.value as Source)}><option value="page">Public page text</option>{(topicWatches||source==='public-topic')&&<option value="public-topic" disabled={!topicWatches}>Public topic</option>}<option value="vortex-concerts">Vortex Jazz Club concerts (London)</option><option value="hope-anchor-concerts">Hope &amp; Anchor concerts (Islington)</option>{secFilings&&<option value="sec-filings">SEC company filings</option>}<option value="retail-price">SwiSh or Hoopsfix UK product price</option><option value="slc-news">Student Loans Company news</option><option value="govuk-apprenticeships">GOV.UK apprenticeship news</option><option value="techcrunch-news">TechCrunch news</option><option value="lemmy-community">Lemmy.World technology</option><option value="google-news">Google News (UK)</option><option value="premier-league-results">Premier League results</option><option value="premier-league-fixtures">Premier League fixtures</option><option value="youtube-uploads">YouTube channel uploads</option><option value="wordpress-posts">WordPress.com blog posts</option><option value="tfl-line">TfL Tube line status</option></select></label>
   {source==='public-topic'&&<><label>Public topic to monitor<input ref={watchTopicInput} required minLength={3} maxLength={200} value={watchTopic} onChange={e=>setWatchTopic(e.target.value)} placeholder="Free pop-ups in London"/></label><p>Oron sends this public topic to the search provider at the selected interval. Use the public terms you want it to look for.</p></>}
   {source==='google-news'&&<><label>Google News search terms<input required type="search" autoComplete="off" minLength={3} maxLength={200} aria-describedby="google-news-watch-coverage" value={newsQuery} onChange={event=>setNewsQuery(event.target.value)} placeholder="London student concerts"/></label><p id="google-news-watch-coverage">These terms go to Google&apos;s UK English news index. Its coverage can lag or omit publishers; inspect each linked result before relying on it.</p></>}
  {venueSource(source)&&<>
    <label>Artist or title words (optional)<input value={phrase} maxLength={80} aria-describedby="vortex-watch-coverage" onChange={e=>setPhrase(e.target.value)}/></label>
    {source==='vortex-concerts'?<p id="vortex-watch-coverage">Watch new timed listings at Vortex Jazz Club, 11 Gillett Square, London. Enter consecutive words from the event title or leave this blank for all new listings. Calendar starts may be door times. Recurring and all-day events may be omitted.</p>:<p id="vortex-watch-coverage">Watch new timed listings at Hope &amp; Anchor in Islington. Enter consecutive words from the event title or leave this blank for all new listings.</p>}
   </>}
   {source==='sec-filings'&&<>
    <label>Filing issuer<select required value={url} onChange={e=>{setUrl(e.target.value);setNotify(false);}}>
     <option value="">Choose a company</option>{Object.entries(filingIssuers).map(([id,item])=><option key={id} value={id}>{item.name}</option>)}
    </select></label>
    <p>Watch new SEC Forms 8-K, 10-Q and 10-K, including amendments. Each update links to the filing and shows its filed date.</p>
   </>}
   {source==='retail-price'&&<>
    <label>Retailer<select value={retailer} onChange={e=>changeRetailer(e.target.value as RetailMerchant)}><option value="swish">SwiSh UK</option><option value="hoopsfix">Hoopsfix</option></select></label>
    <label>{retailer==='hoopsfix'?'Selected Hoopsfix product URL':'Selected SwiSh variant URL'}<input type="url" required value={url} onChange={e=>retailerFromUrl(e.target.value)?updateRetailUrl(e.target.value):setUrl(e.target.value)} placeholder={retailer==='hoopsfix'?'https://hoopsfix.store/product/…/?attribute_pa_size=xl':'https://swishbasketball.co.uk/products/…?variant=…'}/></label>
    {retailer==='hoopsfix'?<label>Hoopsfix clothing size<select required value={size} onChange={e=>setSize(e.target.value)}><option value="">Choose a size</option>{clothingSizes.map(value=><option key={value} value={value}>{value}</option>)}</select></label>:<label>UK shoe size<input required type="number" min="1" max="20.5" step="0.5" value={size} onChange={e=>setSize(e.target.value)}/></label>}
    <label>Target item price in GBP<input required type="number" min="0.01" max="99999.99" step="0.01" value={target} onChange={e=>setTarget(e.target.value)}/></label>
    <p>{retailer==='hoopsfix'?'Paste a Hoopsfix product link with its clothing size selected.':'Choose the size at SwiSh and paste its variant link.'} Oron checks the UK item price, excluding delivery.</p>
   </>}
   {source==='tfl-line'&&<label>Tube line<select aria-label="Tube line" required value={url} onChange={e=>setUrl(e.target.value)}><option value="">Choose a line</option>{Object.entries(tubeLines).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>}
   {source==='youtube-uploads'&&<><label>YouTube channel URL or ID<input required value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://www.youtube.com/channel/UC…"/></label><p>Or paste a public video link. Review identifies its channel; this watch follows future public uploads from that channel, not edits to the video.</p></>}
   {source==='wordpress-posts'&&<><label>Public WordPress.com blog homepage or feed URL<input required type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://NAME.wordpress.com/"/></label><p>Enter a public HTTPS homepage or feed on NAME.wordpress.com. Terence Tao’s blog is prefilled; replace the URL to choose another blog. Only this verified blog’s latest public posts are monitored.</p></>}
   {source==='techcrunch-news'&&<><p>Follow new headlines from TechCrunch’s official RSS feed.</p><p>Feed: <a href={techCrunchFeedUrl} target="_blank" rel="noopener noreferrer">{techCrunchFeedUrl}</a></p></>}
   {source==='lemmy-community'&&<><label>Public Lemmy.World community URL<input required type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://lemmy.world/c/technology"/></label><p>Enter one public Lemmy.World community URL. Oron checks the 20 most recent results and shows public local posts with links to Lemmy.World.</p></>}
   {footballSource(source)&&<section className="grid gap-2"><h3>Premier League team selection</h3><p>{source==='premier-league-fixtures'?'Choose one Premier League team. Oron shows upcoming provider fixtures and later kickoff changes; it does not report live play or confirm tickets, venues or broadcast times.':'Choose one Premier League team. Oron shows finished scores only; it does not report live play.'}</p>
    {!premierLeagueTeams&&<Button type="button" variant="outline" disabled={premierLeagueBusy} onClick={()=>void loadPremierLeagueTeams()}>{premierLeagueBusy?'Loading Premier League teams…':'Load Premier League teams'}</Button>}
    {premierLeagueBusy&&<p role="status">Loading Premier League teams…</p>}
    {premierLeagueError&&<p role="alert">{premierLeagueError}</p>}
    {premierLeagueTeams&&<><label>Premier League team<select required value={premierLeagueTeamId} onChange={event=>setPremierLeagueTeamId(event.target.value)}><option value="">Choose a team</option>{premierLeagueTeams.teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select></label><p>Season {premierLeagueTeams.season} roster checked {watchTime(premierLeagueTeams.checkedAt)}. Results are from OpenLigaDB · ODbL 1.0.</p></>}
   </section>}
   {source==='page'&&<><label>Public page URL<input ref={publicPageUrlInput} required type="url" value={url} onChange={e=>setUrl(e.target.value)}/></label>
    <p>Use a public HTTPS link without a query string at www.gov.uk, www.gov.scot, www.gov.wales or raw.githubusercontent.com.</p></>}
   <label>Check frequency<select aria-label="Check frequency" value={hours} onChange={e=>setHours(Number(e.target.value))}>{(source==='tfl-line'?[5/60,0.25,1]:source==='premier-league-fixtures'?[6,24]:[1,6,24]).map(n=><option key={n} value={n}>Every {watchInterval(n)}</option>)}</select></label>
   <label>Watch through (optional)<input type="date" value={endDate} onChange={e=>setEndDate(e.target.value)}/></label>
   {endDate&&<label>End date time zone<input required value={endZone} onChange={e=>setEndZone(e.target.value)} placeholder="Europe/London"/></label>}
   {venueSource(source)&&!canNotify&&<p>Concert updates appear in your workspace.</p>}
   {source==='sec-filings'&&!canNotify&&<p>Filing updates appear in your workspace.</p>}
   {canNotify&&<label><input type="checkbox" checked={notify} onChange={e=>setNotify(e.target.checked)}/> Alert my verified private Telegram when this watch changes</label>}
   <Button type="submit" disabled={busy||(source==='public-topic'&&!topicWatches)||(source==='google-news'&&!newsQuery.trim())||(footballSource(source)&&!premierLeagueTeams?.teams.some(item=>String(item.id)===premierLeagueTeamId))}>{reviewNames[source]}</Button>
  </form>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void act(refresh)}>Refresh watch status</Button>
  {rows.map(row=><article key={row.id} id={articleId(row.id)} tabIndex={-1} aria-label={row.source==='govuk-apprenticeships'?'GOV.UK apprenticeship news':row.source==='public-topic'?topicName(row):venueSource(row.source)?venueRowName(row):row.source==='wordpress-posts'&&row.blog?wordpressBlogName(row):row.source==='techcrunch-news'?'TechCrunch news':row.source==='lemmy-community'?row.lemmy?.title??'Lemmy.World community':row.source==='google-news'?googleNewsName(row):footballSource(row.source)?footballName(row):row.url}>
   {row.source==='public-topic'?<h3>{topicName(row)}</h3>:row.url?<a href={row.url} target="_blank" rel="noreferrer">{row.source==='govuk-apprenticeships'?'GOV.UK apprenticeship news':venueSource(row.source)?venueRowName(row):row.source==='sec-filings'?filingWatchName(row.url):row.source==='retail-price'&&row.terms?retailWatchName(row):row.source==='wordpress-posts'?wordpressBlogName(row):row.source==='techcrunch-news'?'TechCrunch news':row.source==='lemmy-community'?row.lemmy?.title??'Lemmy.World community':row.source==='google-news'?googleNewsName(row):row.source==='premier-league-results'?footballName(row):row.source==='tfl-line'?tubeName(row.url):row.source==='slc-news'?'Student Loans Company news':row.url}</a>:<h3>Unavailable watch</h3>}
   {row.source==='wordpress-posts'&&<p>Only public posts from this WordPress.com blog are monitored.</p>}
   {row.source==='techcrunch-news'&&<p>Official TechCrunch RSS feed: {techCrunchFeedUrl}</p>}
   {row.source==='lemmy-community'&&<p>Newest 20 public posts from this exact Lemmy.World community.</p>}
   {row.source==='google-news'&&<p>Google&apos;s UK English index may be incomplete or delayed.</p>}
   {row.source==='premier-league-results'&&<p>{footballSeason(row)} · final scores from the current and previous matchweeks only · OpenLigaDB · ODbL 1.0</p>}
   {row.source==='premier-league-fixtures'&&<p>{footballSeason(row)} · upcoming fixtures and kickoff changes from the current and next matchweeks · OpenLigaDB · ODbL 1.0 · community-maintained timing and coverage can be incomplete or delayed</p>}
   {(row.url||row.source==='public-topic')&&<p>{row.status} · every {watchInterval(row.hours)} · {row.telegram?'Private Telegram alerts':'Workspace only'}</p>}
   {row.end&&<p>Watch through {row.end.date} in {row.end.zone}. Cutoff <time dateTime={new Date(row.end.at).toISOString()}>{new Date(row.end.at).toISOString()}</time>.</p>}
   <p>{row.outcome}</p>
   {row.verifiedAt!=null&&<p>{row.source==='public-topic'?'Last search with cited matches':'Last verified read'} {watchTime(row.verifiedAt)}</p>}
   {row.failureAt!=null&&<p>Last failed read {watchTime(row.failureAt)}{row.failureReason?' · '+row.failureReason:''}{row.consecutiveFailures>0?' · consecutive failed checks: '+row.consecutiveFailures:''}</p>}
   {row.nextAt!=null&&(row.status==='snoozed'?<p>Snooze ends {watchTime(row.nextAt)}. The next successful check sets a fresh baseline. Changes during the snooze are skipped.</p>:row.checkingSince!=null?<p>Check started {watchTime(row.checkingSince)}. Retry eligible {watchTime(row.nextAt)} if interrupted.</p>:<p>Next source check due {watchTime(row.nextAt)}</p>)}
   {venueSource(row.source)&&row.status!=='revoked'&&row.verifiedAt!=null&&!row.news?.length&&<p>No new matching listing recorded since the baseline.</p>}
   {!!row.news?.length&&<ul aria-label={row.source==='govuk-apprenticeships'?'Latest GOV.UK apprenticeship announcements':row.source==='public-topic'?'Latest cited topic matches':row.source==='hope-anchor-concerts'?'New matching Hope & Anchor listings':row.source==='vortex-concerts'?'New matching Vortex listings':row.source==='sec-filings'?'Verified SEC filings':row.source==='retail-price'?'Last verified size and price':row.source==='tfl-line'?'Last verified Tube line status':row.source==='youtube-uploads'?'Latest verified uploads':row.source==='wordpress-posts'?'Latest verified blog posts':row.source==='techcrunch-news'?'Latest TechCrunch headlines':row.source==='lemmy-community'?'Latest Lemmy.World posts':row.source==='google-news'?'Latest Google News matches':row.source==='premier-league-results'?'Latest Premier League final scores':row.source==='premier-league-fixtures'?'Latest Premier League fixtures and kickoff changes':'Latest verified news changes'}>{row.news.map(item=>isFootballFixture(item)?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.home} v {item.away}</a> · {item.change==='updated'&&item.previous?<>Kickoff changed from <time dateTime={new Date(item.previous.kickoffAt).toISOString()}>{footballKickoff.format(new Date(item.previous.kickoffAt))}</time> to </>:item.change==='added'?'New fixture · ':'Upcoming fixture · '}<time dateTime={new Date(item.kickoffAt).toISOString()}>{footballKickoff.format(new Date(item.kickoffAt))} (London)</time> · OpenLigaDB</li>:isFootballFinal(item)?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.home} {item.homeGoals}–{item.awayGoals} {item.away}</a> · {item.correction?'Corrected final':'Final'} · Played <time dateTime={new Date(item.playedAt).toISOString()}>{footballDay.format(new Date(item.playedAt))}</time> · OpenLigaDB</li>:item.kind==='LemmyPost'?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · Published {watchTime(item.published)} · Lemmy.World</li>:item.kind==='Topic'?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · Found {watchTime(item.observed)}</li>:item.kind==='Listed'?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · {row.source==='hope-anchor-concerts'&&item.timeLabel==='doors'?'Doors':'Calendar start'} <time dateTime={item.listedStart.replace(' ','T')}>{item.listedStart}</time> (London)</li>:item.kind==='Filed'?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.issuer} Form {item.form}</a> · Filed <time dateTime={item.filedDate}>{filedDay.format(new Date(item.filedDate))}</time></li>:row.source==='govuk-apprenticeships'&&item.kind==='Posted'&&item.publisher==='govuk'?<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · Feed date <time dateTime={new Date(item.published).toISOString()}>{publishedDay.format(new Date(item.published))}</time> · GOV.UK</li>:<li key={item.id}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a> · {item.kind} {item.kind==='Posted'||item.kind==='Uploaded'||item.kind==='Observed'?new Date(item.kind==='Observed'?item.observed:item.published).toISOString().slice(0,16).replace('T',' ')+' UTC':new Date(item.kind==='Updated'?item.updated:item.published).toISOString().slice(0,10)}{row.source==='google-news'&&newsSourceName(item)&&<> · {newsSourceName(item)}</>}</li>)}</ul>}
   {row.source==='govuk-apprenticeships'&&<p>Contains public sector information licensed under the <a href={oglUrl} target="_blank" rel="noopener noreferrer">Open Government Licence v3.0</a></p>}
   {row.source==='tfl-line'&&<p>Powered by TfL Open Data · line-wide status</p>}
   {row.changedAt&&<p>Last change {new Date(row.changedAt).toLocaleString()} · {row.alert}</p>}
   {row.pending&&<p>{row.pending.count} {row.pending.count===1?'change':'changes'} waiting. {row.end&&row.pending.releaseAt>=row.end.at?'The current delivery window opens after this watch ends.':'Next delivery check '+new Date(row.pending.releaseAt).toLocaleString(undefined,{timeZone:row.pending.zone})+' ('+row.pending.zone+').'}</p>}
   {row.alertAt&&row.alertZone&&<p>Delivery attempt {new Date(row.alertAt).toLocaleString(undefined,{timeZone:row.alertZone})} ({row.alertZone}){row.deliveryReceipt&&row.deliveryReceipt.outcome!==row.alert?' · '+row.deliveryReceipt.outcome:''}</p>}
   {!!row.previousReceipts?.length&&<details><summary>Earlier delivery receipts</summary><ul>{row.previousReceipts.map((r,i)=><li key={i}>{watchTime(r.at)} · {r.outcome}</li>)}</ul></details>}
   {deleteReview?.review.watch.id===row.id&&<section className="grid gap-2 rounded-md border p-3" aria-label={'Confirm deletion for '+deleteWatchName(deleteReview.review.watch)}>
    <h4>Delete this watch?</h4>
    <p>{deleteWatchName(deleteReview.review.watch)}</p>
    {publicSearchUrl(deleteReview.review.watch.url)&&<p>Source: <a href={publicSearchUrl(deleteReview.review.watch.url)!} target="_blank" rel="noreferrer">{deleteReview.review.watch.url}</a></p>}
    <p>Deleting stops future checks and removes this saved watch.</p>
    {deleteReview.review.watch.telegram&&<p>A Telegram alert already delivered cannot be taken back.</p>}
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirmDelete()}>{busy?'Confirming deletion…':'Confirm delete watch'}</Button>
     <Button type="button" variant="outline" disabled={busy} onClick={cancelDelete}>Keep this watch</Button></div>
   </section>}
   {row.source!=='public-topic'&&(row.status==='active'||row.manualCheck)&&<ManualSourceCheck row={row} disabled={busy} onUpdate={(before,updated)=>setRows(current=>current.map(item=>{
    if(item.id!==updated.id)return item;
    if(item.version===before)return updated;
    if(item.status==='active'&&item.manualCheck?.state==='checking'&&item.manualCheck.requestId===updated.manualCheck?.requestId)return {...item,manualCheck:updated.manualCheck};
    return item;
   }))}/>}
   {['active','paused','snoozed'].includes(row.status)&&<ScheduleEditor key={row.version} row={row} onSaved={updated=>{
    setRows(current=>current.map(item=>item.id===updated.id?updated:item));setNotice({id:updated.id,message:row.source==='retail-price'&&row.terms?.targetPence!==updated.terms?.targetPence?'Price target updated.':'Watch schedule updated.',origin:document.activeElement});
   }}/>}
   {row.status==='active'&&<><Button type="button" variant="outline" disabled={busy} onClick={()=>void change(row,'snooze',24)}>Snooze for 24 hours</Button> <Button type="button" variant="outline" disabled={busy} onClick={()=>void change(row,'snooze',168)}>Snooze for 7 days</Button></>}
   {['active','snoozed'].includes(row.status)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(row,'pause')}>Pause watch</Button>}
   {['paused','snoozed'].includes(row.status)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(row,'resume')}>Resume with new baseline</Button>}
   {['active','paused','snoozed'].includes(row.status)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change(row,'stop')}>Stop watch</Button>}
   <Button type="button" variant="outline" disabled={busy||!!deleteReview} onClick={()=>void reviewDelete(row)}>Delete watch</Button>
  </article>)}
 </Card>;
}
