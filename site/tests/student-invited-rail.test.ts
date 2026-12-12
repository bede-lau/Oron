import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {studentTelegramFixture} from './student-telegram-fixture.ts';

const owner='private-owner',first='rail-invitee-a',peer='rail-invitee-b';
const invitations='/api/student-invitations',acceptance='/api/student-workspace/invitation';
const route='/api/student-workspace/rail-journey',access='/api/student-workspace-access';
const now=Date.parse('2027-05-05T12:00:00Z');

test('invited rail planning requires its explicit pilot flag and keeps handoff reviews private',async t=>{
 t.mock.method(Date,'now',()=>now);
 const f=await studentTelegramFixture();
 const cfg=env as unknown as Record<string,unknown>,fixtureFetch=globalThis.fetch,outbound:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{outbound.push(String(input));return fixtureFetch(input,init);}) as typeof fetch;
 t.after(()=>{globalThis.fetch=fixtureFetch;f.close();});
 f.allow([]);f.allowGoals([]);f.allowDelivery([]);
 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS=JSON.stringify([first]);
 for(const key of ['STUDENT_JOURNAL_PARTICIPANTS','STUDENT_STUDY_GOAL_PARTICIPANTS'])cfg[key]='[]';
 const call=async<T=Record<string,unknown>>(actor:string|null,path:string,body?:object,status=200)=>{
  const response=await f.request(actor,path,body?'POST':'GET',body),text=await response.clone().text();
  assert.equal(response.status,status,`${body?'POST':'GET'} ${path}: ${text}`);
  return {response,data:(text?JSON.parse(text):{}) as T};
 };
 const enroll=async(actor:string)=>{
  const issued=await call<{code:string}>(owner,invitations,{operation:'create',email:actor+'@example.test'});
  assert.ok(issued.data.code);
  await call(actor,acceptance,{operation:'accept',code:issued.data.code,consentVersion:'student-workspace-consent-v1'});
 };
 const rail=async<T=Record<string,unknown>>(actor:string,body:object,status=200)=>call<T>(actor,route,body,status);

 await rail(first,{operation:'search',query:'KGX'},404);
 await enroll(first);await enroll(peer);
 const firstPage=await f.landing(first),peerPage=await f.landing(peer);
 assert.equal(firstPage.props.railJourney,true);
 assert.equal(peerPage.props.railJourney,false);
 assert.equal(firstPage.props.dining,undefined);
 assert.equal(firstPage.props.googleCalendar,undefined);
 await rail(peer,{operation:'search',query:'KGX'},404);
 await rail(owner,{operation:'search',query:'KGX'},404);
 await rail(first,{operation:'search',query:'K'},400);
 const stations=await rail<{stations:{code:string;name:string}[];stationIndexDate:string}>(first,{operation:'search',query:'KGX'});
 assert.deepEqual(stations.data.stations[0],{code:'KGX',name:'London Kings Cross'});
 assert.match(stations.data.stationIndexDate,/^\d{4}-\d{2}-\d{2}$/);
 const second=await rail<{stations:{code:string;name:string}[]}>(first,{operation:'search',query:'Bristol Temple Meads'});
 assert.deepEqual(second.data.stations[0],{code:'BRI',name:'Bristol Temple Meads'});
 assert.deepEqual(outbound,[],'station lookup is local and does not fetch a provider');

 const journey=await rail<{kind:string;token:string;plannerUrl:string}>(first,{
  operation:'preview',from:'KGX',to:'EDB',date:'2027-05-07',time:'10:15',
 });
 assert.equal(journey.data.kind,'journey');
 const planner=new URL(journey.data.plannerUrl);
 assert.equal(planner.origin+planner.pathname,'https://www.nationalrail.co.uk/journey-planner/');
 assert.deepEqual(Object.fromEntries(planner.searchParams),{
  type:'single',origin:'KGX',destination:'EDB',leavingType:'departing',leavingDate:'070527',
  leavingHour:'10',leavingMin:'15',adults:'1',
 });
 const reminderInput={operation:'reviewFollowUp',token:journey.data.token,date:'2027-05-06',time:'18:00'};
 const pending=await rail<{kind:string;token:string}>(first,reminderInput);
 assert.equal(pending.data.kind,'follow-up-review');
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()!.n,0,
  'review is private and non-persistent until confirmation');
 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS=JSON.stringify([first,peer]);
 await rail(peer,{operation:'followUpStatus',token:pending.data.token},409);
 await rail(peer,{operation:'confirmFollowUp',token:pending.data.token,approved:true},409);
 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS=JSON.stringify([first]);

 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS='[]';
 await rail(first,{operation:'followUpStatus',token:pending.data.token},404);
 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS=JSON.stringify([first]);
 const roster=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access);
 assert.equal((roster.data.participants.find(row=>row.actor===first) as {railJourney?:boolean})?.railJourney,true);
 const initial=roster.data.participants.find(row=>row.actor===first)?.generation;assert.equal(initial,null);
 const revoked=await call<{participants:{actor:string;generation:string|null}[]}>(owner,access,{actor:first,active:false,generation:initial});
 await rail(first,{operation:'followUpStatus',token:pending.data.token},404);
 const revokedGeneration=revoked.data.participants.find(row=>row.actor===first)?.generation;assert.ok(revokedGeneration?.startsWith('revoked:'));
 await call(owner,access,{actor:first,active:true,generation:revokedGeneration});
 await rail(first,{operation:'followUpStatus',token:pending.data.token},409);
 await rail(first,{operation:'confirmFollowUp',token:pending.data.token,approved:true},409);

 const freshJourney=await rail<{token:string}>(first,{operation:'preview',from:'KGX',to:'EDB',date:'2027-05-07',time:'10:15'});
 const freshReview=await rail<{kind:string;token:string}>(first,{operation:'reviewFollowUp',token:freshJourney.data.token,date:'2027-05-06',time:'18:00'});
 const [saved,replayed]=await Promise.all([
  rail<{kind:string;reminder:{id:string}}>(first,{operation:'confirmFollowUp',token:freshReview.data.token,approved:true}),
  rail<{kind:string;reminder:{id:string}}>(first,{operation:'confirmFollowUp',token:freshReview.data.token,approved:true}),
 ]);
 assert.equal(saved.data.kind,'follow-up-saved');assert.deepEqual(replayed.data,saved.data);
 assert.equal((await rail<{kind:string;reminder:{id:string}}>(first,{operation:'followUpStatus',token:freshReview.data.token})).data.reminder.id,saved.data.reminder.id);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='student-study-goal'").get()!.n,1);
 assert.deepEqual(f.sends,[]);assert.deepEqual(outbound,[]);
});
