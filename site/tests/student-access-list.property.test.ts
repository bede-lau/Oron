import test from 'node:test';
import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';

const owner='private-owner',actor='new-student',admin='/api/student-workspace-access';
const flags=['studyGoals','telegram','publicWatches','calendarCapture','spendingLedger'] as const;
const controls=['STUDY_GOAL','TELEGRAM','PUBLIC_WATCH','CALENDAR_CAPTURE','LEDGER'];

test('student access settings reflect the current admission even after roster changes',async t=>{
 const f=studentFixture();t.after(f.close);
 const cfg=env as unknown as Record<string,unknown>;
 const created=await f.request(owner,'/api/student-invitations','POST',{operation:'create',email:actor+'@example.test'});
 assert.equal(created.status,200);
 const {code}=await created.json() as {code:string};
 const accepted=await f.request(actor,'/api/student-workspace/invitation','POST',{operation:'accept',code,consentVersion:'student-workspace-consent-v1'});
 assert.equal(accepted.status,200);
 const differences:unknown[]=[];
 for(const enrolled of [false,true,false])for(let mask=0;mask<32;mask++){
  const listed=JSON.stringify([actor]);
  cfg.STUDENT_JOURNAL_PARTICIPANTS=enrolled?listed:'[]';
  controls.forEach((name,i)=>{cfg['STUDENT_'+name+'_PARTICIPANTS']=mask&(1<<i)?listed:'[]';});
  const response=await f.request(owner,admin);
  assert.equal(response.status,200);
  const {participants}=await response.json() as {participants:Record<string,unknown>[]};
  assert.deepEqual(participants.map(p=>p.actor),[actor]);
  const actual=flags.map(k=>participants[0][k]);
  const expected=flags.map((_,i)=>!enrolled||!!(mask&1<<i)&&(i!==1||!!(mask&1)));
  const study=await f.request(actor,'/api/student-workspace/study-goals');
  const telegram=await f.request(actor,'/api/student-workspace/telegram');
  assert.deepEqual([study.status,telegram.status],expected.slice(0,2).map(allowed=>allowed?200:404));
  if(actual.some((value,i)=>value!==expected[i]))differences.push({enrolled,mask,actual,expected});
 }
 assert.equal(differences.length,0,JSON.stringify(differences.slice(0,2)));
});

test('owner roster joins at most 128 generation keys by identity with a constant read budget',async t=>{
 const f=studentFixture();t.after(f.close);
 const {studentWorkspaceScope,studentWorkspaceAccessKey}=await import('../lib/oron/student-workspace.ts');
 const configured=Array.from({length:64},(_,i)=>'configured-'+i),invited=Array.from({length:64},(_,i)=>'invited-'+i);
 f.allow(configured);
 const write=f.sqlite.prepare("INSERT INTO records VALUES(?,?,'student-workspace-invitation',?,1,1)");
 for(const actor of invited)write.run(actor,owner,JSON.stringify({status:'accepted',actor,consentVersion:'student-workspace-consent-v1'}));
 const all=[...configured,...invited];
 const expected=new Map<string,string|null>();
 for(const [i,actor] of all.entries()){
  const value=i%4===0?null:['','active:','revoked:','left:'][i%4]+crypto.randomUUID();
  expected.set(actor,value);
  if(value)f.sqlite.prepare('INSERT INTO keys VALUES(?,?,1)').run(studentWorkspaceAccessKey(await studentWorkspaceScope(owner,actor)),value);
 }
 const cfg=env as unknown as {DB:{prepare:(sql:string)=>unknown};STUDENT_RAIL_JOURNEY_PARTICIPANTS:string};
 cfg.STUDENT_RAIL_JOURNEY_PARTICIPANTS=JSON.stringify([configured[7],invited[11]]);
 const prepare=cfg.DB.prepare.bind(cfg.DB);
 let reads=0;
 cfg.DB.prepare=sql=>{reads++;return prepare(sql);};
 async function list(){
  reads=0;
  const response=await f.request(owner,admin);
  assert.equal(response.status,200);
  assert.ok(reads<=3,'roster prepared '+reads+' statements');
  return (await response.json() as {participants:{actor:string;generation:string|null;active:boolean;canRestore?:false;railJourney:boolean}[]}).participants;
 }
 const rows=await list();
 assert.deepEqual(rows.slice(0,64).map(p=>p.actor),configured);
 assert.deepEqual(rows.map(p=>p.actor).sort(),all.slice().sort());
 for(const row of rows){
  const value=expected.get(row.actor);
  assert.equal(row.generation,value);
  assert.equal(row.active,value===null||value?.startsWith('active:'));
  assert.equal(row.canRestore,value?.startsWith('left:')?false:undefined);
  assert.equal(row.railJourney,[configured[7],invited[11]].includes(row.actor));
 }
 f.allow([owner,configured[0],configured[0],invited[0]]);
 assert.equal((await list()).length,65);
 for(const invalid of [[...configured,owner],[configured[0],'invalid actor']]){
  f.allow(invalid);
  assert.deepEqual((await list()).map(p=>p.actor).sort(),invited.slice().sort());
 }
});
