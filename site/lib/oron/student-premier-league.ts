import {HttpError} from './auth';
import {readBounded} from './public-page-watch';
import {reserveMonitorRead} from './monitor-limits';
import {db,keyGet} from './store';
import {studentGrantCurrent,type StudentGrant} from './student-workspace';

const origin='https://api.openligadb.de';
const cacheTtlMs=20_000;
const cacheLimit=64;
const maxPayloadBytes=900_000;
const maxMatches=100;
const maxSeasonResults=40;
const maxFixtureHistory=80;
const fixtureSnapshotTtlMs=6*60*60_000;
const upstream=()=>new HttpError(503,'OpenLigaDB could not verify current Premier League results. Try again shortly.');
const unavailable=()=>new HttpError(404,'Premier League results are unavailable.');
const limited=()=>new HttpError(429,'Too many football checks. Try again in a minute.');

type Json=Record<string,unknown>;
type RosterTeam={id:number;name:string;aliases:string[]};
export type PremierLeagueTeam={id:number;name:string;season:number};
export type PremierLeagueResult={kind:'FootballFinal';id:string;url:string;title:string;playedAt:number;home:string;away:string;homeGoals:number;awayGoals:number;correction?:boolean};
export type PremierLeagueFixture={kind:'FootballFixture';id:string;url:string;title:string;round:number;kickoffAt:number;home:string;away:string;change?:'added'|'updated';previous?:{round:number;kickoffAt:number;home:string;away:string}};
type RoundResult={round:number;result:PremierLeagueResult};
type Baseline={version:1;teamId:number;season:number;round:number;markers:Record<string,string>;results:RoundResult[]};
type PublicFixtureRow={id:string;round:number;kickoffAt:number;homeId:number;awayId:number;home:string;away:string;finished:boolean};
type FixtureRound={round:number;marker:string;matches:PublicFixtureRow[]};
type FixtureBaseline={version:1;kind:'fixtures';teamId:number;season:number;round:number;rounds:number[];markers:Record<string,string>;history:PremierLeagueFixture[]};
type FixtureSnapshot={season:number;round:number;checkedAt:number;markers:Record<string,string>;rounds:FixtureRound[]};

// Public provider payloads are shared across students; never put a grant, query or private row in this cache.
const publicCachePrefix='student-premier-league-public-cache:';
const fixtureSnapshotPrefix='student-premier-league-fixture-snapshot:';
export const premierLeagueSourceTitle='Premier League results · OpenLigaDB';
export const premierLeagueAttribution='OpenLigaDB data is available under the Open Database Licence (ODbL 1.0).';

function isObject(value:unknown):value is Json{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function text(value:unknown,max=120){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))return null;
 const normalized=value.trim().replace(/\s+/gu,' ');
 return normalized&&normalized.length<=max?normalized:null;
}
function normalizedTeam(value:string){
 return value.normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase('en-GB')
  .replace(/\b(?:a?fc|f\.c\.)\b/gu,' ').replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/gu,' ');
}
function seasonOf(now:number){const date=new Date(now);return date.getUTCFullYear()-(date.getUTCMonth()<6?1:0);}
function permittedPath(path:string){
 return /^\/getavailableteams\/pl\/20\d\d$/.test(path)||path==='/getcurrentgroup/pl'||
  /^\/getlastchangedate\/pl\/20\d\d\/[1-9]\d?$/.test(path)||/^\/getmatchdata\/pl\/20\d\d\/[1-9]\d?$/.test(path);
}
async function current(grant:StudentGrant,allowed?:()=>boolean|Promise<boolean>){
 return (!allowed||await allowed())&&await studentGrantCurrent(grant);
}
async function cachedPublic(path:string,now:number){
 const key=publicCachePrefix+path,raw=await keyGet(key);
 if(!raw)return undefined;
 try{
  const entry=JSON.parse(raw) as {expires?:number;payload?:unknown};
  if(Number.isSafeInteger(entry.expires)&&Number(entry.expires)>now&&Object.hasOwn(entry,'payload'))return entry.payload;
 }catch{}
 await db().prepare('DELETE FROM keys WHERE key=?').bind(key).run();
 return undefined;
}
function beforeDeadline(deadline?:AbortSignal){
 if(!deadline)return new Promise<never>(()=>{});
 if(deadline.aborted)return Promise.reject(upstream());
 return new Promise<never>((_resolve,reject)=>deadline.addEventListener('abort',()=>reject(upstream()),{once:true}));
}
async function settled<T>(tasks:Promise<T>[]):Promise<T[]>{
 const values=await Promise.allSettled(tasks),failed=values.find(item=>item.status==='rejected');
 if(failed?.status==='rejected')throw failed.reason;
 return values.map(item=>item.status==='fulfilled'?item.value:undefined as never);
}
async function cachePublic(path:string,payload:unknown,now:number){
 const key=publicCachePrefix+path,value=JSON.stringify({expires:now+cacheTtlMs,payload});
 if(new TextEncoder().encode(value).length>maxPayloadBytes)return;
 await db().prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key,value,now).run();
 await db().prepare('DELETE FROM keys WHERE key IN (SELECT key FROM keys WHERE key GLOB ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?)')
  .bind(publicCachePrefix+'*',cacheLimit).run();
}
async function readPublic(grant:StudentGrant,path:string,now:number,allowed?:()=>boolean|Promise<boolean>,deadline?:AbortSignal,force=false):Promise<unknown>{
 if(!permittedPath(path))throw upstream();
 if(deadline?.aborted)throw upstream();
 if(!await current(grant,allowed))throw unavailable();
 const url=origin+path,cached=force?undefined:await cachedPublic(path,now);
 if(cached!==undefined){if(deadline?.aborted)throw upstream();if(!await current(grant,allowed))throw unavailable();return cached;}
 if(!await reserveMonitorRead('football',now,grant.scope))throw limited();
 let response:Response;
 try{response=await fetch(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'OronWatch/1.0 (+https://github.com/bede-lau/Oron/issues)'},credentials:'omit',cache:'no-store',redirect:'manual',referrerPolicy:'no-referrer',signal:deadline?AbortSignal.any([deadline,AbortSignal.timeout(8_000)]):AbortSignal.timeout(8_000)});}
 catch{throw upstream();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw upstream();}
 if(!response.ok||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw upstream();}
 let parsed:unknown;
 try{parsed=JSON.parse(await readBounded(response,maxPayloadBytes));}catch{throw upstream();}
 if(deadline?.aborted)throw upstream();
 if(!await current(grant,allowed))throw unavailable();
 try{await cachePublic(path,parsed,now);}catch{}
 return parsed;
}
function validFixtureSnapshot(value:unknown,season:number):value is FixtureSnapshot{
 if(!isObject(value)||value.season!==season||!Number.isSafeInteger(value.round)||Number(value.round)<1||Number(value.round)>38||
   !Number.isSafeInteger(value.checkedAt)||!isObject(value.markers)||!Array.isArray(value.rounds)||value.rounds.length<1||value.rounds.length>2)return false;
 const seen=new Set<number>(),markers=value.markers;
 for(const round of value.rounds){
  if(!isObject(round)||!Number.isSafeInteger(round.round)||Number(round.round)<1||Number(round.round)>38||seen.has(Number(round.round))||
   typeof round.marker!=='string'||!Array.isArray(round.matches)||round.matches.length>maxMatches)return false;
  try{changedMarker(round.marker);}catch{return false;}
  for(const match of round.matches){
   if(!isObject(match)||typeof match.id!=='string'||!new RegExp('^pl:'+season+':\\d+$').test(match.id)||match.round!==round.round||
    !Number.isSafeInteger(match.kickoffAt)||!Number.isSafeInteger(match.homeId)||Number(match.homeId)<=0||!Number.isSafeInteger(match.awayId)||Number(match.awayId)<=0||
    typeof match.finished!=='boolean'||!text(match.home,100)||!text(match.away,100))return false;
  }
  seen.add(Number(round.round));
 }
 return value.rounds.every(round=>markers[String((round as FixtureRound).round)]===(round as FixtureRound).marker);
}
async function readFixtureSnapshotCache(season:number):Promise<FixtureSnapshot|null>{
 const raw=await keyGet(fixtureSnapshotPrefix+season);
 if(!raw)return null;
 try{
  const entry=JSON.parse(raw) as {snapshot?:unknown};
  // Even an expired but valid snapshot supplies marker/match baselines. It is
  // only returned directly by fixtureSnapshot while its six-hour TTL is live.
  if(validFixtureSnapshot(entry.snapshot,season))return entry.snapshot;
 }catch{}
 return null;
}
async function writeFixtureSnapshotCache(snapshot:FixtureSnapshot){
 const value=JSON.stringify({expires:snapshot.checkedAt+fixtureSnapshotTtlMs,snapshot});
 if(new TextEncoder().encode(value).length>maxPayloadBytes)throw upstream();
 await db().prepare("INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE COALESCE(CAST(json_extract(keys.value,'$.snapshot.checkedAt') AS INTEGER),0)<=excluded.updated_at")
  .bind(fixtureSnapshotPrefix+snapshot.season,value,snapshot.checkedAt).run();
}
function rosterPayload(value:unknown):RosterTeam[]{
 if(!Array.isArray(value)||value.length!==20)throw upstream();
 const teams:RosterTeam[]=[],ids=new Set<number>();
 for(const entry of value){
  if(!isObject(entry)||!Number.isSafeInteger(entry.teamId)||Number(entry.teamId)<=0||ids.has(Number(entry.teamId)))throw upstream();
  const name=text(entry.teamName,100);if(!name)throw upstream();
  const short=text(entry.shortName,100),aliases=[name,...(short?[short]:[])];
  teams.push({id:Number(entry.teamId),name,aliases});ids.add(Number(entry.teamId));
 }
 return teams.sort((a,b)=>a.name.localeCompare(b.name,'en-GB'));
}
async function loadRoster(grant:StudentGrant,now:number){
 const season=seasonOf(now),value=await readPublic(grant,'/getavailableteams/pl/'+season,now);
 return {season,teams:rosterPayload(value)};
}

/** Current Premier League roster; only public team IDs and names leave the provider adapter. */
export async function premierLeagueTeams(grant:StudentGrant,now=Date.now()){
 const {season,teams}=await loadRoster(grant,now);
 return {season,teams:teams.map(({id,name})=>({id,name})),checkedAt:Date.now()};
}

/** Resolve one exact selected team ID or one unique normalized team phrase. */
export async function premierLeagueTeam(grant:StudentGrant,input:unknown,now=Date.now()):Promise<PremierLeagueTeam>{
 if(!isObject(input)||Object.keys(input).some(key=>!['id','phrase'].includes(key))||('id'in input)===( 'phrase'in input))throw new HttpError(400,'Choose one Premier League team.');
 const {season,teams}=await loadRoster(grant,now);
 let found:RosterTeam|undefined;
 if('id'in input){
  if(!Number.isSafeInteger(input.id)||Number(input.id)<=0)throw new HttpError(400,'Choose one Premier League team.');
  found=teams.find(team=>team.id===input.id);
 }else{
  const phrase=text(input.phrase,100);
  if(!phrase||phrase.length<2)throw new HttpError(400,'Choose one Premier League team.');
  const needle=normalizedTeam(phrase);
  const matches=teams.filter(team=>team.aliases.some(alias=>normalizedTeam(alias)===needle));
  if(matches.length!==1)throw new HttpError(400,'Choose one exact Premier League team name.');
  found=matches[0];
 }
 if(!found)throw new HttpError(400,'Choose one current Premier League team.');
 if(!await studentGrantCurrent(grant))throw unavailable();
 return {id:found.id,name:found.name,season};
}

function groupOrder(value:unknown){
 if(!isObject(value)||!Number.isSafeInteger(value.groupOrderID)||Number(value.groupOrderID)<1||Number(value.groupOrderID)>38)throw upstream();
 return Number(value.groupOrderID);
}
function changedMarker(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?$/.test(value))throw upstream();
 return value;
}
function timestamp(value:unknown){
 if(typeof value!=='string'||!/^(20\d\d|21\d\d)-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value))return NaN;
 const at=Date.parse(value);
 return Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===value.slice(0,10)?at:NaN;
}
function fixtureMatches(value:unknown,season:number,round:number):PublicFixtureRow[]{
 if(!Array.isArray(value)||value.length>maxMatches)throw upstream();
 const rows:PublicFixtureRow[]=[],ids=new Set<number>();
 for(const entry of value){
  if(!isObject(entry)||!Number.isSafeInteger(entry.matchID)||Number(entry.matchID)<=0||ids.has(Number(entry.matchID))||
    entry.leagueName!=='Premier League '+season+'/'+(season+1)||!isObject(entry.group)||entry.group.groupOrderID!==round||typeof entry.matchIsFinished!=='boolean')throw upstream();
  const kickoffAt=timestamp(entry.matchDateTimeUTC),home=entry.team1,away=entry.team2;
  if(!Number.isFinite(kickoffAt)||!isObject(home)||!isObject(away)||!Number.isSafeInteger(home.teamId)||Number(home.teamId)<=0||
    !Number.isSafeInteger(away.teamId)||Number(away.teamId)<=0||home.teamId===away.teamId)throw upstream();
  const homeName=text(home.teamName,100),awayName=text(away.teamName,100);if(!homeName||!awayName)throw upstream();
  const matchId=Number(entry.matchID);ids.add(matchId);
  // Shared cache holds only a minimal public fixture projection; scores, goals and player data are discarded.
  rows.push({id:'pl:'+season+':'+matchId,round,kickoffAt,homeId:Number(home.teamId),awayId:Number(away.teamId),home:homeName,away:awayName,finished:entry.matchIsFinished});
 }
 return rows;
}
async function fixtureSnapshot(grant:StudentGrant,season:number,now:number,allowed?:()=>boolean|Promise<boolean>,freshAfter?:number):Promise<FixtureSnapshot>{
 const cached=await readFixtureSnapshotCache(season);
 if(cached&&cached.checkedAt+fixtureSnapshotTtlMs>now&&(!Number.isFinite(freshAfter)||cached.checkedAt>=freshAfter!))return cached;
 const deadline=AbortSignal.timeout(12_000),currentGroup=groupOrder(await Promise.race([
  readPublic(grant,'/getcurrentgroup/pl',now,allowed,deadline),beforeDeadline(deadline),
 ]));
 const rounds=[...new Set([currentGroup,Math.min(currentGroup+1,38)])];
 const markerValues=await settled(rounds.map(round=>Promise.race([
  readPublic(grant,'/getlastchangedate/pl/'+season+'/'+round,now,allowed,deadline),beforeDeadline(deadline),
 ])));
 const markerRows=rounds.map((round,index)=>[String(round),changedMarker(markerValues[index])] as const),markers=Object.fromEntries(markerRows);
 const previous=new Map((cached?.rounds??[]).map(round=>[round.round,round]));
 const data=await settled(rounds.map(round=>{
  const marker=markers[String(round)],old=previous.get(round);
  if(old?.marker===marker)return Promise.resolve(old.matches);
  return Promise.race([
   readPublic(grant,'/getmatchdata/pl/'+season+'/'+round,now,allowed,deadline,true).then(value=>fixtureMatches(value,season,round)),
   beforeDeadline(deadline),
  ]);
 }));
 const snapshot:FixtureSnapshot={season,round:currentGroup,checkedAt:now,markers,rounds:rounds.map((round,index)=>({round,marker:markers[String(round)],matches:data[index]}))};
 if(!await current(grant,allowed))throw unavailable();
 await writeFixtureSnapshotCache(snapshot);
 return snapshot;
}
function matchResults(value:unknown,team:PremierLeagueTeam,season:number,round:number,now:number):PremierLeagueResult[]{
 if(!Array.isArray(value)||value.length>maxMatches)throw upstream();
 const results:PremierLeagueResult[]=[];
 for(const entry of value){
  if(!isObject(entry)||!Number.isSafeInteger(entry.matchID)||Number(entry.matchID)<=0||entry.leagueName!=='Premier League '+season+'/'+(season+1)||
    !isObject(entry.group)||entry.group.groupOrderID!==round||typeof entry.matchIsFinished!=='boolean')throw upstream();
  const playedAt=timestamp(entry.matchDateTimeUTC),home=entry.team1,away=entry.team2;
  if(!Number.isFinite(playedAt)||!isObject(home)||!isObject(away)||!Number.isSafeInteger(home.teamId)||Number(home.teamId)<=0||
    !Number.isSafeInteger(away.teamId)||Number(away.teamId)<=0||home.teamId===away.teamId)throw upstream();
  const homeName=text(home.teamName,100),awayName=text(away.teamName,100);if(!homeName||!awayName)throw upstream();
  if(Number(home.teamId)!==team.id&&Number(away.teamId)!==team.id)continue;
  if(!entry.matchIsFinished)continue;
  if(playedAt>now)throw upstream();
  const finals=Array.isArray(entry.matchResults)?entry.matchResults.filter(result=>isObject(result)&&result.resultTypeKind==='After90Minutes'):[];
  if(finals.length===0)continue;
  if(finals.length!==1)throw upstream();
  const score=finals[0];
  if(!Number.isSafeInteger(score.pointsTeam1)||Number(score.pointsTeam1)<0||!Number.isSafeInteger(score.pointsTeam2)||Number(score.pointsTeam2)<0)throw upstream();
  const matchId=Number(entry.matchID),homeGoals=Number(score.pointsTeam1),awayGoals=Number(score.pointsTeam2);
  results.push({kind:'FootballFinal',id:'pl:'+season+':'+matchId,url:origin+'/getmatchdata/'+matchId,
   title:'Full time: '+homeName+' '+homeGoals+'–'+awayGoals+' '+awayName,playedAt,home:homeName,away:awayName,homeGoals,awayGoals});
 }
 return results;
}
function readFixtureBaseline(previous:string|null|undefined,team:PremierLeagueTeam):FixtureBaseline|null{
 if(previous==null)return null;
 try{
  if(previous.length>100_000)return null;
  const value=JSON.parse(previous) as FixtureBaseline;
  if(value?.version!==1||value.kind!=='fixtures'||value.teamId!==team.id||value.season!==team.season||!Number.isSafeInteger(value.round)||
   !Array.isArray(value.rounds)||value.rounds.length<1||value.rounds.length>2||value.rounds.some(round=>!Number.isSafeInteger(round)||round<1||round>38)||
   !isObject(value.markers)||!Array.isArray(value.history)||value.history.length>maxFixtureHistory||
   value.history.some(item=>!item||item.kind!=='FootballFixture'||typeof item.id!=='string'||typeof item.url!=='string'||!Number.isSafeInteger(item.round)||
    item.round<1||item.round>38||!Number.isSafeInteger(item.kickoffAt)||!text(item.home,100)||!text(item.away,100)))throw upstream();
  return value;
 }catch{throw upstream();}
}
function fixtureView(row:PublicFixtureRow):PremierLeagueFixture{
 return {kind:'FootballFixture',id:row.id,url:origin+'/getmatchdata/'+row.id.slice(row.id.lastIndexOf(':')+1),
  title:row.home+' vs '+row.away,round:row.round,kickoffAt:row.kickoffAt,home:row.home,away:row.away};
}
function readBaseline(previous:string|null|undefined,team:PremierLeagueTeam):Baseline|null{
 if(previous==null)return null;
 try{
  if(previous.length>100_000)return null;
  const value=JSON.parse(previous) as Baseline;
  if(value?.version!==1||value.teamId!==team.id||value.season!==team.season||!Number.isSafeInteger(value.round)||
   !value.markers||typeof value.markers!=='object'||!Array.isArray(value.results)||value.results.length>maxSeasonResults||
   value.results.some(item=>!item||!Number.isSafeInteger(item.round)||item.round<1||item.round>60||!isObject(item.result)||item.result.kind!=='FootballFinal'||
    typeof item.result.id!=='string'||typeof item.result.url!=='string'||!Number.isFinite(item.result.playedAt)||!Number.isSafeInteger(item.result.homeGoals)||!Number.isSafeInteger(item.result.awayGoals)))throw upstream();
  return value;
 }catch{throw upstream();}
}

/** Recheck only the current and previous exact rounds after their cheap public change markers move. */
export async function observeStudentPremierLeague(
 grant:StudentGrant,team:PremierLeagueTeam,previous:string|null|undefined,now=Date.now(),allowed?:()=>boolean|Promise<boolean>
):Promise<{baseline:string;changes:PremierLeagueResult[];latest:PremierLeagueResult[]}>{
 if(!Number.isSafeInteger(team?.id)||team.id<=0||!Number.isSafeInteger(team?.season)||team.season!==seasonOf(now)||!text(team?.name,100)||!await current(grant,allowed))throw unavailable();
 const prior=readBaseline(previous,team);
 const deadline=AbortSignal.timeout(12_000);
 const currentGroup=groupOrder(await Promise.race([readPublic(grant,'/getcurrentgroup/pl',now,allowed,deadline),beforeDeadline(deadline)]));
 const rounds=currentGroup>1?[currentGroup,currentGroup-1]:[currentGroup];
 const markerValues=await settled(rounds.map(round=>Promise.race([readPublic(grant,'/getlastchangedate/pl/'+team.season+'/'+round,now,allowed,deadline),beforeDeadline(deadline)])));
 const markerRows=rounds.map((round,index)=>[String(round),changedMarker(markerValues[index])] as const);
 const markers=Object.fromEntries(markerRows);
 const same=prior&&prior.round===currentGroup&&rounds.every(round=>prior.markers[String(round)]===markers[String(round)]);
 if(same){
  if(!await current(grant,allowed))throw unavailable();
  return {baseline:previous!,changes:[],latest:prior.results.filter(item=>rounds.includes(item.round)).map(item=>item.result).sort((a,b)=>b.playedAt-a.playedAt)};
 }
 const pulled:RoundResult[]=[],payload=await settled(rounds.map(round=>Promise.race([readPublic(grant,'/getmatchdata/pl/'+team.season+'/'+round,now,allowed,deadline),beforeDeadline(deadline)])));
 for(const [index,round] of rounds.entries())pulled.push(...matchResults(payload[index],team,team.season,round,now).map(result=>({round,result})));
 const before=new Map((prior?.results??[]).map(item=>[item.result.id,item.result]));
 const currentById=new Map(pulled.map(item=>[item.result.id,item]));
 // A temporarily absent provider row must not erase an already verified result from one of the two covered rounds.
 if(prior)for(const item of prior.results)if(rounds.includes(item.round)&&!currentById.has(item.result.id))currentById.set(item.result.id,item);
 const latestRows=[...currentById.values()].sort((a,b)=>b.result.playedAt-a.result.playedAt).slice(0,maxMatches*2);
 const changes:PremierLeagueResult[]=[];
 const ledger=new Map((prior?.results??[]).map(item=>[item.result.id,item]));
 const latest:PremierLeagueResult[]=[];
 for(const item of latestRows){
  const old=before.get(item.result.id),scoreChanged=!!old&&(old.homeGoals!==item.result.homeGoals||old.awayGoals!==item.result.awayGoals||old.home!==item.result.home||old.away!==item.result.away);
  const visible=scoreChanged||old?.correction?{...item.result,correction:true}:item.result;
  latest.push(visible);ledger.set(item.result.id,{round:item.round,result:visible});
  // If the provider rolls its current-round pointer backward, newly visible
  // older finals seed the ledger quietly instead of looking like fresh news.
  if(prior&&!old&&currentGroup>=prior.round)changes.push(item.result);
  else if(prior&&scoreChanged)changes.push({...item.result,correction:true});
 }
 const results=[...ledger.values()].sort((a,b)=>b.result.playedAt-a.result.playedAt).slice(0,maxSeasonResults);
 const baseline:Baseline={version:1,teamId:team.id,season:team.season,round:currentGroup,markers,results};
 if(!await current(grant,allowed))throw unavailable();
 return {baseline:JSON.stringify(baseline),changes,latest};
}

/** Observe only upcoming fixtures for one selected team, without mixing result-watch history. */
export async function observeStudentPremierLeagueFixtures(
 grant:StudentGrant,team:PremierLeagueTeam,previous:string|null|undefined,now=Date.now(),allowed?:()=>boolean|Promise<boolean>,freshAfter?:number
):Promise<{baseline:string;changes:PremierLeagueFixture[];latest:PremierLeagueFixture[];checkedAt:number}>{
 if(!Number.isSafeInteger(team?.id)||team.id<=0||!Number.isSafeInteger(team?.season)||team.season!==seasonOf(now)||!text(team?.name,100)||!await current(grant,allowed))throw unavailable();
 const prior=readFixtureBaseline(previous,team),snapshot=await fixtureSnapshot(grant,team.season,now,allowed,freshAfter);
 const rounds=snapshot.rounds.map(round=>round.round),currentRows=snapshot.rounds.flatMap(round=>round.matches)
  .filter(row=>(row.homeId===team.id||row.awayId===team.id)&&!row.finished&&row.kickoffAt>now);
 const currentById=new Map<string,PublicFixtureRow>();
 for(const row of currentRows){
  const existing=currentById.get(row.id);
  if(existing&&(existing.round!==row.round||existing.kickoffAt!==row.kickoffAt||existing.home!==row.home||existing.away!==row.away))throw upstream();
  currentById.set(row.id,row);
 }
 const before=new Map((prior?.history??[]).map(item=>[item.id,item])),changes:PremierLeagueFixture[]=[],latest:PremierLeagueFixture[]=[];
 for(const row of [...currentById.values()].sort((a,b)=>a.kickoffAt-b.kickoffAt)){
  const fixture=fixtureView(row);latest.push(fixture);
  const old=before.get(row.id);
  if(!old){
   if(prior&&prior.rounds.includes(row.round)&&prior.markers[String(row.round)]!==snapshot.markers[String(row.round)])changes.push({...fixture,change:'added'});
   continue;
  }
  if(old.round!==row.round||old.kickoffAt!==row.kickoffAt||old.home!==row.home||old.away!==row.away){
   changes.push({...fixture,change:'updated',previous:{round:old.round,kickoffAt:old.kickoffAt,home:old.home,away:old.away}});
  }
 }
 const history=new Map((prior?.history??[]).map(item=>[item.id,item]));
 for(const round of snapshot.rounds)for(const row of round.matches){
  if(row.homeId!==team.id&&row.awayId!==team.id)continue;
  history.set(row.id,fixtureView(row));
 }
 const sortedHistory=[...history.values()].sort((a,b)=>b.kickoffAt-a.kickoffAt).slice(0,maxFixtureHistory);
 const baseline:FixtureBaseline={version:1,kind:'fixtures',teamId:team.id,season:team.season,round:snapshot.round,rounds,markers:snapshot.markers,history:sortedHistory};
 if(!await current(grant,allowed))throw unavailable();
 return {baseline:JSON.stringify(baseline),changes:changes.slice(0,maxFixtureHistory),latest:latest.slice(0,maxFixtureHistory),checkedAt:snapshot.checkedAt};
}
