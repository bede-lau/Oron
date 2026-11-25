import test from 'node:test';
import assert from 'node:assert/strict';
import {isSportsFeedId, readSportsTeam, resolveSportsTeam, sportsWatchRequest} from '../lib/oron/openliga-watch.ts';

const respond = (data:unknown) => async () => Response.json(data);
const arsenal = {teamId:2617, teamName:'FC Arsenal', shortName:'Arsenal'};
const city = {teamId:123, teamName:'City'};
const league = {leagueId:5996,leagueSeason:'2026',leagueShortcut:'pl',sport:{sportId:1}};
const final = {resultTypeID:2,resultTypeKind:'After90Minutes',pointsTeam1:3,pointsTeam2:2};
const match = {...league, matchID:225, team1:arsenal,team2:city,matchDateTimeUTC:'2026-09-23T14:00:00Z', matchIsFinished:true, matchResults:[final]};
const id = 'openliga:pl:2026:5996:2617:scores' as const;

test('sports requests use exact league, season boundary and team names before the provider resolves IDs',async()=>{
  const june = new Date('2027-06-30T23:59:00Z');
  const july = new Date('2027-07-01T00:00:00Z');
  const request=sportsWatchRequest('Arsenal in the Premier League for final scores',june);
  assert.deepEqual(request,{team:'Arsenal',league:'pl',mode:'scores',season:2026});
  assert.ok(request);
  assert.deepEqual(sportsWatchRequest('FC Bayern München fixtures in the Bundesliga',july),{team:'FC Bayern München',league:'bl1',mode:'fixtures',season:2027});
  assert.equal(sportsWatchRequest('Arsenal fixtures in any league',june), null);
  const fetcher=(teams:unknown[])=> async(input:RequestInfo|URL)=>Response.json(String(input).includes('/getavailableleagues/')?[league]:teams);
  assert.equal((await resolveSportsTeam(request,fetcher([arsenal,city]))).feedId,id);
  await assert.rejects(resolveSportsTeam(request,fetcher([city])),/exact team/);
  await assert.rejects(resolveSportsTeam(request,fetcher([arsenal,{...arsenal,teamId:7}])),/exact team/);
  await assert.rejects(resolveSportsTeam(request,respond([{...league,sport:{sportId:5}}])),/one requested league/);
  assert.equal(isSportsFeedId('openliga:pl:2026:5996:2617:scores/http'),false);
});

test('only finished full-time scores for the exact team, league and season qualify',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-11-25T12:00:00Z'));
  const value=await readSportsTeam(id,respond(match));
  assert.deepEqual(value.items.map(i=>[i.id,i.title,i.url]),[['final:225:3:2','Full time: FC Arsenal 3–2 City','https://api.openligadb.de/getmatchdata/225']]);
  for(const rejected of [
    {...match,leagueId:1}, {...match,leagueShortcut:'bl1'}, {...match,leagueSeason:'2025'},
    {...match,team1:city}, {...match,matchDateTimeUTC:'local kickoff'}, {...match,matchID:0},
    {...match,matchResults:[{...final,pointsTeam1:-1}]},
  ]) await assert.rejects(readSportsTeam(id,respond(rejected)),/did not verify|invalid score/);
  for(const partial of [
    {...match,matchIsFinished:false}, {...match,matchDateTimeUTC:'2027-01-01T12:00:00Z'},
    {...match,matchResults:[{...final,resultTypeID:1,resultTypeKind:'HalfTime'}]},
    {...match,matchResults:[final,final]},
  ]) {
    const snapshot=await readSportsTeam(id,respond(partial));
    assert.equal(snapshot.items.length,0);
    assert.match(snapshot.coverage,/no verified full-time result/);
  }
  assert.equal((await readSportsTeam(id,respond(null))).items.length,0);
});
