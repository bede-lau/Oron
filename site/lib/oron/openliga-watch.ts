import { readBounded } from './public-page-watch';
import type {PublisherFeedItem, PublisherFeedSnapshot} from './publisher-feed';

export type SportsFeedId = `openliga:${string}`;
type League = 'pl' | 'bl1';
type Mode = 'fixtures' | 'scores' | 'both';
const leagues = {pl:'Premier League', bl1:'Bundesliga'};
const origin = 'https://api.openligadb.de';
const format = /^openliga:(pl|bl1):(20\d\d):([1-9]\d{0,7}):([1-9]\d{0,7}):(fixtures|scores|both)$/;
export function isSportsFeedId(value: unknown): value is SportsFeedId { return typeof value === 'string' && format.test(value); }
function identity(feedId: SportsFeedId) {
  const match = format.exec(feedId);
  if (!match) throw new Error('Choose a verified team and season.');
  return {league:match[1] as League,season:Number(match[2]),leagueId:Number(match[3]),teamId:Number(match[4]),mode:match[5] as Mode};
}
export function sportsFeedUrl(feedId: SportsFeedId) {
  const {leagueId,teamId,mode}=identity(feedId);
  return origin + (mode==='scores'?'/getlastmatchbyleagueteam/':'/getnextmatchbyleagueteam/') + leagueId + '/' + teamId;
}
const normalized = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/\b(?:a?fc|f\.c\.)\b/g,' ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function sportsWatchRequest(query: string, now = new Date()) {
  const mode = '(fixtures? and (?:final )?scores?|(?:final )?scores? and fixtures?|fixtures?|(?:final )?scores?|results?)';
  const league = '(Premier League|Bundesliga)';
  const before = new RegExp('^(.{2,55}?)\\s+'+mode+'\\s+in (?:the )?'+league+'$','i').exec(query);
  const after = new RegExp('^(.{2,55}?)\\s+in (?:the )?'+league+'\\s+for '+mode+'$','i').exec(query);
  if (!before && !after) return null;
  const team = String(before?.[1] || after?.[1]).trim();
  const what = String(before?.[2] || after?.[3]).toLowerCase();
  const competition = before?.[3] || after?.[2];
  return {team,league:(competition?.toLowerCase()==='premier league'?'pl':'bl1') as League,
    mode:(what.includes(' and ')?'both':what.startsWith('fixture')?'fixtures':'scores') as Mode,
    season:now.getUTCFullYear() - (now.getUTCMonth()<6 ? 1 : 0)};
}

async function read<T>(path: string, fetcher: typeof fetch): Promise<T> {
  const response = await fetcher(origin+path,{headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(10_000)});
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('OpenLigaDB returned a redirect.');}
  if(!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')) {
    await response.body?.cancel();
    throw new Error('OpenLigaDB could not verify this team or fixture (HTTP '+response.status+').');
  }
  return JSON.parse(await readBounded(response,1_200_000));
}

type Team = {teamId:number;teamName:string;shortName?:string};
type Competition = {leagueId:number;leagueShortcut:string;leagueSeason:string;sport?:{sportId:number}};

export async function resolveSportsTeam(request: NonNullable<ReturnType<typeof sportsWatchRequest>>, fetcher = fetch) {
  const candidates = await read<Competition[]>('/getavailableleagues/'+request.season,fetcher);
  const leagueMatches = Array.isArray(candidates) ? candidates.filter(c=>c.leagueShortcut===request.league && Number(c.leagueSeason)===request.season && c.sport?.sportId===1):[];
  if(leagueMatches.length!==1) throw new Error('OpenLigaDB could not identify one requested league for this season.');
  const members = await read<Team[]>('/getavailableteams/'+request.league+'/'+request.season,fetcher);
  const teamMatches = Array.isArray(members) ? members.filter(t=>[t.teamName,t.shortName].some(n=>typeof n==='string'&&normalized(n)===normalized(request.team))):[];
  if(teamMatches.length!==1) throw new Error('Choose one exact team name in the '+leagues[request.league]+'.');
  const team = teamMatches[0];
  const id = `openliga:${request.league}:${request.season}:${leagueMatches[0].leagueId}:${team.teamId}:${request.mode}`;
  if(!isSportsFeedId(id)) throw new Error('OpenLigaDB returned an invalid team identity.');
  return {feedId:id,label:`${team.teamName} · ${leagues[request.league]} ${request.season}/${request.season+1}`, mode:request.mode};
}

type Match = { matchID:number; leagueId:number; leagueShortcut:string; leagueSeason:number; team1:Team; team2:Team;
  matchDateTimeUTC:string; matchIsFinished:boolean; matchResults?:{resultTypeID:number;resultTypeKind:string;pointsTeam1:number;pointsTeam2:number}[] };

/** Keep each match's latest observed kickoff and result, including a correction back to an earlier value. */
export function sportsHistory(previous: Iterable<string>, current: PublisherFeedItem[]) {
  const latest = new Map<string, string>();
  for (const id of [...previous, ...current.map(item => item.id)]) {
    const match = /^(fixture|final):([1-9]\d*):/.exec(id);
    if (match) latest.set(match[1] + ':' + match[2], id);
  }
  return [...latest.values()].slice(-500);
}

export async function readSportsTeam(feedId: SportsFeedId, fetcher=fetch): Promise<PublisherFeedSnapshot> {
  const {league,season,leagueId,teamId,mode}=identity(feedId);
  const items: PublisherFeedItem[]=[];
  let teamName='Team '+teamId;
  let gap='';
  for(const target of mode==='both'?['next','last']:[mode==='fixtures'?'next':'last']){
    const match=await read<Match|null>('/get'+target+'matchbyleagueteam/'+leagueId+'/'+teamId,fetcher);
    if(match===null) continue;
    const team = [match.team1,match.team2].find(t=>t?.teamId===teamId);
    if(!team || match.leagueId!==leagueId || match.leagueShortcut!==league || Number(match.leagueSeason)!==season || !Number.isSafeInteger(match.matchID) || match.matchID<=0 ||
      ![match.team1?.teamName,match.team2?.teamName].every(n=>typeof n==='string'&&n.trim().length>0&&n.length<=150) ||
      typeof match.matchIsFinished!=='boolean' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(match.matchDateTimeUTC) || !Number.isFinite(Date.parse(match.matchDateTimeUTC))) {
      throw new Error('OpenLigaDB returned a fixture that did not verify against this team and season.');
    }
    teamName=team.teamName;
    const sides=match.team1.teamName+' v '+match.team2.teamName;
    let title:string;
    let id:string;
    if(target==='next') {
      if(match.matchIsFinished || Date.parse(match.matchDateTimeUTC)<=Date.now()) { gap='The next kickoff is unconfirmed.'; continue; }
      id='fixture:'+match.matchID+':'+match.matchDateTimeUTC;
      title='Fixture: '+sides+' · '+new Date(match.matchDateTimeUTC).toISOString().slice(0,16).replace('T',' ')+' UTC';
    } else {
      const scores=(match.matchResults||[]).filter(s=>s.resultTypeID===2 && s.resultTypeKind==='After90Minutes');
      if(!match.matchIsFinished || scores.length!==1 || Date.parse(match.matchDateTimeUTC)>Date.now()) { gap='The last fixture has no verified full-time result.'; continue; }
      const score=scores[0];
      if(![score.pointsTeam1,score.pointsTeam2].every(n=>Number.isSafeInteger(n)&&n>=0)) throw new Error('OpenLigaDB returned an invalid score.');
      title='Full time: '+match.team1.teamName+' '+score.pointsTeam1+'–'+score.pointsTeam2+' '+match.team2.teamName;
      id='final:'+match.matchID+':'+score.pointsTeam1+':'+score.pointsTeam2;
    }
    items.push({id,title,url:origin+'/getmatchdata/'+match.matchID,summary:'Kickoff '+match.matchDateTimeUTC,publisher:'OpenLigaDB',publishedAt:null,updatedAt:null});
  }
  return {feedId, feedTitle:teamName+' · '+leagues[league]+' '+season+'/'+(season+1),feedUrl:sportsFeedUrl(feedId),checkedAt:Date.now(),items,
    coverage:['This watch checks the next and previous match for this team and season. Matches between checks can be missed. OpenLigaDB contributors may update results late.',gap,'Data: OpenLigaDB (ODbL 1.0).'].filter(Boolean).join(' ')};
}
