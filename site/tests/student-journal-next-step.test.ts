import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import type {JournalEntry,JournalView} from '../lib/oron/wellbeing-journal.ts';
import {studentFixture} from './student-workspace-fixture.ts';

const a='student-a',b='student-b',base='/api/student-workspace/journal';
const goal='Read more plays',step='Read Act I with José.';
function setup(t:TestContext){
 const f=studentFixture();t.after(f.close);
 let now=Date.parse('2026-11-27T12:00:00Z');t.mock.method(Date,'now',()=>now);
 const preferences=(actor:string,enabled:boolean,overview:boolean)=>f.request(actor,base+'/preferences','POST',{enabled,overview});
 const view=async(actor:string)=>await (await f.request(actor,base)).json() as JournalView;
 const save=(actor:string,body:object)=>f.request(actor,base,'POST',body);
 const update=(actor:string,entry:JournalEntry,fields:object)=>f.request(actor,base+'/'+entry.id,'PATCH',{date:entry.date,mood:entry.mood,note:entry.note,revision:entry.revision,...fields});
 const remove=(actor:string,entry:JournalEntry)=>f.request(actor,base+'/'+entry.id,'DELETE',{revision:entry.revision});
 const draft=(date:string,extra:object={})=>({date,mood:null,note:'My private reflection',growthGoal:goal,requestId:crypto.randomUUID(),...extra});
 const saved=async(r:Promise<Response>,status=201)=>{const res=await r;assert.equal(res.status,status);return await res.json() as JournalEntry;};
 return {...f,preferences,view,save,update,remove,draft,saved,advance:()=>{now+=1000;}};
}
test('a student-authored next step stays under the reviewed literal goal across retries, old clients and explicit clears',async t=>{
 const f=setup(t);
 const body=f.draft('2026-11-27',{nextStep:step});
 assert.equal((await f.save(a,body)).status,409);
 await f.preferences(a,true,true);await f.preferences(b,true,true);
 const [one,two]=await Promise.all([f.saved(f.save(a,body)),f.saved(f.save(a,body))]);
 assert.equal(one.id,two.id);assert.equal(one.revision,two.revision);assert.equal(one.nextStep,step);
 assert.equal((await f.save(a,{...body,nextStep:'Read Act II.'})).status,409);
 assert.equal((await f.save(a,{...body,nextStep:''})).status,409);
 const independent=await f.saved(f.save(b,{...body,nextStep:'Practise a monologue.'}));assert.notEqual(independent.id,one.id);
 assert.equal((await f.update(b,one,{nextStep:'Replace it'})).status,409);
 const legacy=await f.saved(f.update(a,one,{note:'A legacy client changed this note.'}),200);
 assert.equal(legacy.nextStep,step);assert.equal(legacy.growthGoal,goal);
 assert.equal((await f.update(a,one,{nextStep:'Stale'})).status,409);
 const explicit=await f.saved(f.update(a,legacy,{nextStep:'Try one scene.'}),200);assert.equal(explicit.growthGoal,goal);
 const renaming=await f.saved(f.update(a,explicit,{growthGoal:'Read more poetry'}),200);
 assert.equal(renaming.nextStep,undefined);
 const renamed=await f.saved(f.update(a,renaming,{growthGoal:'Poetry',nextStep:'Choose a poem.'}),200);
 assert.equal(renamed.nextStep,'Choose a poem.');
 const cleared=await f.saved(f.update(a,renamed,{nextStep:''}),200);assert.equal(cleared.nextStep,undefined);assert.equal(cleared.growthGoal,'Poetry');
 const restored=await f.saved(f.update(a,cleared,{nextStep:step}),200);
 const noGoal=await f.saved(f.update(a,restored,{growthGoal:''}),200);assert.equal(noGoal.nextStep,undefined);assert.equal(noGoal.growthGoal,undefined);
 for(const nextStep of ['line one\nline two',42,'x'.repeat(201),'first\u2028second']){
  assert.equal((await f.save(a,f.draft('2026-11-27',{nextStep}))).status,400);
 }
 assert.equal((await f.save(a,f.draft('2026-11-27',{growthGoal:'',nextStep:step}))).status,400);
 assert.equal((await f.save(a,f.draft('2026-11-27',{note:'',nextStep:step}))).status,400);
 assert.equal((await f.update(a,noGoal,{nextStep:step})).status,400);
 assert.equal((await f.remove(a,noGoal)).status,200);assert.equal((await f.save(a,body)).status,409);
 assert.equal((await f.view(a)).entries.length,0);assert.equal((await f.view(b)).entries[0].nextStep,independent.nextStep);
 const storage=JSON.stringify(f.sqlite.prepare("SELECT data FROM records WHERE kind='wellbeing-journal'").all())+JSON.stringify(f.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'journal-save-receipt:%'").all());
 assert.doesNotMatch(storage,/José|Practise|Read more plays|monologue|private reflection/);
});
test('weekly report cites the most recent remaining step for each exact goal by reflection date, respecting consent and isolation',async t=>{
 const f=setup(t);await f.preferences(a,true,true);await f.preferences(b,true,true);
 const add=async(date:string,text?:string,literal=goal)=>{f.advance();return f.saved(f.save(a,f.draft(date,{growthGoal:literal,...(text?{nextStep:text}:{})})));};
 await add('2026-11-20','Outside the rolling week.');
 const first=await add('2026-11-21','Pick a play.'),current=await add('2026-11-26',step);
 const newerWithout=await add('2026-11-27');
 const backdated=await add('2026-11-22','A late-written earlier reflection.');
 const sibling=await add('2026-11-26','Separate case-sensitive goal.',goal.toLowerCase());
 const grouped=async()=>{const v=await f.view(a);return v.overview!.growth.find(g=>g.goal===goal)!;};
 assert.deepEqual((await grouped()).nextStep,{text:step,entryId:current.id,date:current.date});
 assert.deepEqual((await grouped()).evidence.map(e=>e.id),[newerWithout.id,current.id,backdated.id,first.id]);
 const sameDay=await add('2026-11-26','Try reading aloud.');
 assert.deepEqual((await grouped()).nextStep,{text:sameDay.nextStep,entryId:sameDay.id,date:sameDay.date});
 f.advance();const changed=await f.saved(f.update(a,current,{nextStep:'Ask for the script.'}),200);
 assert.equal((await grouped()).nextStep?.entryId,changed.id);
 const cleared=await f.saved(f.update(a,changed,{nextStep:''}),200);assert.equal((await grouped()).nextStep?.entryId,sameDay.id);
 await f.remove(a,sameDay);assert.equal((await grouped()).nextStep?.entryId,backdated.id);
 await f.remove(a,backdated);await f.remove(a,first);await f.remove(a,cleared);assert.equal((await grouped()).nextStep,undefined);
 assert.equal((await f.view(a)).overview?.growth.find(g=>g.goal===goal.toLowerCase())?.nextStep?.entryId,sibling.id);
 assert.deepEqual((await f.view(b)).overview?.growth,[]);
 await f.preferences(a,true,false);assert.equal((await f.view(a)).overview,null);
 await f.preferences(a,false,true);const paused=await f.view(a);assert.equal(paused.overview,null);
 assert.equal(paused.entries.find(e=>e.id===sibling.id)?.nextStep,sibling.nextStep);
 assert.equal((await f.update(a,sibling,{nextStep:'Paused edit.'})).status,409);
 f.allow([b]);assert.equal((await f.request(a,base)).status,404);assert.deepEqual((await f.view(b)).entries,[]);
});
