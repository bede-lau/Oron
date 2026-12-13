import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';
import {studentNotificationPolicy,studentQuietUntil} from './student-notification-preferences';
import {YouTubePushUnavailable,youtubePushCoverage,type YouTubePushReference} from './youtube-websub';
import {govApprenticeshipAttribution,observeStudentFeed,studentBlogHome,studentChannelId,studentFeedCoverage,studentFeedLabel,studentFeedNames,studentFeedUrl,verifyStudentLemmy,verifyStudentWordPress,verifyStudentYouTubeVideo,type StudentFeedChange,type StudentFeedSource,type StudentWordPressBinding} from './student-watch-feeds';
import {youtubeWatchVideoUrl} from './youtube-video-channel';
import {studentLemmyUrl,type StudentLemmyBinding} from './student-lemmy-watch';
import {concertFilterHash,concertPhrase,concertStillUpcoming,pendingConcerts,type ConcertListing} from './student-vortex-watch';
import {priceTarget} from './retail-variants';
import {premierLeagueTeam,observeStudentPremierLeague,observeStudentPremierLeagueFixtures,type PremierLeagueFixture} from './student-premier-league';
import {gbp,priceDescription,priceMerchantName,priceSizeMatches,reviewStudentPrice,verifiedPriceTerms,type PriceTerms} from './student-price-watch';
import {savedSecWatchPermission,secWatchChanged,secWatchPermission} from './student-sec-watch';
import {watchInterval} from './tube-lines';
import {HttpError} from './auth';
import {publicWatchUrl} from './public-page-watch';
import {readStudentPublicPage} from './public-watch-store';
import {db,get,keyGet,list,runtime,seal,unseal,type Data,type RecordItem} from './store';
import {studentGrantCurrent,studentMutationGuard,studentWatchActors,studentWatchGrantEnabled,studentWorkspace,studentWorkspaceScope,type StudentGrant} from './student-workspace';
import {sendStudentCheckin,studentDeliveryBinding,studentDeliveryGuard,type StudentDeliveryBinding} from './student-telegram';

const KIND='student-public-page-watch';
const DELETE_KIND='student-public-page-watch-delete-tombstone';
const deleteReviewMs=10*60_000;
const deleteTombstoneMs=15*60_000;
export const studentTopicWatchesEnabled=()=>runtime().STUDENT_TOPIC_WATCHES_ENABLED==='true';
const leaseMs=5*60_000;
type Transport={id:string;at:number;zone:string;status:'pending'|'sent'|'not-sent'|'uncertain';messageId?:number};
function inDelivery(row:RecordItem,now:number){
 return row.transport?.status==='pending'&&row.transport.at+leaseMs>now;
}
function receiptText(receipt:Transport){
 return receipt.status==='sent'?'Sent · Telegram message '+receipt.messageId:receipt.status==='not-sent'?'Not sent':'Uncertain';
}
export const studentWatchCoverage='Visible text at www.gov.uk, www.gov.scot, www.gov.wales or raw.githubusercontent.com. Public HTTPS links without query parameters only.';
type PendingChange={count:number;firstAt:number;lastAt:number;releaseAt:number;zone:string;policyVersion:string|null;news?:string;priceFailures?:number;concertFailures?:number;fixtureFailures?:number;blogFailures?:number;lemmyFailures?:number};
type WatchEnd={date:string;zone:string;at:number};
type ReceiptView={at:number;zone:string;outcome:string};
const beforeEndSql="(json_extract(data,'$.endAt') IS NULL OR json_extract(data,'$.endAt')>?)";
function safePublicQuery(value:unknown):value is string{return typeof value==='string'&&value.trim().length>=3&&value.trim().length<=200&&!/[\u0000-\u001f\u007f]/.test(value)&&!/(?:https?:\/\/|www\.|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b(?:api[-_ ]?key|password|secret|access[-_ ]?token)\s*[:=]\s*\S+|\bbearer\s+\S{8,}|\bsk-[a-z0-9_-]{8,})/i.test(value);}
function watchEnd(input:Data,now:number):WatchEnd|undefined{
 const {endDate:date,endZone:zone}=input;
 if(date===undefined&&zone===undefined)return;
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||addLocalDays(date,0)!==date||
    typeof zone!=='string'||!(zone==='UTC'||zone.includes('/'))||!validTimeZone(zone))throw new HttpError(400,'Choose a valid end date and named time zone.');
 const at=zonedTimeToUtc(addLocalDays(date,1),'00:00',zone);
 if(!Number.isFinite(at)||localDateTime(at-1,zone).date!==date||localDateTime(at,zone).date<=date)
  throw new HttpError(400,'The end of this date could not be resolved in that time zone.');
 if(at<=now)throw new HttpError(400,'Choose a watch end date that has not passed in its time zone.');
 return {date,zone,at};
}
const hasEnded=(row:RecordItem,at:number)=>row.endAt!=null&&row.endAt<=at;
type FootballTeam=Awaited<ReturnType<typeof premierLeagueTeam>>;
const premierLeagueRoster=(season:number)=>'https://api.openligadb.de/getavailableteams/pl/'+season;
function validFootballTeam(team:FootballTeam|undefined){
 return !!team&&Number.isSafeInteger(team.id)&&team.id>0&&Number.isSafeInteger(team.season)&&team.season>=2000&&team.season<=2100&&
  typeof team.name==='string'&&team.name.trim()===team.name&&team.name.length>=2&&team.name.length<=90&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(team.name);
}
type Settings={query?:string;phrase?:string;end?:WatchEnd;url:string;hours:number;channel:string|null;source?:StudentFeedSource;terms?:PriceTerms;blog?:StudentWordPressBinding;lemmy?:StudentLemmyBinding;football?:FootballTeam;youtubeApiOnly?:true;youtubeMode?:'push'|'data-api'};
type SavedSettings=Settings&{secBinding?:string};
type Proposal=SavedSettings&{id:string;generation:string|null;expires:number;via:string|null};
type Gate={sql:string;bindings:(string|number|null)[]};
type YouTubeVideoProof=Awaited<ReturnType<typeof verifyStudentYouTubeVideo>>;
export type StudentWatchReview=Settings&{token:string;coverage:string;chatSuffix:string|null;youtubeVideo?:YouTubeVideoProof};
function readFailureReason(error:unknown){
 const message=error instanceof Error?error.message:'';
 if(error instanceof YouTubePushUnavailable)return message;
 if(message==='No qualifying public search results')return 'No matching public results were found; the previous baseline was retained.';
 if(message==='Partial public search')return 'The public search was incomplete; the previous baseline was retained.';
 if(message==='The YouTube Data API connection is unavailable.')return message;
 const status=/^The public page could not be read \(HTTP ([1-5]\d{2})\)\.$/.exec(message);
 if(status)return 'The source returned HTTP '+status[1]+'.';
 const govStatus=/^The GOV\.UK news feed could not be read \(HTTP ([1-5]\d{2})\)\.$/.exec(message);
 if(govStatus)return 'GOV.UK returned HTTP '+govStatus[1]+'.';
 if(message==='GOV.UK does not allow this feed to be monitored.')return 'GOV.UK disallows monitoring this feed.';
 if(message==='GOV.UK monitoring rules could not be checked.')return 'The GOV.UK monitoring rules were unavailable.';
 if(message==='This site does not allow this page to be monitored.')return 'The publisher disallows monitoring this page.';
 if(message==='The site’s monitoring rules could not be checked.')return 'The publisher’s monitoring rules were unavailable.';
 if(message==='The public page is blocked by a verification challenge.')return 'The publisher requires browser verification.';
 if(message==='The Hope & Anchor event response is stale.'||message==='The Hope & Anchor event snapshot moved backwards.')return 'Hope & Anchor did not return a fresh event list.';
 if(message==='The Hope & Anchor event page is incomplete.')return 'Hope & Anchor returned an incomplete event list.';
 if(blogIdentityChanged(error))return 'WordPress.com no longer matches the reviewed publisher.';
 const lemmyStatus=/^Lemmy\.World could not read this public community \(HTTP ([1-5]\d{2})\)\.$/.exec(message);
 if(lemmyStatus)return 'Lemmy.World returned HTTP '+lemmyStatus[1]+'.';
 if(lemmyIdentityChanged(error))return 'Lemmy.World no longer matches the reviewed public community.';
 return 'The reader could not verify this source.';
}
function blogIdentityChanged(error:unknown){
 return error instanceof Error&&['The WordPress.com blog identity changed. Confirm a new watch.','The WordPress.com publisher address changed.'].includes(error.message);
}
function lemmyIdentityChanged(error:unknown){
 return error instanceof Error&&['The exact Lemmy.World public community could not be verified.','The Lemmy community title changed. Review the source again.','Lemmy returned a post from a different or non-public community.'].includes(error.message);
}
function verifiedLemmy(settings:Settings){
 if(settings.source!=='lemmy-community')return settings.lemmy===undefined;
 const binding=settings.lemmy;
 return !!binding&&Number.isSafeInteger(binding.id)&&binding.id>0&&typeof binding.title==='string'&&
  binding.title===binding.title.trim()&&binding.title.length>0&&binding.title.length<=140&&
  !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(binding.title)&&studentLemmyUrl(settings.url)===settings.url;
}
function verifiedBlog(settings:Settings){
 const blog=settings.blog;
 if(settings.source!=='wordpress-posts')return blog===undefined;
 return blog===undefined?settings.url===studentBlogHome:!!blog&&Number.isSafeInteger(blog.siteId)&&blog.siteId>0&&
  typeof blog.title==='string'&&blog.title.trim().length>0&&blog.title.length<=140&&!/[\u0000-\u001f\u007f]/u.test(blog.title);
}
type ManualReceipt={requestId:string;requestedAt:number;completedAt:number|null;state:'checking'|'checked'|'unavailable'|'interrupted';outcome:string};
type ManualClaim=ManualReceipt&{baseVersion:string};
const manualCooldown=60_000;
const checking=(row:RecordItem,now:number)=>row.checkingSince!=null&&row.checkingSince+leaseMs>now;
function manualReceipt(row:RecordItem,now:number):ManualReceipt|undefined{
 const m:ManualClaim|undefined=row.manual;
 if(!m)return;
 const interrupted=m.state==='checking'&&(row.status!=='active'||row.checkingSince!==m.requestedAt||!checking(row,now)||hasEnded(row,now));
 return {requestId:m.requestId,requestedAt:m.requestedAt,completedAt:m.completedAt,state:interrupted?'interrupted':m.state,outcome:interrupted?'Source check did not finish':m.outcome};
}
function manualEligibleAt(row:RecordItem,hours:number){
 const cooldown=row.manual?row.manual.requestedAt+manualCooldown:0;
 if(!row.consecutiveFailures||row.failureAt==null)return cooldown;
 const retry=row.manual?.state==='unavailable'&&row.manual.completedAt===row.failureAt?row.failureAt+Math.min(hours*60,15)*60000:row.nextAt;
 return Math.max(cooldown,retry??0);
}
type ReadHistory={failureReason:string|null;verifiedAt:number|null;failureAt:number|null;consecutiveFailures:number;checkingSince:number|null};
export type StudentWatchView=ReadHistory&{query?:string;manualCheck?:ManualReceipt;manualEligibleAt?:number;phrase?:string;deliveryReceipt?:ReceiptView;previousReceipts?:ReceiptView[];end?:WatchEnd;terms?:PriceTerms;blog?:StudentWordPressBinding;lemmy?:StudentLemmyBinding;football?:FootballTeam;source?:StudentFeedSource;news?:StudentFeedChange[];id:string;version:string;url:string;hours:number;telegram:boolean;status:string;outcome:string;checkedAt:number|null;changedAt:number|null;alert:string;nextAt:number|null;pending:Omit<PendingChange,'news'>|null;alertAt:number|null;alertZone:string|null};
const aad=(g:StudentGrant)=>g.scope+':public-watch';
const newsContext=(g:StudentGrant,id:string)=>aad(g)+id+':articles';
async function newsOf(g:StudentGrant,id:string,sealed?:string):Promise<StudentFeedChange[]>{
 return sealed?JSON.parse(await unseal(sealed,newsContext(g,id))):[];
}
const fixtureSource='premier-league-fixtures';
const hopeAnchorSource='hope-anchor-concerts';
const concertSource=(source:unknown):source is 'vortex-concerts'|typeof hopeAnchorSource=>source==='vortex-concerts'||source===hopeAnchorSource;
const hopeVenue='Hope (?:&|and) Anchor(?: in (?:Islington|London))?';
const concertNoun='(?:concerts?|gigs?|shows?|listings?)';
const hopeAnchorPrefix=new RegExp('^(?:please )?(?:watch|monitor) (?:'+hopeVenue+'(?: (?:new )?'+concertNoun+')?|(?:new )?'+concertNoun+' at (?:the )?'+hopeVenue+')\\b','i');
const hopeAnchorRequest=new RegExp(hopeAnchorPrefix.source+'(?: (?:matching|featuring|for) (.+?))?(?: every ((?:1|6|24) hours?|hour|day))?(?: (and (?:alert|notify) me (?:here|on Telegram)))?[.!]?$','i');
const footballSource=(source:unknown):source is 'premier-league-results'|typeof fixtureSource=>source==='premier-league-results'||source===fixtureSource;
const footballName=(source:unknown)=>studentFeedNames[footballSource(source)?source:'premier-league-results'];
const intervals=(source:unknown)=>source==='tfl-line'?[5/60,15/60,1]:source===fixtureSource?[6,24]:[1,6,24];
const supportError=()=>new HttpError(400,studentWatchCoverage);
const changed=()=>new HttpError(409,'Your watch, access or Telegram connection changed. Refresh and review it again.');
async function access(g:StudentGrant){
 if(!studentWatchGrantEnabled(g)||!await studentGrantCurrent(g))throw new HttpError(404,'Student public watches unavailable.');
}
function gate(g:StudentGrant,channel?:StudentDeliveryBinding):Gate{
 if(!studentWatchGrantEnabled(g))return {sql:' AND 0',bindings:[]};
 return channel?studentDeliveryGuard(g,channel):studentMutationGuard(g);
}
async function configOf(g:StudentGrant,row:RecordItem):Promise<SavedSettings>{
 const cfg:SavedSettings=JSON.parse(await unseal(String(row.config),aad(g)+row.id));
 const topic=cfg.source==='public-topic',googleNews=cfg.source==='google-news',football=footballSource(cfg.source);
 if(topic&&(row.lane!=='public-topic'||typeof cfg.query!=='string'||!safePublicQuery(cfg.query)||cfg.url!==''))throw changed();
 if(googleNews&&(row.lane==='public-topic'||!safePublicQuery(cfg.query)))throw changed();
 if(football?!validFootballTeam(cfg.football):cfg.football!==undefined)throw changed();
 const canonical=topic?'':googleNews?studentFeedUrl('google-news',cfg.query):football?premierLeagueRoster(cfg.football!.season):cfg.source===undefined?publicWatchUrl(cfg.url):studentFeedUrl(cfg.source,cfg.url);
 if((cfg.end?.at??null)!==(row.endAt??null))throw changed();
 if(concertSource(cfg.source)&&concertPhrase(cfg.phrase)!==cfg.phrase)throw changed();
 if(cfg.source==='retail-price'&&!verifiedPriceTerms(cfg.url,cfg.terms))throw changed();
 if(!verifiedBlog(cfg)||!verifiedLemmy(cfg)||(cfg.youtubeMode!==undefined&&(cfg.source!=='youtube-uploads'||!['push','data-api'].includes(cfg.youtubeMode))))throw changed();
 if((!canonical&&!topic) || canonical!==cfg.url || !intervals(cfg.source).includes(cfg.hours) || !(cfg.channel===null||typeof cfg.channel==='string'))throw changed();
 return cfg;
}
const unavailable='Source unavailable; previous baseline retained';
const verifiedOutcomes=new Set(['Baseline saved','No change','Tube line status changed','Price crossed your target','New channel uploads','New blog posts','New Lemmy posts','New TechCrunch posts','New Google News results','New Premier League results','Premier League fixture updates','New SEC filings in the feed','New Vortex listings','New Hope & Anchor listings','New cited topic matches','Verified news changed','Visible text changed']);
function readHistory(row:RecordItem):ReadHistory{
 return {failureReason:row.failureReason??null,verifiedAt:row.verifiedAt??(verifiedOutcomes.has(row.outcome)?row.checkedAt:null),
  failureAt:row.failureAt??(row.outcome===unavailable?row.checkedAt:null),
  consecutiveFailures:row.consecutiveFailures??0,checkingSince:row.checkingSince??null};
}
async function view(g:StudentGrant,row:RecordItem,now=Date.now()):Promise<StudentWatchView>{
 const active=row.generation===g.generation;
 const expired=row.status!=='stopped'&&hasEnded(row,now);
 const pending=!expired&&row.pending?{...row.pending}:null;if(pending)delete pending.news;
 const receipt:Transport|undefined=active?row.transport:undefined;
 const alert=receipt&&row.alert==='Uncertain'&&row.alertAt===receipt.at?receiptText(receipt):row.alert;
 const previous=active&&Array.isArray(row.priorReceipts)?(row.priorReceipts as Transport[]).slice(-8).reverse():[];
 const base={...readHistory(row),...(previous.length?{previousReceipts:previous.map(r=>({at:r.at,zone:r.zone,outcome:receiptText(r)}))}:{}),...(receipt?{deliveryReceipt:{at:receipt.at,zone:receipt.zone,outcome:receiptText(receipt)}}:{}),...(expired?{checkingSince:null}:{}),id:row.id,version:row.version,status:!active?'revoked':expired?'expired':row.status,outcome:row.outcome===unavailable&&!row.baseline?'Source could not be verified':row.outcome,checkedAt:row.checkedAt,changedAt:row.changedAt,alert:expired&&row.pending?'Pending alert expired':alert,nextAt:active&&!expired&&(row.endAt==null||row.nextAt<row.endAt)?row.nextAt:null,
  pending:active?pending:null,alertAt:row.alertAt??null,alertZone:row.alertZone??null};
 try{
  const cfg=await configOf(g,row);
  const evidence=cfg.source&&active?await newsOf(g,row.id,row.news):[];
  const news=cfg.source===fixtureSource?evidence.filter(item=>item.kind==='FootballFixture'&&item.kickoffAt>now):evidence;
  if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding))return {...base,source:cfg.source,url:cfg.url,hours:cfg.hours,telegram:!!cfg.channel,status:base.status==='active'?'paused':base.status,outcome:secWatchChanged,nextAt:null,pending:null,news:[]};
  const manual=active?manualReceipt(row,now):undefined;
  return {...base,...(manual?{manualCheck:manual}:{}),...(active&&row.status==='active'?{manualEligibleAt:manualEligibleAt(row,cfg.hours)}:{}),...(cfg.phrase&&active?{phrase:cfg.phrase}:{}),...(cfg.query&&active?{query:cfg.query}:{}),...(cfg.end?{end:cfg.end}:{}),...(cfg.terms?{terms:cfg.terms}:{}),...(cfg.blog?{blog:cfg.blog}:{}),...(cfg.lemmy&&active?{lemmy:cfg.lemmy}:{}),...(cfg.football&&active?{football:cfg.football}:{}),url:cfg.url,hours:cfg.hours,telegram:!!cfg.channel,...(cfg.source?{source:cfg.source,news}: {})};
 }catch{return {...base,url:'',hours:0,telegram:false,status:'unavailable',outcome:'Saved page settings could not be read.',pending:null,nextAt:null};}
}
export async function studentWatches(g:StudentGrant){
 await access(g);
 return Promise.all((await list(g.scope,KIND,50)).map(row=>view(g,row)));
}
type WatchDeleteReview={token:string;watch:Pick<StudentWatchView,'id'|'url'|'hours'|'telegram'|'status'>&Partial<Pick<StudentWatchView,'source'|'query'|'phrase'|'football'|'lemmy'>>;expires:number};
type WatchDeleteApproval={id:string;generation:string|null;rowGeneration:string|null;version:string;receipt:string;expires:number};
export async function reviewDeleteStudentWatch(g:StudentGrant,input:Data,now=Date.now()):Promise<WatchDeleteReview>{
 await access(g);
 if(!input||Object.keys(input).some(key=>!['operation','id','version'].includes(key))||input.operation!=='reviewDelete'||typeof input.id!=='string'||typeof input.version!=='string')throw changed();
 const row=await get(g.scope,KIND,input.id);
 if(!row||row.version!==input.version)throw changed();
 if(inDelivery(row,now))throw new HttpError(409,'A watch alert is being sent. Refresh before removing it.');
 const current=await view(g,row,now),expires=now+deleteReviewMs;
 const approval:WatchDeleteApproval={id:row.id,generation:g.generation,rowGeneration:row.generation??null,version:row.version,receipt:crypto.randomUUID(),expires};
 const watch:WatchDeleteReview['watch']={id:row.id,url:current.url,hours:current.hours,telegram:current.telegram,status:current.status,...(current.source?{source:current.source}:{}),...(current.query?{query:current.query}:{}),...(current.phrase?{phrase:current.phrase}:{}),...(current.lemmy?{lemmy:current.lemmy}:{}),...(current.football?{football:current.football}:{})};
 return {token:await seal(JSON.stringify(approval),aad(g)+':delete-review'),watch,expires};
}
export async function confirmDeleteStudentWatch(g:StudentGrant,input:Data,now=Date.now()):Promise<{status:'deleted';id:string}>{
 await access(g);
 let approval:WatchDeleteApproval;
 try{
  if(!input||Object.keys(input).some(key=>!['operation','token'].includes(key))||input.operation!=='confirmDelete'||typeof input.token!=='string'||input.token.length>4000)throw changed();
  approval=JSON.parse(await unseal(input.token,aad(g)+':delete-review'));
 }catch{throw changed();}
 const writeAt=Math.max(now,Date.now());
 if(approval.generation!==g.generation||!approval.id||!approval.version||!approval.receipt||approval.expires<=writeAt)throw changed();
 const tombstone=await get(g.scope,DELETE_KIND,approval.id);
 if(tombstone&&tombstone.receipt===approval.receipt&&tombstone.expires>writeAt)return {status:'deleted',id:approval.id};
 const row=await get(g.scope,KIND,approval.id);
 if(!row||row.version!==approval.version||(row.generation??null)!==approval.rowGeneration||inDelivery(row,writeAt))throw changed();
 const permission=gate(g),receipt=approval.receipt,tombstoneData=JSON.stringify({receipt,expires:writeAt+deleteTombstoneMs});
 const reviewKey='student-public-watch-review:'+g.scope,raw=await keyGet(reviewKey);
 let clearTelegramReview=false;
 if(raw){
  try{
   const pending=JSON.parse(raw) as {token?:string};
   if(typeof pending.token==='string'){
    const proposal=JSON.parse(await unseal(pending.token,aad(g)+':review')) as Proposal;
    clearTelegramReview=proposal.id===approval.id;
   }
  }catch{clearTelegramReview=false;}
 }
 const remove= db().prepare(`UPDATE records SET kind=?,data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.generation') IS ?
  AND (json_extract(data,'$.transport.status') IS NOT 'pending' OR json_extract(data,'$.transport.at')<=?)${permission.sql}`)
  .bind(DELETE_KIND,tombstoneData,writeAt,g.scope,KIND,approval.id,approval.version,approval.rowGeneration,writeAt-leaseMs,...permission.bindings);
 const statements=[remove];
 if(clearTelegramReview&&raw)statements.push(db().prepare(`UPDATE keys SET value=json_remove(value,'$.token','$.code','$.expires','$.claim'),updated_at=? WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.receipt')=?)${permission.sql}`)
  .bind(writeAt,reviewKey,raw,g.scope,DELETE_KIND,approval.id,receipt,...permission.bindings));
 const results=await db().batch(statements);
 if(results[0]?.meta?.changes)return {status:'deleted',id:approval.id};
 const after=await get(g.scope,DELETE_KIND,approval.id);
 if(after?.receipt===receipt&&after.expires>Math.max(now,Date.now()))return {status:'deleted',id:approval.id};
 throw changed();
}
export async function purgeStudentWatchTombstones(now=Date.now()){
 return db().prepare(`DELETE FROM records WHERE id IN (SELECT id FROM records WHERE kind=? AND json_valid(data) AND json_type(data,'$.expires') IN ('integer','real') AND json_extract(data,'$.expires')<=? ORDER BY updated_at LIMIT 100) AND kind=? AND json_extract(data,'$.expires')<=?`)
  .bind(DELETE_KIND,now,DELETE_KIND,now).run();
}
export async function reviewStudentWatch(g:StudentGrant,input:Data,via?:StudentDeliveryBinding,now=Date.now()):Promise<StudentWatchReview>{
 return (await reviewWatchInput(g,input,via,now,!!via)).review;
}
async function reviewWatchInput(g:StudentGrant,input:Data,via:StudentDeliveryBinding|undefined,now:number,namedTeam:boolean):Promise<{review:StudentWatchReview;watchId:string;expiresAt:number}>{
 await access(g);
 const topic=input.source==='public-topic',googleNews=input.source==='google-news',football=footballSource(input.source);
 if(topic&&(!studentTopicWatchesEnabled()||Object.keys(input).some(k=>!['operation','source','query','hours','telegram','endDate','endZone'].includes(k))))throw new HttpError(404,'Public topic watches unavailable.');
 if(topic&&!safePublicQuery(input.query))throw new HttpError(400,'Choose a short public topic without links, email addresses or credentials.');
 if(googleNews&&Object.keys(input).some(k=>!['operation','source','query','hours','telegram','endDate','endZone'].includes(k)))throw new HttpError(400,'Review one Google News query without a custom feed URL.');
 if(googleNews&&!safePublicQuery(input.query))throw new HttpError(400,'Choose a short Google News query without links, email addresses or credentials.');
 if(input.source===fixtureSource&&(!intervals(input.source).includes(input.hours)||typeof input.telegram!=='boolean'))throw new HttpError(400,'Choose every 6 or 24 hours and a notification destination.');
 if(football){
  const teamField=namedTeam?'teamName':'teamId';
  if(Object.keys(input).some(key=>!['operation','source',teamField,'hours','telegram','endDate','endZone'].includes(key))||
   (namedTeam?!safePublicQuery(input.teamName):!Number.isSafeInteger(input.teamId)||input.teamId<=0))
   throw new HttpError(400,'Choose one exact Premier League team.');
 }
 const concert=concertSource(input.source);
 if(concert&&Object.keys(input).some(k=>!['operation','source','url','hours','telegram','endDate','endZone','phrase'].includes(k)))throw new HttpError(400,'Choose one venue watch and an optional title phrase.');
 if(!concert&&input.phrase!==undefined)throw new HttpError(400,'Title phrases apply only to venue listings.');
 if(input.source==='wordpress-posts'&&Object.keys(input).some(k=>!['operation','source','url','hours','telegram','endDate','endZone'].includes(k)))throw new HttpError(400,'Review one public WordPress.com blog.');
 const youtube=input.source==='youtube-uploads';
 if(youtube&&Object.keys(input).some(k=>!['operation','source','url','hours','telegram','endDate','endZone'].includes(k)))throw new HttpError(400,'Review one YouTube channel or public video.');
 const youtubeVideoUrl=youtube?youtubeWatchVideoUrl(input.url):null;
 const lemmySource=input.source==='lemmy-community';
 if(lemmySource&&Object.keys(input).some(k=>!['operation','source','url','hours','telegram','endDate','endZone'].includes(k)))throw new HttpError(400,'Review one exact public Lemmy.World community.');
 const techcrunch=input.source==='techcrunch-news';
 const govApprenticeship=input.source==='govuk-apprenticeships';
 if((techcrunch||govApprenticeship)&&Object.keys(input).some(k=>!['operation','source','hours','telegram','endDate','endZone'].includes(k)))throw new HttpError(400,'Review the official '+studentFeedNames[input.source as StudentFeedSource]+' feed.');
 const phrase=concert?concertPhrase(input.phrase):undefined;
 const sec=input.source==='sec-filings'?await secWatchPermission(g):null;
 if(sec&&Object.keys(input).some(key=>!['operation','source','url','hours','telegram','endDate','endZone'].includes(key)))throw new HttpError(400,'Review one exact SEC issuer and notification destination.');
 const end=watchEnd(input,now);
 let url:string,team:FootballTeam|undefined;
 if(topic)url='';
 else if(googleNews){const verified=studentFeedUrl('google-news',input.query);if(!verified)throw new HttpError(400,'Choose a valid Google News query.');url=verified;}
 else if(football){
  try{team=await premierLeagueTeam(g,namedTeam?{phrase:input.teamName}:{id:input.teamId},now);}
  catch(error){if(error instanceof HttpError)throw error;throw new HttpError(409,'OpenLigaDB could not verify this Premier League team. Try again shortly.');}
  if(!validFootballTeam(team))throw new HttpError(400,'Choose one team from the current Premier League roster.');
  url=premierLeagueRoster(team.season);
 }
 else if(input.source===undefined){try{url=publicWatchUrl(input.url);}catch{throw supportError();}}
 else if(youtubeVideoUrl)url=youtubeVideoUrl;
 else{
  const verified=studentFeedUrl(input.source,input.url);
  if(!verified&&concert)throw new HttpError(400,input.source===hopeAnchorSource?'Choose the official Hope & Anchor venue.':'Choose the official Vortex Jazz Club calendar.');
  if(!verified&&input.source==='sec-filings')throw new HttpError(400,'Choose Apple (AAPL) or Microsoft (MSFT).');
  if(!verified&&input.source==='retail-price')throw new HttpError(400,'Paste the exact SwiSh Basketball UK link with a numeric variant or a Hoopsfix UK clothing link with a selected size.');
  if(!verified&&input.source==='wordpress-posts')throw new HttpError(400,'Enter a public HTTPS WordPress.com blog home page or feed link.');
  if(!verified&&lemmySource)throw new HttpError(400,'Enter an exact public Lemmy.World community URL.');
  if(!verified&&techcrunch)throw new HttpError(400,'Choose the official TechCrunch news feed.');
  if(!verified&&input.source==='tfl-line')throw new HttpError(400,'Choose one exact London Underground line.');
  if(!verified)throw youtube?new HttpError(400,'Enter an exact YouTube channel ID, a channel URL with that ID or a public video link.'):supportError();
  url=verified;
 }
 if(!intervals(input.source).includes(input.hours)||typeof input.telegram!=='boolean')throw new HttpError(400,input.source==='tfl-line'?'Choose every 5, 15 or 60 minutes and a notification destination.':'Choose every 1, 6 or 24 hours and a notification destination.');
 const channel=input.telegram?await studentDeliveryBinding(g):null;
 if(input.telegram&&!channel)throw new HttpError(409,'Connect your private Telegram first, or choose workspace updates.');
 let terms:PriceTerms|undefined,priceAtReview='';
 let blog:StudentWordPressBinding|undefined,lemmy:StudentLemmyBinding|undefined;
 let youtubeVideo:YouTubeVideoProof|undefined;
 if(youtubeVideoUrl){
  try{youtubeVideo=await verifyStudentYouTubeVideo(g,youtubeVideoUrl);}
  catch(error){await access(g);if(error instanceof HttpError&&(error.status===429||error.status===503))throw error;
   throw new HttpError(409,'YouTube could not verify the public video and its channel. Try another public video.');}
  if(youtubeVideo.url!==youtubeVideoUrl||studentFeedUrl('youtube-uploads',youtubeVideo.channelUrl)!==youtubeVideo.channelUrl)throw changed();
  url=youtubeVideo.channelUrl;
 }
 if(lemmySource){
  try{lemmy=await verifyStudentLemmy(g,url);}
  catch{await access(g);throw new HttpError(409,'Lemmy.World could not verify this public community at the entered address.');}
  if(!verifiedLemmy({source:'lemmy-community',url,lemmy,hours:input.hours,channel:null}))throw changed();
 }
 if(input.source==='wordpress-posts'&&url!==studentBlogHome){
  try{blog=await verifyStudentWordPress(g,url);}
  catch{await access(g);throw new HttpError(409,'WordPress.com could not verify this public blog at the entered address.');}
 }
 if(input.source==='retail-price'){
  const targetPence=priceTarget(input.target);
  if(input.region!=='GB'||input.currency!=='GBP'||!priceSizeMatches(url,input.size)||!targetPence)throw new HttpError(400,'Choose the size in the UK product link and a positive GBP item-price target.');
  const selected=await reviewStudentPrice(g.scope,url,input.size,targetPence,now)
   .catch(()=>{throw new HttpError(409,priceMerchantName(url)+' could not verify a fresh GBP price and this exact size.');});
  const {quote}=selected;
  terms=selected.terms;
  priceAtReview=' '+priceDescription(terms)+'. '+(quote.available?'In stock at '+gbp(quote.pence)+' GBP':'This size is unavailable')+' at '+new Date(quote.observed).toISOString().slice(0,16).replace('T',' ')+' UTC.';
 }
 const cfg:Settings={url,...(topic||googleNews?{query:input.query.trim()}:{}),...(phrase?{phrase}:{}),...(end?{end}:{}),...(terms?{terms}:{}),...(blog?{blog}:{}),...(lemmy?{lemmy}:{}),...(team?{football:team}:{}),...(youtubeVideo?{youtubeApiOnly:true as const}:{}),...(youtube?{youtubeMode:runtime().YOUTUBE_DATA_API_KEY?'data-api':'push' as const}:{}),hours:Number(input.hours),channel:channel?.version??null,...(input.source?{source:input.source}:{})};
 const proposal:Proposal={...cfg,...(sec?{secBinding:sec.binding}:{}),id:crypto.randomUUID(),generation:g.generation,via:via?.version??null,expires:now+600_000};
 const review:StudentWatchReview={...cfg,...(youtubeVideo?{youtubeVideo}:{}),coverage:terms?priceMerchantName(url)+'. '+studentFeedCoverage['retail-price']+priceAtReview:youtubeVideo?'Recent public uploads from this channel through YouTube Data API. Alerts include the original upload date and video link.':youtube&&cfg.youtubeMode==='push'?youtubePushCoverage:cfg.source?studentFeedCoverage[cfg.source]:studentWatchCoverage,chatSuffix:channel?.chatId.slice(-4)??null,token:await seal(JSON.stringify(proposal),aad(g)+':review')};
 return {review,watchId:proposal.id,expiresAt:proposal.expires};
}
export async function confirmStudentWatch(g:StudentGrant,token:unknown,via?:StudentDeliveryBinding,now=Date.now(),reviewFence?:Gate){
 await access(g);let p:Proposal;
 try{if(typeof token!=='string'||token.length>8000)throw changed();p=JSON.parse(await unseal(token,aad(g)+':review'));}catch{throw changed();}
 if(p.source==='public-topic'&&!studentTopicWatchesEnabled())throw changed();
 if(p.source==='retail-price'&&!verifiedPriceTerms(p.url,p.terms))throw changed();
 if(!verifiedBlog(p)||!verifiedLemmy(p)||(footballSource(p.source)?!validFootballTeam(p.football):p.football!==undefined))throw changed();
 if(p.generation!==g.generation||p.via!==(via?.version??null))throw changed();
 if(p.youtubeApiOnly&&(p.source!=='youtube-uploads'||!runtime().YOUTUBE_DATA_API_KEY))throw new HttpError(409,'The YouTube Data API connection changed. Review the watch again when it is available.');
 if(p.youtubeMode==='data-api'&&!runtime().YOUTUBE_DATA_API_KEY)throw new HttpError(409,'The YouTube Data API connection changed. Review the watch again when it is available.');
 const sec=p.source==='sec-filings'?await savedSecWatchPermission(g,p.secBinding):null;
 if(p.source==='sec-filings'&&!sec)throw new HttpError(409,secWatchChanged);
 const existing=await get(g.scope,KIND,p.id);if(existing)return view(g,existing);
 if(p.end&&p.end.at<=Math.max(now,Date.now()))throw new HttpError(409,'The watch end date passed. Review a new watch.');
 if(p.expires<=Math.max(now,Date.now()))throw new HttpError(409,'The watch review expired. Review the page again.');
 if(p.football){
  const selected=await premierLeagueTeam(g,{id:p.football.id},now).catch(error=>{
   if(error instanceof HttpError&&error.status===400)throw changed();
   throw error;
  });
  if(selected.season!==p.football.season||selected.name!==p.football.name||p.url!==premierLeagueRoster(selected.season))throw changed();
 }
 const channel=p.channel?await studentDeliveryBinding(g):null;
 if(p.channel&&channel?.version!==p.channel)throw changed();
 const permission=gate(g,via??channel??undefined);
 if(reviewFence){permission.sql+=reviewFence.sql;permission.bindings.push(...reviewFence.bindings);}
 const cfg:SavedSettings={url:p.url,...(p.query?{query:p.query}:{}),...(p.phrase?{phrase:p.phrase}:{}),...(sec?{secBinding:sec.binding}:{}),...(p.end?{end:p.end}:{}),...(p.terms?{terms:p.terms}:{}),...(p.blog?{blog:p.blog}:{}),...(p.lemmy?{lemmy:p.lemmy}:{}),...(p.football?{football:p.football}:{}),...(p.youtubeApiOnly?{youtubeApiOnly:true as const}:{}),...(p.youtubeMode?{youtubeMode:p.youtubeMode}:{}),hours:p.hours,channel:p.channel,...(p.source?{source:p.source}:{})};
 const config=await seal(JSON.stringify(cfg),aad(g)+p.id);
 const sourceHash=p.source==='public-topic'?await digest(JSON.stringify([g.scope,p.source,p.query])):p.football?await digest(JSON.stringify([g.scope,p.source,p.football.season,p.football.id])):concertSource(p.source)?await concertFilterHash(g.scope,p.phrase,p.source):await digest(JSON.stringify(p.source?[g.scope,p.url,p.source]:[g.scope,p.url]));
 const data={config,sourceHash,...(p.source==='public-topic'?{lane:'public-topic'}:{}),...(p.end?{endAt:p.end.at}:{}),version:crypto.randomUUID(),generation:g.generation,status:'active',nextAt:now,baseline:null,outcome:'Awaiting first check',checkedAt:null,changedAt:null,alert:'None'};
 const writeAt=Math.max(now,Date.now());
 if(sec&&(!sec.current()||p.expires<=writeAt))throw changed();
 await db().prepare(`INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at)
  SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.status')<>'stopped' AND json_extract(data,'$.generation') IS ? AND ${beforeEndSql})<8 AND (SELECT count(*) FROM records WHERE owner=? AND kind=?)<50
   AND NOT EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.generation') IS ? AND json_extract(data,'$.status')<>'stopped' AND json_extract(data,'$.sourceHash')=? AND ${beforeEndSql}) AND (? IS NULL OR ?>?) AND ?<?${permission.sql}`)
  .bind(p.id,g.scope,KIND,JSON.stringify(data),now,now,g.scope,KIND,g.generation,now,g.scope,KIND,g.scope,KIND,g.generation,sourceHash,now,p.end?.at??null,p.end?.at??null,writeAt,writeAt,p.expires,...permission.bindings).run();
 const row=await get(g.scope,KIND,p.id);if(!row)throw new HttpError(409,'Review your saved watches: this page may already be open, access changed, or the eight-open / 50-saved limit was reached.');
 return view(g,row);
}
type RowState=ReadHistory&{lane?:'public-topic';manual?:ManualClaim;lastScheduleReview?:string;endAt?:number;youtubeNotBefore?:number;news?:string;pending:PendingChange|null;alertAt:number|null;alertZone:string|null;config:string;sourceHash:string;version:string;generation:string|null;status:string;nextAt:number|null;baseline:string|null;outcome:string;checkedAt:number|null;changedAt:number|null;alert:string};
function dataOf(row:RecordItem):RowState{
 return {...readHistory(row),...(row.lane==='public-topic'?{lane:'public-topic' as const}:{}),...(row.manual?{manual:row.manual}:{}),...(row.lastScheduleReview?{lastScheduleReview:row.lastScheduleReview}:{}),...(row.endAt!=null?{endAt:row.endAt}:{}),...(row.youtubeNotBefore!=null?{youtubeNotBefore:row.youtubeNotBefore}:{}),...(row.news?{news:row.news}:{}),pending:row.pending??null,alertAt:row.alertAt??null,alertZone:row.alertZone??null,config:row.config,sourceHash:row.sourceHash,version:row.version,generation:row.generation,status:row.status,nextAt:row.nextAt,baseline:row.baseline,outcome:row.outcome,checkedAt:row.checkedAt,changedAt:row.changedAt,alert:row.alert};
}
async function edit(g:StudentGrant,row:RecordItem,next:RowState,now:number,channel?:StudentDeliveryBinding,extra?:Gate,finishReceipt=false,claim?:Transport){
 const permission=gate(g,channel);
 if(extra){permission.sql+=extra.sql;permission.bindings.push(...extra.bindings);}
 // Ordinary writes preserve the transport cell at SQL execution time, including a concurrently settled receipt.
 const transport=claim?"json(?)":"json_extract(data,'$.transport')";
 const result=await db().prepare(`UPDATE records SET data=json_set(?,'$.transport',${transport},'$.priorReceipts',json_extract(data,'$.priorReceipts')),updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?${finishReceipt?'':' AND '+beforeEndSql}${permission.sql}`)
  .bind(JSON.stringify(next),...(claim?[JSON.stringify(claim)]:[]),now,g.scope,KIND,row.id,row.version,...(finishReceipt?[]:[Math.max(now,Date.now())]),...permission.bindings).run();
 return Boolean(result.meta.changes);
}
type WatchSchedule={hours:number;end?:WatchEnd;targetPence?:number};
export type WatchScheduleReview={before:WatchSchedule;after:WatchSchedule;url:string;status:string;nextAt:number|null;token:string};
type ScheduleApproval={watch:string;version:string;generation:string|null;receipt:string;expires:number;after:WatchSchedule};
function scheduleEditable(row:RecordItem,now:number){
 if(!['active','paused','snoozed'].includes(row.status)||hasEnded(row,now))throw changed();
 if(row.status==='active'&&(row.checkingSince!=null&&row.checkingSince+leaseMs>now||inDelivery(row,now)))throw new HttpError(409,'A check or delivery is being settled. Refresh the watch before changing its schedule.');
}
export async function reviewWatchSchedule(g:StudentGrant,input:Data,now=Date.now()):Promise<WatchScheduleReview>{
 await access(g);
 if(Object.keys(input).some(k=>!['operation','id','version','hours','endDate','endZone','target'].includes(k)))throw new HttpError(400,'Only the check frequency and optional end date can change here.');
 if(typeof input.id!=='string'||typeof input.version!=='string')throw changed();
 const row=await get(g.scope,KIND,input.id);
 if(!row||row.generation!==g.generation||row.version!==input.version)throw changed();
 scheduleEditable(row,now);
 const cfg=await configOf(g,row);
 if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding))throw new HttpError(409,secWatchChanged);
 if(!intervals(cfg.source).includes(input.hours))throw new HttpError(400,'Choose a supported check frequency for this source.');
 const end=watchEnd(input,now),currentTarget=cfg.source==='retail-price'?cfg.terms?.targetPence:undefined;
 let targetPence=currentTarget;
 if(Object.hasOwn(input,'target')){
  if(cfg.source!=='retail-price'||!cfg.terms)throw new HttpError(400,'A price target can only change on a saved retail-price watch.');
  targetPence=priceTarget(input.target)??undefined;
  if(!targetPence)throw new HttpError(400,'Choose a positive GBP price target with up to two decimal places.');
 }
 const before:WatchSchedule={hours:cfg.hours,...(cfg.end?{end:cfg.end}:{}),...(currentTarget!==undefined?{targetPence:currentTarget}:{})},after:WatchSchedule={hours:input.hours,...(end?{end}:{}),...(targetPence!==undefined?{targetPence}:{})};
 if(before.hours===after.hours&&before.end?.date===end?.date&&before.end?.zone===end?.zone&&before.targetPence===after.targetPence)throw new HttpError(400,cfg.source==='retail-price'?'Choose a different frequency, end date, or retail price target to review.':'Choose a different frequency or end date to review.');
 const approval:ScheduleApproval={watch:row.id,version:row.version,generation:g.generation,receipt:crypto.randomUUID(),expires:now+600_000,after};
 return {before,after,url:cfg.url,status:row.status,nextAt:row.nextAt!=null&&(!end||row.nextAt<end.at)?row.nextAt:null,token:await seal(JSON.stringify(approval),aad(g)+':schedule-review')};
}
export async function confirmWatchSchedule(g:StudentGrant,input:Data,now=Date.now()){
 await access(g);let p:ScheduleApproval;
 try{
  if(input.confirmed!==true||typeof input.token!=='string'||input.token.length>8000||
     Object.keys(input).some(k=>!['operation','token','confirmed'].includes(k)))throw changed();
  p=JSON.parse(await unseal(input.token,aad(g)+':schedule-review'));
 }catch{throw changed();}
 if(p.generation!==g.generation)throw changed();
 const row=await get(g.scope,KIND,p.watch);
 if(!row||row.generation!==g.generation)throw changed();
 if(row.lastScheduleReview===p.receipt)return view(g,row);
 if(row.version!==p.version)throw changed();
 scheduleEditable(row,Math.max(now,Date.now()));
 const cfg=await configOf(g,row),channel=cfg.channel?await studentDeliveryBinding(g):null;
 if(cfg.channel&&channel?.version!==cfg.channel)throw changed();
 if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding))throw new HttpError(409,secWatchChanged);
 const approvedTarget=p.after.targetPence??cfg.terms?.targetPence;
 if(cfg.source==='retail-price'&&(!cfg.terms||!verifiedPriceTerms(cfg.url,{...cfg.terms,targetPence:approvedTarget!}))||cfg.source!=='retail-price'&&p.after.targetPence!==undefined)throw changed();
 const targetChanged=cfg.source==='retail-price'&&approvedTarget!==cfg.terms?.targetPence;
 const settings={...cfg,hours:p.after.hours,end:p.after.end,...(targetChanged?{terms:{...cfg.terms!,targetPence:approvedTarget!}}:{})};
 const config=await seal(JSON.stringify(settings),aad(g)+row.id);
 const writeAt=Math.max(now,Date.now());
 if(p.expires<=writeAt||p.after.end&&p.after.end.at<=writeAt)throw new HttpError(409,'The review or proposed end date passed. Review the schedule again.');
 // Preserve the next ordinary check, quiet-hour release, and any existing snooze.
 // The worker applies the new interval after its next successful source check.
 const permission=gate(g,channel??undefined),version=crypto.randomUUID();
 const clearedCaption='Price target changed · queued alert cleared';
 const targetState=targetChanged?`,'$.pending',NULL${row.pending?",'$.alert',?":''}`:'';
 const updated=await db().prepare(`UPDATE records SET data=json_set(data,'$.config',?,'$.endAt',?,'$.version',?,'$.lastScheduleReview',?${targetState}),updated_at=?
  WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND ${beforeEndSql}${permission.sql}`)
  .bind(config,p.after.end?.at??null,version,p.receipt,...(targetChanged&&row.pending?[clearedCaption]:[]),writeAt,g.scope,KIND,row.id,p.version,writeAt,...permission.bindings).run();
 if(updated.meta.changes)return view(g,{...row,config,endAt:p.after.end?.at??null,version,lastScheduleReview:p.receipt,...(targetChanged?{pending:null,...(row.pending?{alert:clearedCaption}:{})}:{})});
 const current=await get(g.scope,KIND,p.watch);
 if(current?.generation===g.generation&&current.lastScheduleReview===p.receipt)return view(g,current);
 throw changed();
}
export async function changeStudentWatch(g:StudentGrant,input:Data,now=Date.now(),channel?:StudentDeliveryBinding,receipt?:Gate){
 await access(g);
 if(typeof input.id!=='string'||typeof input.version!=='string')throw changed();
 const row=await get(g.scope,KIND,input.id);
 if(!row||row.version!==input.version||row.generation!==g.generation||row.status==='stopped'||hasEnded(row,now))throw changed();
 let resumeCfg:SavedSettings|null=null;
 if(input.operation==='resume'){
  // Existing unreadable configurations still resume into the scheduler's ordinary recovery path.
  resumeCfg=await configOf(g,row).catch(()=>null);
  if(resumeCfg?.source==='sec-filings'&&!await savedSecWatchPermission(g,resumeCfg.secBinding))throw new HttpError(409,secWatchChanged);
 }
 const next={...dataOf(row),version:crypto.randomUUID(),checkingSince:null};
 if(input.operation==='snooze'&&row.status==='active'){
  if(input.hours!==24&&input.hours!==168)throw new HttpError(400,'Choose a 24-hour or seven-day snooze.');
  next.status='snoozed';next.nextAt=now+input.hours*3_600_000;next.baseline=null;
 }
 else if(input.operation==='pause'&&['active','snoozed'].includes(row.status)){next.status='paused';next.nextAt=null;}
 else if(input.operation==='stop'){next.status='stopped';next.nextAt=null;next.baseline=null;}
 else if(input.operation==='resume'&&['paused','snoozed'].includes(row.status)){next.status='active';next.baseline=null;next.outcome='Awaiting new baseline';next.nextAt=now;if(resumeCfg?.source==='youtube-uploads'&&!resumeCfg.youtubeApiOnly&&(resumeCfg.youtubeMode==='push'||(!resumeCfg.youtubeMode&&!runtime().YOUTUBE_DATA_API_KEY)))next.youtubeNotBefore=now;}
 else throw changed();
 if(next.pending){next.pending=null;next.alert='Pending alert cancelled';}
 if(!await edit(g,row,next,now,channel,receipt))throw changed();return view(g,{...row,...next});
}
// Controls apply only to the current successful alert, never a copied or forwarded message.
export async function studentWatchControlReply(g:StudentGrant,binding:StudentDeliveryBinding,message:Data,forwarded=false):Promise<string|null>{
 const text=typeof message.text==='string'?message.text.trim().toLowerCase().replace(/[.!]$/,''):'';
 const choices=new Map<string,{operation:string;hours?:number}>([
  ['watch controls',{operation:'help'}],['pause watch',{operation:'pause'}],['resume watch',{operation:'resume'}],['stop watch',{operation:'stop'}],
  ['snooze watch for 24 hours',{operation:'snooze',hours:24}],['snooze watch for 7 days',{operation:'snooze',hours:168}],
 ]);
 const action=choices.get(text);
 if(!action)return null;
 const stale='This reply does not match a current watch alert. Open your workspace to manage your watches';
 const parent=message.reply_to_message;
 const isForwarded=(m:Data)=>Boolean(m.forward_origin||m.forward_date||m.forward_from||m.forward_from_chat||m.forward_sender_name||m.is_automatic_forward||m.via_bot||m.sender_business_bot||m.external_reply);
 if(!parent||forwarded||isForwarded(message)||isForwarded(parent)||message.chat?.type!=='private'||String(message.chat.id)!==binding.chatId||
  message.from?.is_bot!==false||String(message.from.id)!==binding.userId||parent.chat?.type!=='private'||String(parent.chat.id)!==binding.chatId||
  parent.from?.is_bot!==true||String(parent.from.id)!==binding.botId||!Number.isSafeInteger(parent.message_id)||parent.message_id<=0||!Number.isSafeInteger(message.message_id)||message.message_id<=parent.message_id)return stale;
 const guard=gate(g,binding);
 const receiptSql=" AND json_extract(data,'$.transport.status')='sent' AND json_extract(data,'$.transport.messageId')=?";
 const matches=(await db().prepare('SELECT id FROM records WHERE owner=? AND kind=?'+receiptSql+guard.sql+' LIMIT 2')
  .bind(g.scope,KIND,parent.message_id,...guard.bindings).all<{id:string}>()).results;
 if(matches.length!==1)return stale;
 const row=await get(g.scope,KIND,matches[0].id);
 if(!row||row.generation!==g.generation||row.transport?.status!=='sent'||row.transport.messageId!==parent.message_id||typeof row.transport.id!=='string')return stale;
 const cfg=await configOf(g,row).catch(()=>null);
 if(!cfg||cfg.channel!==binding.version)return stale;
 if(action.operation==='help')return 'Reply to this alert with pause watch, resume watch, stop watch, snooze watch for 24 hours, or snooze watch for 7 days';
 const receipt:Gate={sql:receiptSql+" AND json_extract(data,'$.transport.id')=?",bindings:[parent.message_id,row.transport.id]};
 try{await changeStudentWatch(g,{id:row.id,version:row.version,...action},Date.now(),binding,receipt);}
 catch{return stale;}
 if(action.operation==='pause')return 'Watch paused. Reply “resume watch” to this alert when you are ready. A fresh baseline will be saved';
 if(action.operation==='resume')return 'Watch resumed. The next check saves a fresh baseline before alerts resume';
 if(action.operation==='stop')return 'Watch stopped. You can review your watches in the workspace';
 return 'Watch snoozed for '+(action.hours===24?'24 hours':'7 days')+'. The next check saves a fresh baseline';
}
async function digest(text:string){
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
type TickReport={checked:number;changes:number;sent:number;failed:number};
async function pauseSecWatch(g:StudentGrant,row:RecordItem,now:number){
 await edit(g,row,{...dataOf(row),version:crypto.randomUUID(),status:'paused',nextAt:null,checkingSince:null,pending:null,baseline:null,news:undefined,outcome:secWatchChanged,alert:'Monitoring paused'},now);
}
async function dispatchPending(g:StudentGrant,row:RecordItem,cfg:SavedSettings,now:number,report:TickReport,priceObservation?:StudentFeedChange,upcomingVerified=false,publisherVerified=false){
 const pending=row.pending as PendingChange|null;
 if(!pending||hasEnded(row,Math.max(now,Date.now())))return;
 const sec=cfg.source==='sec-filings'?await savedSecWatchPermission(g,cfg.secBinding):null;
 if(cfg.source==='sec-filings'&&!sec){await pauseSecWatch(g,row,now);return;}
 const state=dataOf(row),channel=cfg.channel?await studentDeliveryBinding(g):null;
 if(!channel || channel.version!==cfg.channel){
  await edit(g,row,{...state,version:crypto.randomUUID(),pending:null,alert:'Connection changed'},now);return;
 }
 let policy:Awaited<ReturnType<typeof studentNotificationPolicy>>;
 try{policy=await studentNotificationPolicy(g);}
 catch{
  await edit(g,row,{...state,version:crypto.randomUUID(),pending:{...pending,releaseAt:now+60_000},alert:'Waiting for notification preferences'},now,channel);
  return;
 }
 const releaseAt=studentQuietUntil(now,policy);
 if(releaseAt!==null){
  if(releaseAt!==pending.releaseAt||pending.zone!==policy.timeZone||pending.policyVersion!==policy.version||state.alert!=='Waiting for quiet hours to end'){
   await edit(g,row,{...state,version:crypto.randomUUID(),pending:{...pending,releaseAt,zone:policy.timeZone,policyVersion:policy.version},alert:'Waiting for quiet hours to end'},now,channel,policy.guard);
  }
  return;
 }
 // Pending changes for these sources require a verified read before release.
 if((cfg.source==='retail-price'&&!priceObservation)||((concertSource(cfg.source)||cfg.source===fixtureSource)&&!upcomingVerified)||((cfg.blog||cfg.lemmy)&&!publisherVerified)){
  await readWatch(g,row,cfg,now,report,{channel,policy:policy.guard});return;
 }
 // Claim before external I/O. An interrupted or ambiguous provider send cannot replay this group of changes.
 const attempt:Transport={id:crypto.randomUUID(),at:Math.max(now,Date.now()),zone:policy.timeZone,status:'pending'};
 const sending={...state,version:crypto.randomUUID(),pending:null,alert:'Uncertain',alertAt:attempt.at,alertZone:policy.timeZone};
 if(!await edit(g,row,sending,now,channel,policy.guard,false,attempt))return;
 let recheck=false,expiredBeforeSend=false,secChanged=false,alert:string;
 try{
  const date=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:policy.timeZone}).format(pending.lastAt);
  const headlines=cfg.source?await newsOf(g,row.id,pending.news):[];
  const govText=cfg.source==='govuk-apprenticeships'
   ?studentFeedNames[cfg.source]+' · '+pending.count+' '+(pending.count===1?'new announcement':'new announcements')+
    (pending.count>headlines.length?' · latest '+headlines.length:'')+'\n'+
    headlines.map(item=>studentFeedLabel(item)+'\n'+item.url).join('\n')+'\n'+govApprenticeshipAttribution
   :null;
  const text=cfg.lemmy?'Lemmy.World · '+cfg.lemmy.title+'\n'+cfg.url+'\n'+pending.count+' '+(pending.count===1?'new post':'new posts')+'\n'+headlines.map(item=>studentFeedLabel(item)+'\n'+item.url).join('\n'):cfg.football?footballName(cfg.source)+' · '+cfg.football.name+'\n'+headlines.map(item=>studentFeedLabel(item)+'\n'+item.url).join('\n')+'\nData: OpenLigaDB · ODbL 1.0':cfg.source?(cfg.terms?.merchant==='hoopsfix'?'Hoopsfix UK price watch':studentFeedNames[cfg.source])+' · '+pending.count+' '+(concertSource(cfg.source)?(pending.count===1?'new listing':'new listings'):cfg.source==='sec-filings'?(pending.count===1?'filing new in the feed':'filings new in the feed'):cfg.source==='google-news'?(pending.count===1?'result':'results'):cfg.source==='wordpress-posts'||cfg.source==='techcrunch-news'?(pending.count===1?'post':'posts'):cfg.source==='youtube-uploads'?(pending.count===1?'upload':'uploads'):(pending.count===1?'change':'changes'))+(pending.count>headlines.length?' · latest '+headlines.length:'')+'\n'+headlines.map(item=>studentFeedLabel(item)+'\n'+item.url).join('\n')+(cfg.source==='tfl-line'?'\nPowered by TfL Open Data. Line-wide status.':''):
   (pending.count===1?'Visible text changed on your watched page. ':'Visible text changed '+pending.count+' times on your watched page. ')+cfg.url+' · Last observed '+date+' ('+policy.timeZone+').';
  const verified=priceObservation&&pending.lastAt<now?'\nVerified again · '+studentFeedLabel(priceObservation):'';
  const controls='\nReply to this alert: pause watch, snooze watch for 24 hours, or snooze watch for 7 days. Reply watch controls for more options';
  // Never truncate a citation or URL: use an explicit workspace handoff if the full alert will not fit.
  const content=(govText??text)+verified;
  const body=(content.length+controls.length<=4096?content:'This watch alert is too long to display here. Open your workspace for the complete details')+controls;
  const sent=await sendStudentCheckin(g,channel,body,async()=>{
   const fence=gate(g,channel);
   const permitted=await db().prepare("SELECT 1 AS ok FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.status')='active' AND "+beforeEndSql+fence.sql+policy.guard.sql)
    .bind(g.scope,KIND,row.id,sending.version,Date.now(),...fence.bindings,...policy.guard.bindings).first();
   const sendAt=Date.now();
   const quoteExpired=priceObservation?.kind==='Observed'&&sendAt-priceObservation.observed>300_000;
   const alreadyStarted=headlines.some(item=>item.kind==='Listed'&&!concertStillUpcoming(item,sendAt)||item.kind==='FootballFixture'&&item.kickoffAt<=sendAt);
   recheck=alreadyStarted||(row.lane==='public-topic'&&!studentTopicWatchesEnabled())||!studentWatchGrantEnabled(g)||!permitted||sendAt>=attempt.at+leaseMs||quoteExpired||studentQuietUntil(sendAt,policy)!==null;
   expiredBeforeSend=hasEnded(row,sendAt);
   secChanged=!!sec&&!sec.current();
   return !recheck&&!expiredBeforeSend&&!secChanged;
  });
  attempt.status='sent';attempt.messageId=sent.messageId;alert=receiptText(attempt);report.sent++;
 }catch(error){attempt.status=error&&typeof error==='object'&&'uncertain' in error&&error.uncertain===false?'not-sent':'uncertain';alert=receiptText(attempt);}
 // Record the exact provider outcome before attempting any optional watch-state update.
 // A later occurrence owns its own current receipt. Keep up to eight displaced outcomes
 // for this watch, without storing recipient, URL, provider response or message contents.
 const receipt=JSON.stringify(attempt);
 const prior="COALESCE(json_extract(data,'$.priorReceipts'),json('[]'))";
 await db().prepare(`UPDATE records SET data=CASE WHEN json_extract(data,'$.transport.id')=?
  THEN json_set(data,'$.transport',json(?)) ELSE json_set(data,'$.priorReceipts',
  json_insert(CASE WHEN json_array_length(${prior})>=8 THEN json_remove(${prior},'$[0]') ELSE ${prior} END,'$[#]',json(?))) END
  WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.generation') IS ? AND
  (json_extract(data,'$.transport.id')=? OR NOT EXISTS(SELECT 1 FROM json_each(data,'$.priorReceipts') WHERE json_extract(value,'$.id')=?))`)
  .bind(attempt.id,receipt,receipt,g.scope,KIND,row.id,g.generation,attempt.id,attempt.id).run();
 const claimed={...row,...sending};

 if(secChanged){
  await pauseSecWatch(g,claimed,now);
 }else if(expiredBeforeSend){
  await edit(g,claimed,{...sending,version:crypto.randomUUID(),alert:'Expired before delivery',alertAt:state.alertAt,alertZone:state.alertZone},now,undefined,undefined,true);
 }else if(recheck){
  await edit(g,claimed,{...sending,version:crypto.randomUUID(),pending:{...pending,releaseAt:now},alert:'Waiting to recheck permissions',alertAt:state.alertAt,alertZone:state.alertZone},now);
 }else await edit(g,claimed,{...sending,version:crypto.randomUUID(),alert},now,undefined,undefined,true);

}
async function checkRow(g:StudentGrant,row:RecordItem,now:number,report:TickReport){
 let cfg:SavedSettings;
 try{cfg=await configOf(g,row);}catch{
  await edit(g,row,{...dataOf(row),version:crypto.randomUUID(),status:'paused',nextAt:null,pending:null,alert:'Monitoring paused',outcome:'Saved page settings could not be read.'},now);
  report.failed++;return;
 }
 if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding)){await pauseSecWatch(g,row,now);return;}
 if(cfg.source==='public-topic'&&!studentTopicWatchesEnabled())return;
 if(row.nextAt>now){await dispatchPending(g,row,cfg,now,report);return;}
 await readWatch(g,row,cfg,now,report);
}
async function readWatch(g:StudentGrant,row:RecordItem,cfg:SavedSettings,now:number,report:TickReport,deliveryRecheck?:{channel:StudentDeliveryBinding;policy:Gate},manual?:ManualClaim){
 const original=dataOf(row);
 const pinYoutubeMode=cfg.source==='youtube-uploads'&&!cfg.youtubeMode;
 const youtubeMode=cfg.source==='youtube-uploads'?(cfg.youtubeApiOnly?'data-api':cfg.youtubeMode??(runtime().YOUTUBE_DATA_API_KEY?'data-api':'push')):undefined;
 if(pinYoutubeMode)cfg={...cfg,youtubeMode};
 const youtubeNotBefore=youtubeMode==='push'?Math.max(row.createdAt,original.youtubeNotBefore??0,row.status==='snoozed'?row.nextAt:0):original.youtubeNotBefore;
 const serializedConfig=pinYoutubeMode?await seal(JSON.stringify(cfg),aad(g)+row.id):original.config;
 const reading={...original,config:serializedConfig,...(youtubeNotBefore!==undefined?{youtubeNotBefore}:{}),...(manual?{manual}:{}),status:'active',checkingSince:now,version:crypto.randomUUID(),nextAt:manual?row.nextAt:now+leaseMs,pending:manual?original.pending:original.pending?{...original.pending,releaseAt:Math.max(original.pending.releaseAt,now+leaseMs)}:null};
 if(!await edit(g,row,reading,now,deliveryRecheck?.channel,deliveryRecheck?.policy)||hasEnded(row,Date.now()))return;
 const claimed={...row,...reading};
 if(manual)await access(g);
 let listings:ConcertListing[]|undefined,fixtures:PremierLeagueFixture[]|undefined;
 let observed:string,news:StudentFeedChange[]|null=null,latest:StudentFeedChange[]|undefined,suppressPending=false,providerCheckedAt=now;
 try{
  if(cfg.source){
   const context=aad(g)+row.id+':news-baseline';
   const previous=original.baseline?await unseal(original.baseline,context):null;
   if(hasEnded(row,Date.now()))return;
   const allowed=async()=>{
    if(cfg.source==='public-topic'&&!studentTopicWatchesEnabled()||!studentWatchGrantEnabled(g)||!await studentGrantCurrent(g))return false;
    const current=await get(g.scope,KIND,row.id);
    return (cfg.source!=='public-topic'||studentTopicWatchesEnabled())&&studentWatchGrantEnabled(g)&&!!current&&current.version===reading.version&&current.status==='active'&&!hasEnded(current,Date.now());
   };
   const result:{baseline:string;changes:StudentFeedChange[];latest?:StudentFeedChange[];listings?:ConcertListing[];suppressPending?:boolean;checkedAt?:number}=cfg.source==='public-topic'
    ?await (await import('./student-topic-observation')).observeStudentTopic(g.scope,cfg.query!,previous,row.createdAt,now,allowed)
    :cfg.football?(cfg.source===fixtureSource
     ?await observeStudentPremierLeagueFixtures(g,cfg.football,previous,now,allowed,deliveryRecheck?Math.max(now,Date.now())-30_000:undefined)
     :await observeStudentPremierLeague(g,cfg.football,previous,now,allowed))
    :await observeStudentFeed(g,cfg.source,cfg.url,previous,now,cfg.terms,cfg.secBinding,cfg.phrase,cfg.blog,cfg.lemmy,cfg.youtubeApiOnly,youtubeMode,youtubeNotBefore,youtubeMode==='push'?{scope:g.scope,watchId:row.id,kind:'student-public-page-watch'} satisfies YouTubePushReference:undefined);
   listings=result.listings;
   if(cfg.source==='retail-price'&&result.latest?.[0]?.kind!=='Observed')throw Error('Missing fresh variant observation.');
   observed=await seal(result.baseline,context);news=result.changes;latest=result.latest??news;suppressPending=!!result.suppressPending;
   if(cfg.source===fixtureSource){
    fixtures=result.latest?.filter(item=>item.kind==='FootballFixture')??[];
    providerCheckedAt=result.checkedAt??now;
    const updates=new Map(result.changes.map(item=>[item.id,item]));
    latest=fixtures.map(item=>updates.get(item.id)??item);
   }
  }else observed=await digest((await readStudentPublicPage(g.scope,cfg.url)).content);
 }
 catch(error){
  if(cfg.source==='public-topic'&&(!studentTopicWatchesEnabled()||!await studentGrantCurrent(g)||!studentTopicWatchesEnabled()))return;
  if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding)){await pauseSecWatch(g,claimed,now);return;}
  const retryMinutes=cfg.source===fixtureSource?15*2**Math.min(original.consecutiveFailures,2):Math.min(cfg.hours*60,15);
  const retryAt=error instanceof YouTubePushUnavailable?Math.max(now,error.retryAt):now+retryMinutes*60_000;
  const failed={...reading,pending:original.pending,version:crypto.randomUUID(),outcome:original.baseline?unavailable:'Source unavailable before baseline',checkedAt:now,checkingSince:null,failureReason:readFailureReason(error),failureAt:now,consecutiveFailures:original.consecutiveFailures+1,nextAt:retryAt};
  if(manual){
   const ended=Date.now();
   const early=row.nextAt>ended;
   failed.nextAt=early?row.nextAt:Math.max(ended,error instanceof YouTubePushUnavailable?error.retryAt:ended+retryMinutes*60_000);
   failed.failureAt=ended;failed.checkedAt=ended;
   failed.manual={...manual,state:'unavailable',completedAt:ended,outcome:failed.outcome};
   await edit(g,claimed,failed,ended);report.failed++;return;
  }
  if((cfg.source==='retail-price'||concertSource(cfg.source)||cfg.source===fixtureSource||cfg.blog||cfg.lemmy)&&original.pending){
   const pending=original.pending;
   const concert=concertSource(cfg.source);
   const failureField=cfg.lemmy?'lemmyFailures':cfg.blog?'blogFailures':concert?'concertFailures':cfg.source===fixtureSource?'fixtureFailures':'priceFailures';
   const failures=(pending[failureField]??0)+(deliveryRecheck||pending.releaseAt<=now?1:0);
   const changedPublisher=(!!cfg.blog&&blogIdentityChanged(error))||(!!cfg.lemmy&&lemmyIdentityChanged(error));
   // Both scheduler deadlines must advance during an outage, including legacy overdue pending rows.
   failed.pending=failures>=3||changedPublisher?null:{...pending,[failureField]:failures,releaseAt:deliveryRecheck?retryAt:Math.max(retryAt,pending.releaseAt)};
   failed.alert=cfg.lemmy?(changedPublisher?'Community changed; pending alert cleared':failed.pending?'Waiting to verify the public community':'Community alert expired after three unsuccessful release checks'):
    cfg.blog?(changedPublisher?'Publisher changed; pending alert cleared':failed.pending?'Waiting to verify the blog publisher':'Blog alert expired after three unsuccessful release checks'):
    concert?(failed.pending?'Waiting for verified listings':'Listing alert expired after three unsuccessful release checks'):
    cfg.source===fixtureSource?(failed.pending?'Waiting to verify the fixture schedule':'Fixture alert expired after three unsuccessful release checks'):(failed.pending?'Waiting for a verified price':'Price alert expired after three unsuccessful release checks');
   if(!failed.pending)failed.nextAt=now+cfg.hours*3_600_000;
   else if(deliveryRecheck)failed.nextAt=Math.max(row.nextAt,retryAt);
   await edit(g,claimed,failed,now);
  }else if(await edit(g,claimed,failed,now))await dispatchPending(g,{...row,...failed},cfg,now,report);
  report.failed++;return;
 }
 if(cfg.source==='public-topic'&&(!studentTopicWatchesEnabled()||!await studentGrantCurrent(g)||!studentTopicWatchesEnabled()))return;
 const different=news!==null?news.length>0:!!row.baseline&&row.baseline!==observed;
 const next={...reading,pending:suppressPending?null:original.pending,...(suppressPending&&original.pending?{alert:'Price condition no longer met'}:{}),version:crypto.randomUUID(),baseline:observed,checkingSince:null,verifiedAt:providerCheckedAt,consecutiveFailures:0,nextAt:deliveryRecheck?row.nextAt:now+cfg.hours*3_600_000,checkedAt:now,
  changedAt:different?now:reading.changedAt,outcome:!row.baseline?(cfg.source==='youtube-uploads'&&youtubeMode==='push'&&different?'New channel uploads':'Baseline saved'):different?(cfg.source==='public-topic'?'New cited topic matches':cfg.source===fixtureSource?'Premier League fixture updates':cfg.football?'New Premier League results':cfg.source==='vortex-concerts'?'New Vortex listings':cfg.source===hopeAnchorSource?'New Hope & Anchor listings':cfg.source==='sec-filings'?'New SEC filings in the feed':cfg.source==='tfl-line'?'Tube line status changed':cfg.source==='retail-price'?'Price crossed your target':cfg.source==='youtube-uploads'?'New channel uploads':cfg.source==='wordpress-posts'?'New blog posts':cfg.lemmy?'New Lemmy posts':cfg.source==='techcrunch-news'?'New TechCrunch posts':cfg.source==='govuk-apprenticeships'?'New GOV.UK announcements':cfg.source==='google-news'?'New Google News results':news?'Verified news changed':'Visible text changed'):'No change',...(latest&&(latest.length||fixtures||cfg.lemmy)?{news:await seal(JSON.stringify(latest),newsContext(g,row.id))}: {})};
 if(cfg.channel&&listings&&(different||original.pending)){
  const prior=await newsOf(g,row.id,original.pending?.news);
  const eligible=pendingConcerts([...(news??[]),...prior],listings).filter(item=>concertStillUpcoming(item,Math.max(now,Date.now())));
  next.pending=eligible.length?{count:eligible.length,news:await seal(JSON.stringify(eligible),newsContext(g,row.id)),firstAt:original.pending?.firstAt??now,lastAt:different?now:original.pending!.lastAt,releaseAt:now,zone:original.pending?.zone??'Europe/London',policyVersion:original.pending?.policyVersion??null}:null;
  next.alert=next.pending?'Pending':'No upcoming matched listing to send';
 }else if(cfg.channel&&fixtures&&(different||original.pending)){
  const current=new Map(fixtures.map(item=>[item.id,item])),releaseAt=Math.max(now,Date.now());
  const candidates=[...(news??[]),...await newsOf(g,row.id,original.pending?.news)];
  const eligible=candidates.filter((item,index,items)=>{
   if(item.kind!=='FootballFixture'||item.kickoffAt<=releaseAt||items.findIndex(previous=>previous.id===item.id)!==index)return false;
   const fresh=current.get(item.id);
   return fresh?.kickoffAt===item.kickoffAt&&fresh.home===item.home&&fresh.away===item.away;
  }).slice(0,3);
  next.pending=eligible.length?{count:eligible.length,news:await seal(JSON.stringify(eligible),newsContext(g,row.id)),firstAt:original.pending?.firstAt??now,lastAt:different?now:original.pending!.lastAt,releaseAt:now,zone:original.pending?.zone??'Europe/London',policyVersion:original.pending?.policyVersion??null}:null;
  next.alert=next.pending?'Pending':'No upcoming verified fixture to send';
 }else if(cfg.channel&&cfg.lemmy&&(different||original.pending)){
  const candidates=new Set([...(news??[]),...await newsOf(g,row.id,original.pending?.news)].map(item=>item.id));
  const eligible=(latest??[]).filter(item=>item.kind==='LemmyPost'&&candidates.has(item.id)).slice(0,3);
  next.pending=eligible.length?{count:eligible.length,news:await seal(JSON.stringify(eligible),newsContext(g,row.id)),firstAt:original.pending?.firstAt??now,lastAt:different?now:original.pending!.lastAt,releaseAt:now,zone:original.pending?.zone??'Europe/London',policyVersion:original.pending?.policyVersion??null}:null;
  next.alert=next.pending?'Pending':'No verified recent community post to send';
 }else if(different&&cfg.channel){
  const priorNews=news?await newsOf(g,row.id,reading.pending?.news):[];
  const combined=[...(news??[]),...priorNews];
  const pendingNews=cfg.football?combined.filter((item,index,all)=>item.kind==='FootballFinal'&&all.findIndex(other=>other.kind==='FootballFinal'&&other.id===item.id)===index):combined;
  next.pending={...(news?{news:await seal(JSON.stringify(pendingNews.slice(0,3)),newsContext(g,row.id))}:{}),count:cfg.football?pendingNews.length:(reading.pending?.count??0)+(news?.length??1),firstAt:reading.pending?.firstAt??now,lastAt:now,releaseAt:now,zone:reading.pending?.zone??'Europe/London',policyVersion:reading.pending?.policyVersion??null};
  next.alert='Pending';
 }else if(different)next.alert='Workspace only';
 if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding)){await pauseSecWatch(g,claimed,now);return;}
 if(manual){
  const finished=Date.now(),interval=cfg.hours*3_600_000;
  // An early check leaves the cadence intact. If it spans a scheduled slot,
  // advance from that nominal slot, even when the source took time to respond.
  next.nextAt=row.nextAt>finished?row.nextAt:row.nextAt+(Math.floor((finished-row.nextAt)/interval)+1)*interval;
  next.checkedAt=finished;next.verifiedAt=fixtures?providerCheckedAt:finished;
  next.manual={...manual,state:'checked',completedAt:finished,outcome:next.outcome};
  if(next.pending&&original.pending&&original.pending.releaseAt>finished){
   next.pending.releaseAt=original.pending.releaseAt;next.alert=original.alert;
  }
 }
 if(!await edit(g,claimed,next,now))return;
 if(manual)return;
 report.checked++;if(different)report.changes++;
 await dispatchPending(g,{...row,...next},cfg,now,report,cfg.source==='retail-price'?latest?.[0]:undefined,!!listings||!!fixtures&&providerCheckedAt>=Math.max(now,Date.now())-30_000,!!(cfg.blog||cfg.lemmy));
}
type CheckResult={kind:ManualReceipt['state']|'cooldown';watch:StudentWatchView;retryAt:number|null};
export async function checkStudentWatchNow(g:StudentGrant,input:Data):Promise<CheckResult>{
 await access(g);
 if(!input||Object.keys(input).some(k=>!['operation','id','version','requestId'].includes(k))||
    typeof input.id!=='string'||typeof input.version!=='string'||typeof input.requestId!=='string'||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.requestId))
  throw new HttpError(400,'Choose one saved watch to check.');
 async function read(){
  const row=await get(g.scope,KIND,input.id),now=Date.now();
  if(!row||row.generation!==g.generation||row.status!=='active'||hasEnded(row,now)||!Number.isFinite(row.nextAt))throw changed();
  const cfg=await configOf(g,row);
  if(cfg.source==='public-topic')throw new HttpError(409,'Topic searches run on their schedule; manual checks are unavailable.');
  if(cfg.source==='sec-filings'&&!await savedSecWatchPermission(g,cfg.secBinding))throw new HttpError(409,secWatchChanged);
  return {row,cfg};
 }
 async function result(row:RecordItem,kind:CheckResult['kind'],retryAt:number|null=null):Promise<CheckResult>{
  const watch=await view(g,row);await access(g);
  if(watch.status!=='active'||hasEnded(row,Date.now()))throw changed();
  return {kind,watch,retryAt};
 }
 function exact(row:RecordItem){
  if(row.manual?.requestId!==input.requestId)return;
  if(row.manual.baseVersion!==input.version)throw changed();
  return manualReceipt(row,Date.now())!;
 }
 const {row,cfg}=await read();
 const existing=exact(row);if(existing)return result(row,existing.state);
 const now=Date.now();
 if(checking(row,now)||inDelivery(row,now))return result(row,'checking',now+1000);
 if(row.version!==input.version)throw changed();
 const eligible=manualEligibleAt(row,cfg.hours);if(eligible>now)return result(row,'cooldown',eligible);
 const manual:ManualClaim={baseVersion:input.version,requestId:input.requestId,requestedAt:now,completedAt:null,state:'checking',outcome:'Checking source'};
 await readWatch(g,row,cfg,now,{checked:0,changes:0,sent:0,failed:0},undefined,manual);
 const current=(await read()).row;
 const receipt=exact(current);if(receipt)return result(current,receipt.state);
 if(checking(current,Date.now())||inDelivery(current,Date.now()))return result(current,'checking',Date.now()+1000);
 throw changed();
}
async function tickStudentWatchLane(owner:string,now:number,topic:boolean,scheduledActors?:readonly string[]){
 if(topic&&!studentTopicWatchesEnabled())throw new HttpError(503,'Public topic watches are unavailable.');
 const actors=scheduledActors??await studentWatchActors(owner);
 const scopes=new Map(await Promise.all(actors.map(async actor=>[await studentWorkspaceScope(owner,actor),actor] as const)));
 const result:TickReport={checked:0,changes:0,sent:0,failed:0};
 if(!scopes.size)return result;
 const policyVersion="(SELECT CASE WHEN json_valid(value) THEN json_extract(value,'$.version') END FROM keys WHERE key='student-delivery-preferences:'||records.owner)";
 const policyEdited="json_extract(data,'$.alert')='Waiting for quiet hours to end' AND json_extract(data,'$.pending.policyVersion') IS NOT "+policyVersion;
 const due="CASE WHEN "+policyEdited+" THEN 0 ELSE min(json_extract(data,'$.nextAt'),COALESCE(json_extract(data,'$.pending.releaseAt'),json_extract(data,'$.nextAt'))) END";
 const rows=await db().prepare(`SELECT id,owner,(${policyEdited}) AS policyEdited FROM records WHERE kind=? AND json_valid(data) AND owner IN (SELECT value FROM json_each(?)) AND json_extract(data,'$.status') IN ('active','snoozed')
  AND json_extract(data,'$.generation') IS (SELECT value FROM keys WHERE key='student-workspace-access:'||records.owner)
  AND (json_extract(data,'$.checkingSince') IS NULL OR json_extract(data,'$.checkingSince')<=?)
  AND (json_extract(data,'$.transport.status') IS NOT 'pending' OR json_extract(data,'$.transport.at')<=?)
  AND ${beforeEndSql} AND ${due}<=? AND ${topic?"json_extract(data,'$.lane')='public-topic'":"json_extract(data,'$.lane') IS NOT 'public-topic'"} ORDER BY ${due},id LIMIT ${topic?1:2}`).bind(KIND,JSON.stringify([...scopes.keys()]),now-leaseMs,now-leaseMs,Math.max(now,Date.now()),now).all<{id:string;owner:string;policyEdited:number}>();
 for(const item of rows.results){
  const auth=await studentWorkspace(scopes.get(item.owner)!);if(auth.mode!=='student'||!studentWatchGrantEnabled(auth.grant))continue;
  const row=await get(auth.grant.scope,KIND,item.id);
  if(!row||!['active','snoozed'].includes(row.status)||row.generation!==auth.grant.generation||inDelivery(row,now)||checking(row,now))continue;
  if(row.nextAt<=now || row.pending?.releaseAt<=now || (row.pending&&item.policyEdited))await checkRow(auth.grant,row,now,result);
 }
 return result;
}

export const tickStudentWatches=(owner:string,now=Date.now(),actors?:readonly string[])=>tickStudentWatchLane(owner,now,false,actors);
export const tickStudentTopicWatches=(owner:string,now=Date.now())=>tickStudentWatchLane(owner,now,true);

export const studentTopicWatchIntent=(text:string)=>/^(?:please\s+)?(?:watch|monitor)\s+public\s+topic:/i.test(text.trim());

// Share the source grammar only. Telegram codes and web approvals have
// independent authorities and must never be interchangeable.
type WatchCommand={decision:RegExpExecArray}|{settings:Data}|string|null;
function watchCommand(input:string,forwarded:boolean,enabled:boolean,validUpdate:boolean):WatchCommand{
 const through=/\s+through (\d{4}-\d{2}-\d{2}) (UTC|[A-Za-z][A-Za-z0-9_+./-]*)$/i.exec(input);
 const message=through?input.slice(0,through.index):input;
 const topicPrefix=studentTopicWatchIntent(message);
 const topic=/^(?:please )?(?:watch|monitor) public topic:\s*(.+?)\s+every\s+(?:(1|one|6|six|24|twenty-four)\s+hours?|(day|one day))(?:(?:\s+and\s+)(?:alert|notify) me here)?$/i.exec(message);
 const hopeAnchorIntent=hopeAnchorPrefix.test(message);
 const hopeAnchor=hopeAnchorRequest.exec(message);
 const google=/^(?:please )?(?:watch|monitor) Google News for\s+(.+?)\s+every\s+(1|6|24)\s+hours?(?:\s+(and alert me here))?$/i.exec(message);
 const googleIntent=/^(?:please )?(?:watch|monitor) Google News\b/i.test(message);
 const govukIntent=/^(?:please )?(?:watch|monitor) GOV\.UK apprenticeship news\b/i.test(message);
 const fixtures=/^(?:please )?(?:watch|monitor) Premier League fixtures for\s+(.+?)\s+every\s+(6|24)\s+hours?(?:\s+(and alert me here))?$/i.exec(message);
 const football=/^(?:please )?(?:watch|monitor) Premier League results for\s+(.+?)\s+every\s+(1|6|24)\s+hours?(?:\s+(and alert me here))?$/i.exec(message)??fixtures;
 const footballIntent=/^(?:please )?(?:watch|monitor) Premier League\b/i.test(message);
 const tube=/^(?:please )?(?:watch|monitor) (?:TfL )?([a-z &-]{2,30}) line status(?: every ((?:5|15|60) minutes?|1 hour))?(?: (and (?:alert|notify) me (?:here|on Telegram)))?$/i.exec(message);
 const deal=/^(?:please )?(?:watch|monitor) (https:\/\/swishbasketball\.co\.uk\/\S+) UK (?:shoe )?size (\d{1,2}(?:\.5)?) at or below £(\d{1,5}(?:\.\d{1,2})?)(?: every (1|6|24) hours?)?(?: (and (?:alert|notify) me (?:here|on Telegram)))?$/i.exec(message)
  ??/^(?:please )?(?:watch|monitor) (https:\/\/hoopsfix\.store\/\S+) (?:UK )?size (S|M|L|XL|XXL) at or below £(\d{1,5}(?:\.\d{1,2})?)(?: every (1|6|24) hours?)?(?: (and (?:alert|notify) me (?:here|on Telegram)))?$/i.exec(message);
 const decision=/^(confirm|cancel) watch ([a-z0-9]{8})[.!]?$/i.exec(input);
 if(!decision&&/^(?:confirm|cancel) watch\b/i.test(input))return 'Send just the exact confirm or cancel code, or review a new watch to change its end date.';
 const capture=/^(?:please )?(?:watch|monitor) (Terence Tao['’]s blog|Student Loans Company news|GOV\.UK apprenticeship news|TechCrunch(?: news)?|YouTube channel \S+|UC[A-Za-z0-9_-]{22}|https?:\/\/\S+)(?: for new (?:public )?uploads)?(?: every (1|6|24) hours?)?(?: (and (?:alert|notify) me (?:here|on Telegram)))?$/i.exec(message);
 const hopeAnchorHome=!!capture&&/^https:\/\/hopeandanchor\.info\/?$/.test(capture[1]);
 if(!decision&&!capture&&!tube&&!deal&&!topicPrefix&&!hopeAnchorIntent&&!googleIntent&&!govukIntent&&!footballIntent&&!/^(?:please )?(?:watch|monitor) (?:Student Loans Company news|GOV\.UK apprenticeship news|TechCrunch(?: news)?|YouTube channel|https?:\/\/)/i.test(message))return null;
 if(!enabled)return 'Public page watches are not enabled in your student workspace.';
 if(!validUpdate)return null;
 if(topicPrefix&&forwarded)return 'Type your public topic request directly in this chat.';
 if((hopeAnchorIntent||hopeAnchorHome)&&forwarded)return 'Type your Hope & Anchor watch request directly in this chat.';
 if(hopeAnchorIntent&&!hopeAnchor)return 'Use “watch Hope & Anchor gigs every 6 hours and alert me here” to review a venue watch.';
 if(googleIntent&&forwarded)return 'Type your Google News watch request directly in this chat.';
 if(govukIntent&&forwarded)return 'Type your GOV.UK apprenticeship news watch request directly in this chat.';
 if(footballIntent&&forwarded)return 'Type your Premier League watch request directly in this chat.';
 if(topicPrefix&&!topic)return 'Use “watch public topic: student finance every 6 hours” and add “and alert me here” if you want Telegram alerts.';
 if(googleIntent&&!google)return 'Use “watch Google News for Blackpink concert London every 6 hours and alert me here” to review a query watch.';
 if(govukIntent&&!capture)return 'Use “watch GOV.UK apprenticeship news every 6 hours and alert me here” to review the fixed feed.';
 if(footballIntent&&!football)return /\bfixtures\b/i.test(message)?'Use “watch Premier League fixtures for Chelsea every 6 hours and alert me here” to review a fixture watch.':'Use “watch Premier League results for Chelsea every 6 hours and alert me here” to review a team watch.';
 if(decision)return {decision};
 if(!deal&&/^(?:please )?(?:watch|monitor) https:\/\/hoopsfix\.store\//i.test(message))return 'Use the Hoopsfix product link with the size selected, for example “watch [Hoopsfix link] size XL at or below £25 every 6 hours and alert me here”.';
 if(!deal&&/^(?:please )?(?:watch|monitor) https:\/\/swishbasketball\.co\.uk\//i.test(message))return 'Include the selected variant URL, UK size and GBP target, for example “watch [SwiSh variant URL] UK size 9 at or below £55 every 6 hours and alert me here”.';
 if(!capture&&!tube&&!deal&&!topic&&!google&&!football&&!hopeAnchor)return studentWatchCoverage+' Try “watch https://www.gov.uk/student-finance every 6 hours and alert me here”.';
 const target=hopeAnchor?studentFeedUrl(hopeAnchorSource,undefined)!:topic?topic[1]:google?google[1]:football?football[1]:deal?deal[1]:tube?tube[1]:capture![1].replace(/^YouTube channel\s+/i,'');
 const youtubeVideo=capture?youtubeWatchVideoUrl(target):null;
 if(youtubeVideo&&forwarded)return 'Type the YouTube watch request directly in this chat.';
 if(youtubeVideo&&!/^YouTube channel\s+/i.test(capture?.[1]??'')&&!/\sfor new (?:public )?uploads(?:\s|$)/i.test(message))
  return 'To follow the channel that posted this video, send “watch [YouTube video link] for new uploads every 6 hours”. Add “and alert me here” for Telegram alerts.';
 const wordpress=studentFeedUrl('wordpress-posts',target),techcrunch=studentFeedUrl('techcrunch-news',target),lemmy=studentLemmyUrl(target);
 const source=hopeAnchor||hopeAnchorHome?{source:hopeAnchorSource,...(hopeAnchor?.[1]?{phrase:hopeAnchor[1]}:{})}:topic?{source:'public-topic',query:topic[1]}:google?{source:'google-news',query:google[1]}:football?{source:fixtures?fixtureSource:'premier-league-results',teamName:football[1]}:deal?{source:'retail-price',url:deal[1],size:deal[2].toUpperCase(),target:deal[3],region:'GB',currency:'GBP'}:tube?{source:'tfl-line',url:target}:lemmy?{source:'lemmy-community',url:lemmy}:techcrunch||/^TechCrunch(?: news)?$/i.test(capture![1])?{source:'techcrunch-news'}:/^GOV\.UK apprenticeship news$/i.test(capture![1])?{source:'govuk-apprenticeships'}:wordpress||/^Terence Tao['’]s blog$/i.test(target)?{source:'wordpress-posts',...(wordpress?{url:wordpress}:{})}:/^Student Loans Company news$/i.test(capture![1])?{source:'slc-news'}:
  /^YouTube channel\s+/i.test(capture![1])||studentChannelId(target)||youtubeVideo?{source:'youtube-uploads',url:target}:{url:target};
 const named=google??football;
 const hopePeriod=hopeAnchor?.[2]?.toLowerCase();
 const hours=hopeAnchor?(hopePeriod==='day'?24:hopePeriod==='hour'?1:parseInt(hopePeriod||'6',10)):topic?(topic[3]?24:/^(?:one|1)$/i.test(topic[2])?1:/^(?:six|6)$/i.test(topic[2])?6:24):named?Number(named[2]):deal?Number(deal[4]||6):tube?(tube[2]?.toLowerCase()==='1 hour'?1:parseInt(tube[2]||'15',10)/60):Number(capture![2]||6);
 return {settings:{...source,hours,...(through?{endDate:through[1],endZone:through[2]}:{}),telegram:hopeAnchor?!!hopeAnchor[3]:topic?/\band (?:alert|notify) me here$/i.test(message):named?!!named[3]:deal?!!deal[5]:!!(tube??capture)![3]}};
}

export type ChatWatchReview=Omit<StudentWatchReview,'channel'>&{telegram:boolean;expiresAt:number;watchId:string};
export async function reviewChatWatch(g:StudentGrant,command:string,telegram:boolean):Promise<ChatWatchReview>{
 const parsed=watchCommand(command,false,studentWatchGrantEnabled(g),true);
 if(!parsed||typeof parsed==='string'||'decision' in parsed){
  const hint=typeof parsed==='string'?parsed.replaceAll('and alert me here','and alert me on Telegram'):
   'Choose a supported page or a source. Try “Watch Google News for London gigs every 6 hours”.';
  throw new HttpError(400,hint);
 }
 // An alert here means the workspace. Only an explicit Telegram request
 // may ask the existing reader to resolve a private destination.
 if(parsed.settings.source==='public-topic'&&!studentTopicWatchesEnabled())
  throw new HttpError(400,'Public topic search isn’t enabled. Try “Watch Google News for London gigs daily” to check news coverage instead.');
 if(parsed.settings.telegram)throw new HttpError(400,'Choose one destination for this watch.');
 const {review:{channel,...review},watchId,expiresAt}=await reviewWatchInput(g,{...parsed.settings,telegram},undefined,Date.now(),true);
 await access(g);
 return {...review,telegram:!!channel,watchId,expiresAt};
}

/** A one-turn watch proposal remains bound to the reviewed source and this individual chat. */
export async function studentWatchChat(g:StudentGrant,binding:StudentDeliveryBinding,updateId:number,text:string,forwarded=false):Promise<string|null>{
 const input=text.trim();
 const parsed=watchCommand(input,forwarded,studentWatchGrantEnabled(g),Number.isSafeInteger(updateId));
 if(!parsed||typeof parsed==='string')return parsed;
 const key='student-public-watch-review:'+g.scope;
 const guard=gate(g,binding),at=Date.now();
 if('decision' in parsed){
  const {decision}=parsed;
  if(forwarded)return 'Type the watch confirmation or cancellation code directly in this chat.';
  const raw=await keyGet(key);
  if(!raw)return 'That watch review is unavailable. Send the page again.';
  const stored=JSON.parse(raw) as {code:string;token:string;binding:string;expires:number;update:number;claim?:string};
  if(stored.claim||stored.code!==decision[2].toLowerCase()||stored.binding!==binding.version||stored.expires<=at||stored.update>=updateId)return 'That watch review is unavailable. Send the page again.';
  if(decision[1].toLowerCase()==='cancel'){
   const res=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql).bind(JSON.stringify({binding:binding.version,update:updateId}),at,key,raw,...guard.bindings).run();
   return res.meta.changes?'Watch review cancelled.':'That watch review changed.';
  }
  let fence=raw,searchReview=false,footballReview=false;
  try{const proposal=JSON.parse(await unseal(stored.token,aad(g)+':review')) as Proposal;footballReview=footballSource(proposal.source);searchReview=proposal.source==='public-topic'||proposal.source==='google-news'||footballReview;}catch{return 'That watch review is unavailable. Send the page again.';}
  if(searchReview){
   fence=JSON.stringify({...stored,claim:crypto.randomUUID()});
   const claimed=await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql).bind(fence,at,key,raw,...guard.bindings).run();
   if(!claimed.meta.changes)return 'That watch review changed.';
  }
  try{
   const watch=await confirmStudentWatch(g,stored.token,binding,at,{sql:' AND (SELECT value FROM keys WHERE key=?)=?',bindings:[key,fence]});
   if(searchReview)await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql).bind(JSON.stringify({binding:binding.version,update:updateId}),Date.now(),key,fence,...guard.bindings).run();
   return watch.status==='active'?(watch.lemmy?'Watching '+watch.lemmy.title+' on Lemmy.World every '+watchInterval(watch.hours)+'. The first successful check sets a quiet baseline.':watch.football?'Watching '+footballName(watch.source)+' for '+watch.football.name+' every '+watchInterval(watch.hours)+'. The first successful check sets a quiet baseline.':watch.source==='public-topic'?'Watching public topic “'+watch.query+'” every '+watchInterval(watch.hours)+'. The first successful search sets the baseline.':watch.source==='google-news'?'Watching Google News for “'+watch.query+'” every '+watchInterval(watch.hours)+'. The first successful check sets a quiet baseline.':watch.source===hopeAnchorSource?'Watching Hope & Anchor listings'+(watch.phrase?' matching “'+watch.phrase+'”':'')+' every '+watchInterval(watch.hours)+'. The first successful check sets a quiet baseline.':watch.source==='govuk-apprenticeships'?'Watching GOV.UK apprenticeship news every '+watchInterval(watch.hours)+'. The first successful check sets a quiet baseline.':'Watching '+watch.url+'. The first successful read sets the baseline.'):'That watch is '+watch.status+'.';
  }catch(error){
   if(searchReview)await db().prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?'+guard.sql).bind(JSON.stringify({binding:binding.version,update:updateId}),Date.now(),key,fence,...guard.bindings).run();
   if(error instanceof HttpError&&error.status===409)return error.message;
   if(footballReview&&error instanceof HttpError&&[429,503].includes(error.status))return error.message+' Start a fresh watch review when the source is available.';
   throw error;
  }
 }
 let review:StudentWatchReview;
 try{review=await reviewStudentWatch(g,parsed.settings,binding,at);}
 catch(e){if(e instanceof HttpError)return e.message;throw e;}
 const code=crypto.randomUUID().slice(0,8);
 const stored=JSON.stringify({code,token:review.token,binding:binding.version,expires:at+600_000,update:updateId});
 const res=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1${guard.sql}
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE COALESCE(json_extract(keys.value,'$.update'),-1)<? OR json_extract(keys.value,'$.binding') IS NOT ?`)
  .bind(key,stored,at,...guard.bindings,updateId,binding.version).run();
 if(!res.meta.changes)return 'A newer watch review is waiting.';
 const verifiedYouTube=review.youtubeVideo?'future YouTube uploads from '+review.url+' (verified from '+review.youtubeVideo.url+')':null;
 const startStatus=review.source===hopeAnchorSource?'':review.source==='youtube-uploads'&&review.youtubeMode==='push'?'YouTube must verify the push subscription before monitoring starts. New uploads received after verification can alert at the next check.':'The first check is silent.';
 return 'Review '+(verifiedYouTube??(review.lemmy?review.lemmy.title+' on Lemmy.World ('+review.url+')':review.football?footballName(review.source)+' for '+review.football.name+' ('+review.football.season+'/'+(review.football.season+1)+')':review.source==='public-topic'?'public topic “'+review.query+'”':review.source==='google-news'?'Google News query “'+review.query+'”':review.source===hopeAnchorSource?'Hope & Anchor listings'+(review.phrase?' matching “'+review.phrase+'”':'')+' ('+review.url+')':review.source==='govuk-apprenticeships'?'GOV.UK apprenticeship news ('+review.url+')':review.url))+' every '+watchInterval(review.hours)+(review.source?'. ':' for a change in visible text. ')+review.coverage+(review.end?' Watch through '+review.end.date+' in '+review.end.zone+'. Checks and alerts stop at '+new Date(review.end.at).toISOString()+'.':'')+' '+(review.channel?'Send one change alert to this private chat ending in '+review.chatSuffix+'.':'Show changes in your workspace.')+(startStatus?' '+startStatus:'')+' Reply “confirm watch '+code+'” or “cancel watch '+code+'”.';
}
