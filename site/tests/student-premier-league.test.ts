import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {studentFixture} from './student-workspace-fixture.ts';

const {studentWorkspace}=await import('../lib/oron/student-workspace.ts');
const {premierLeagueTeam,premierLeagueTeams,observeStudentPremierLeague,observeStudentPremierLeagueFixtures}=await import('../lib/oron/student-premier-league.ts');
const season=2026,teamId=2617,now=Date.parse('2026-12-01T12:00:00Z');
const names=['Arsenal FC','Aston Villa','Bournemouth','Brentford','Brighton','Burnley','Chelsea','Crystal Palace','Everton','Fulham','Leeds United','Liverpool','Manchester City','Manchester United','Newcastle United','Nottingham Forest','Sunderland','Tottenham Hotspur','West Ham United','Wolverhampton Wanderers'];
const roster=()=>names.map((teamName,index)=>({teamId:index===0?teamId:3000+index,teamName,shortName:index===0?'Arsenal':teamName}));
const final=(pointsTeam1:number,pointsTeam2:number)=>({resultTypeKind:'After90Minutes',pointsTeam1,pointsTeam2});
const fixtureMatch=(matchID:number,round:number,matchDateTimeUTC:string,team1:{teamId:number;teamName:string},team2:{teamId:number;teamName:string},matchResults:unknown[],matchIsFinished=true)=>({
 matchID,matchDateTimeUTC,matchIsFinished,leagueName:'Premier League 2026/2027',group:{groupOrderID:round},team1,team2,matchResults,
});
const arsenal={teamId,teamName:'Arsenal FC'},opponent={teamId:999,teamName:'Manchester City'};
async function setup(t:TestContext,seasonYear=season,ambiguous=false){
 const f=studentFixture();t.after(f.close);
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 f.allow(['student-a']);
 const access=await studentWorkspace('student-a');assert.equal(access.mode,'student');if(access.mode!=='student')throw new Error('student fixture did not create a grant');
 let teams=roster();if(ambiguous)teams[1]={teamId:3001,teamName:'AFC Arsenal',shortName:'AFC Arsenal'};
 let currentGroup=12,markers:Record<number,string>={10:'2026-11-10T04:00:00.00',11:'2026-11-17T04:00:00.00',12:'2026-11-24T04:00:00.00'};
 let groups:Record<number,unknown[]>={11:[],12:[]},failPath:string|null=null;
 const calls:string[]=[];
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://api.openligadb.de');calls.push(url.pathname);
  assert.equal(init?.method,'GET');assert.equal(init?.credentials,'omit');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'manual');assert.equal(init?.referrerPolicy,'no-referrer');assert.deepEqual(init?.headers,{Accept:'application/json','User-Agent':'OronWatch/1.0 (+https://github.com/bede-lau/Oron/issues)'});
  if(failPath===url.pathname)return Response.json({error:'synthetic outage'},{status:503});
  if(url.pathname==='/getavailableteams/pl/'+seasonYear)return Response.json(teams);
  if(url.pathname==='/getcurrentgroup/pl')return Response.json({groupOrderID:currentGroup,groupID:19,groupName:'Premier League 2026/2027'});
  const marker=/^\/getlastchangedate\/pl\/(20\d\d)\/(\d+)$/.exec(url.pathname);
  if(marker)return Response.json(markers[Number(marker[2])]??'2026-11-01T04:00:00.00');
  const data=/^\/getmatchdata\/pl\/(20\d\d)\/(\d+)$/.exec(url.pathname);
  if(data)return Response.json(groups[Number(data[2])]??[]);
  throw new Error('unexpected OpenLigaDB URL '+url.pathname);
 }) as typeof fetch;
 return {f,grant:access.grant,calls,teams:(value:typeof teams)=>{teams=value;},group:(value:number)=>{currentGroup=value;},markers:(value:typeof markers)=>{markers=value;},matches:(value:typeof groups)=>{groups=value;},fail:(value:string|null)=>{failPath=value;}};
}

test('Premier League roster returns the current season and resolves one exact numeric ID or normalized name',async t=>{
 const f=await setup(t);
 const listed=await premierLeagueTeams(f.grant,now);
 assert.equal(listed.season,season);assert.equal(listed.teams.length,20);assert.ok(Number.isFinite(listed.checkedAt));
 const byId=await premierLeagueTeam(f.grant,{id:teamId},now),byName=await premierLeagueTeam(f.grant,{phrase:'  Arsenal  '},now);
 assert.deepEqual(byId,{id:teamId,name:'Arsenal FC',season});assert.deepEqual(byName,byId);assert.equal(f.calls.length,1);
 await assert.rejects(premierLeagueTeam(f.grant,{id:999999},now),/current Premier League team/);
 await assert.rejects(premierLeagueTeam(f.grant,{phrase:'Arsenal',id:teamId},now),/Choose one Premier League team/);
});

test('a duplicate normalized team phrase is rejected instead of selecting a different club',async t=>{
 const f=await setup(t,2027,true),at=Date.parse('2027-08-15T12:00:00Z');
 await assert.rejects(premierLeagueTeam(f.grant,{phrase:'Arsenal'},at),/exact Premier League team/);
});

test('only exact-round finished After90Minutes scores alert, corrections persist, and round rollback does not replay results',async t=>{
 const f=await setup(t),team=await premierLeagueTeam(f.grant,{id:teamId},now);
 const oldRound=fixtureMatch(6900,11,'2026-11-20T12:00:00Z',opponent,arsenal,[final(0,1)]);
 const halfTime=fixtureMatch(7001,12,'2026-11-27T12:00:00Z',arsenal,opponent,[{resultTypeKind:'HalfTime',pointsTeam1:3,pointsTeam2:0}],true);
 const currentFinal=fixtureMatch(7001,12,'2026-11-27T12:00:00Z',arsenal,opponent,[{resultTypeKind:'HalfTime',pointsTeam1:1,pointsTeam2:0},final(2,1)]);
 const unfinished=fixtureMatch(7002,12,'2026-11-28T12:00:00Z',arsenal,opponent,[final(9,0)],false);
 const otherTeam=fixtureMatch(7003,12,'2026-11-28T12:00:00Z',opponent,{teamId:3002,teamName:'Aston Villa'},[final(1,0)]);
 f.matches({11:[oldRound],12:[halfTime,unfinished,otherTeam,currentFinal]});
 const first=await observeStudentPremierLeague(f.grant,team,null,now);
 assert.deepEqual(first.changes,[]);assert.deepEqual(first.latest.map(item=>item.id),['pl:2026:7001','pl:2026:6900']);
 assert.equal(first.latest[0].url,'https://api.openligadb.de/getmatchdata/7001');assert.equal(first.latest[0].homeGoals,2);assert.equal(first.latest[0].awayGoals,1);
 assert.equal(f.calls.filter(path=>path.startsWith('/getmatchdata/')).length,2);
 const fetched=f.calls.length,unchanged=await observeStudentPremierLeague(f.grant,team,first.baseline,now+1);
 assert.deepEqual(unchanged.changes,[]);assert.equal(unchanged.baseline,first.baseline);assert.equal(f.calls.length,fetched);
 const correctionAt=now+60_001,changedMarker='2026-12-01T13:00:00.00';
 const corrected=fixtureMatch(7001,12,'2026-11-27T12:00:00Z',arsenal,opponent,[final(3,1)]),newFinal=fixtureMatch(7004,12,'2026-11-30T12:00:00Z',arsenal,opponent,[final(1,0)]);
 f.markers({10:'2026-11-10T04:00:00.00',11:'2026-11-17T04:00:00.00',12:changedMarker});f.matches({11:[oldRound],12:[corrected,newFinal,unfinished,otherTeam]});
 const update=await observeStudentPremierLeague(f.grant,team,first.baseline,correctionAt);
 assert.deepEqual(update.changes.map(item=>[item.id,item.correction??false]),[['pl:2026:7004',false],['pl:2026:7001',true]]);
 const saved=JSON.parse(update.baseline) as {results:Array<{result:{id:string;correction?:boolean}}>};
 assert.equal(saved.results.find(item=>item.result.id==='pl:2026:7001')?.result.correction,true);
 assert.equal(update.latest.find(item=>item.id==='pl:2026:7001')?.correction,true);
 const correctionFetches=f.calls.length;
 f.markers({10:'2026-11-10T04:00:00.00',11:'2026-11-17T04:00:00.00',12:'2026-12-01T13:01:00.00'});
 const sameScore=await observeStudentPremierLeague(f.grant,team,update.baseline,correctionAt+60_001);
 assert.deepEqual(sameScore.changes,[]);assert.equal(sameScore.latest.find(item=>item.id==='pl:2026:7001')?.correction,true);
 assert.equal(f.calls.length,correctionFetches+5);
 const older=fixtureMatch(6800,10,'2026-11-13T12:00:00Z',arsenal,opponent,[final(1,1)]);
 f.matches({10:[older],11:[oldRound],12:[corrected,newFinal,unfinished,otherTeam]});
 f.group(11);f.markers({10:'2026-12-02T04:00:00.00',11:'2026-12-02T04:01:00.00',12:changedMarker});
 const roundBack=await observeStudentPremierLeague(f.grant,team,sameScore.baseline,correctionAt+120_001);
 assert.deepEqual(roundBack.changes,[]);assert.ok(roundBack.latest.some(item=>item.id==='pl:2026:6800'));
 f.group(12);f.markers({10:'2026-12-02T04:00:00.00',11:'2026-12-02T04:01:00.00',12:'2026-12-03T04:00:00.00'});
 const roundForward=await observeStudentPremierLeague(f.grant,team,roundBack.baseline,correctionAt+180_001);
 assert.deepEqual(roundForward.changes,[]);assert.ok(roundForward.latest.some(item=>item.id==='pl:2026:7001'&&item.correction));
});

test('provider failures preserve the baseline and a revoked observation permission prevents further reads',async t=>{
 const f=await setup(t),team=await premierLeagueTeam(f.grant,{id:teamId},now);
 const data=fixtureMatch(7111,12,'2026-11-27T12:00:00Z',arsenal,opponent,[final(1,0)]);f.matches({11:[],12:[data]});
 const baseline=(await observeStudentPremierLeague(f.grant,team,null,now)).baseline,callCount=f.calls.length;
 f.fail('/getlastchangedate/pl/2026/12');
 await assert.rejects(observeStudentPremierLeague(f.grant,team,baseline,now+60_001),/OpenLigaDB/);
 assert.equal(f.calls.length,callCount+3);
 f.fail(null);let allowed=true;
 const result=await observeStudentPremierLeague(f.grant,team,baseline,now+120_001,()=>allowed);
 assert.equal(result.changes.length,0);
 allowed=false;const previousCalls=f.calls.length;
 await assert.rejects(observeStudentPremierLeague(f.grant,team,result.baseline,now+180_001,()=>allowed),/unavailable/);
 assert.equal(f.calls.length,previousCalls);
});

test('fixture watch quietly seeds, reports exact additions and schedule changes, and uses fresh cache only for release verification',async t=>{
 const f=await setup(t),team=await premierLeagueTeam(f.grant,{id:teamId},now);
 const futureA=fixtureMatch(7201,12,'2026-12-02T12:00:00Z',arsenal,opponent,[],false);
 const futureB=fixtureMatch(7202,13,'2026-12-03T12:00:00Z',opponent,arsenal,[],false);
 const finished=fixtureMatch(7203,12,'2026-11-30T12:00:00Z',arsenal,opponent,[final(2,0)],true);
 const unrelated=fixtureMatch(7204,12,'2026-12-02T13:00:00Z',opponent,{teamId:3002,teamName:'Aston Villa'},[],false);
 f.matches({11:[],12:[futureA,finished,unrelated],13:[futureB]});
 const first=await observeStudentPremierLeagueFixtures(f.grant,team,null,now);
 assert.deepEqual(first.changes,[]);assert.deepEqual(first.latest.map(item=>item.id),['pl:2026:7201','pl:2026:7202']);
 assert.equal(first.checkedAt,now);assert.equal(first.latest[0].url,'https://api.openligadb.de/getmatchdata/7201');
 assert.equal(first.latest.some(item=>'homeGoals'in item||'matchResults'in item),false);
 const raw=f.f.sqlite.prepare("SELECT value FROM keys WHERE key='student-premier-league-fixture-snapshot:2026'").get() as {value:string};
 assert.equal(raw.value.includes('pointsTeam'),false);assert.equal(raw.value.includes('matchResults'),false);
 const calls=f.calls.length,repeat=await observeStudentPremierLeagueFixtures(f.grant,team,first.baseline,now+1);
 assert.deepEqual(repeat.changes,[]);assert.equal(repeat.checkedAt,now);assert.equal(f.calls.length,calls);
 const fresh=await observeStudentPremierLeagueFixtures(f.grant,team,first.baseline,now+2,undefined,now+1);
 assert.equal(fresh.checkedAt,now+2);assert.equal(f.calls.length,calls);

 const later=now+6*60*60_000+60_000,changed='2026-12-01T19:00:00.00';
 const moved=fixtureMatch(7201,13,'2026-12-03T15:00:00Z',arsenal,opponent,[],false);
 const added=fixtureMatch(7205,13,'2026-12-04T12:00:00Z',arsenal,opponent,[],false);
 const newlyCovered=fixtureMatch(7206,14,'2026-12-05T12:00:00Z',arsenal,opponent,[],false);
 f.group(13);f.markers({10:'2026-11-10T04:00:00.00',11:'2026-11-17T04:00:00.00',12:changed,13:'2026-12-01T19:01:00.00',14:'2026-12-01T19:02:00.00'});
 f.matches({11:[],12:[],13:[moved,futureB,added],14:[newlyCovered]});
 const update=await observeStudentPremierLeagueFixtures(f.grant,team,fresh.baseline,later);
 assert.deepEqual(update.changes.map(item=>[item.id,item.change,item.previous?.round]),[
  ['pl:2026:7201','updated',12],['pl:2026:7205','added',undefined],
 ],JSON.stringify({latest:update.latest,baseline:JSON.parse(update.baseline)}));
 assert.deepEqual(update.latest.map(item=>item.id),['pl:2026:7202','pl:2026:7201','pl:2026:7205','pl:2026:7206']);
 assert.equal(update.latest.some(item=>item.id==='pl:2026:7206'&&item.change),false,'newly covered round seeds quietly');
 const omitted=f.calls.length;
 const unchanged=await observeStudentPremierLeagueFixtures(f.grant,team,update.baseline,later+1);
 assert.deepEqual(unchanged.changes,[]);assert.equal(unchanged.latest.some(item=>item.id==='pl:2026:7203'),false);
 assert.equal(f.calls.length,omitted,'a fresh aggregate snapshot avoids repeat provider reads');
});

test('fixture watch outage preserves prior state and revoked permissions prevent reads',async t=>{
 const f=await setup(t),team=await premierLeagueTeam(f.grant,{id:teamId},now);
 f.matches({11:[],12:[fixtureMatch(7211,12,'2026-12-02T12:00:00Z',arsenal,opponent,[],false)],13:[]});
 const first=await observeStudentPremierLeagueFixtures(f.grant,team,null,now),before=f.calls.length;
 f.fail('/getlastchangedate/pl/2026/13');
 await assert.rejects(observeStudentPremierLeagueFixtures(f.grant,team,first.baseline,now+6*60*60_001),/OpenLigaDB/);
 assert.equal(f.calls.length,before+3);
 f.fail(null);let allowed=true;
 const recovered=await observeStudentPremierLeagueFixtures(f.grant,team,first.baseline,now+12*60*60_001,()=>allowed);
 assert.deepEqual(recovered.changes,[]);
 allowed=false;const calls=f.calls.length;
 await assert.rejects(observeStudentPremierLeagueFixtures(f.grant,team,recovered.baseline,now+18*60*60_001,()=>allowed),/unavailable/);
 assert.equal(f.calls.length,calls);
});
