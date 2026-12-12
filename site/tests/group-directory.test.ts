import assert from 'node:assert/strict';
import test from 'node:test';
import {env} from 'cloudflare:workers';
import {groupPlanFixture} from './group-plan-fixture.ts';
import type {Data} from '../lib/oron/store.ts';

test('signed group directory follows current invitation and membership state with a minimal projection',async t=>{
 const f=groupPlanFixture();t.after(f.close);
 const get=(actor:string|null,path='')=>f.request(actor,path);
 const read=async(actor:string,path='')=>{
  const response=await get(actor,path),data=await response.json() as Data;
  return {response,data};
 };
 const mutate=async(actor:string,id:string,body:Data)=>{
  const current=(await get(actor,id)).json() as Promise<Data>,revision=(await current).revision;
  return f.request(actor,id,{...body,revision});
 };
 assert.equal((await get(null)).status,401);
 assert.equal((await get('outsider')).status,404);
 const initial=await f.request('sam','',{title:'Chemistry group'});assert.equal(initial.status,201);
 const created=await initial.json() as Data,id=String(created.id);
 let result=await read('sam');assert.equal(result.response.headers.get('cache-control'),'no-store');
 assert.deepEqual(result.data,{entries:[{id,title:'Chemistry group',access:'owner'}],next:null});
 assert.equal((await read('mira')).data.entries.length,0);
 assert.equal((await mutate('sam',id,{operation:'invite',participant:'mira'})).status,200);
 result=await read('mira');
 assert.equal(result.data.entries.length,1);
 assert.deepEqual(Object.keys(result.data.entries[0] as Data).sort(),['access','expiresAt','id','title']);
 assert.equal((result.data.entries[0] as Data).access,'invited');
 assert.ok(Number.isSafeInteger((result.data.entries[0] as Data).expiresAt));
 assert.equal('members' in (result.data.entries[0] as Data),false);
 assert.equal('tasks' in (result.data.entries[0] as Data),false);
 assert.equal((await read('jay')).data.entries.length,0,'a pilot participant without membership sees no group');
 const joined=await mutate('mira',id,{operation:'join'});assert.equal(joined.status,200);
 result=await read('mira');assert.deepEqual(result.data.entries,[{id,title:'Chemistry group',access:'member'}]);
 assert.equal((await mutate('mira',id,{operation:'leave'})).status,200);
 assert.equal((await read('mira')).data.entries.length,0,'leaving removes the group from the directory');
 assert.equal((await f.request('mira',id)).status,404);
 assert.equal((await mutate('sam',id,{operation:'invite',participant:'mira'})).status,200);
 assert.equal((await mutate('mira',id,{operation:'decline'})).status,200);
 assert.equal((await read('mira')).data.entries.length,0,'declining removes the pending invitation');
 assert.equal((await mutate('sam',id,{operation:'invite',participant:'mira'})).status,200);
 const pending=(await read('mira')).data.entries[0] as Data;
 const {listStudentGroups}=await import('../lib/oron/group-coordination.ts');
 assert.equal((await listStudentGroups('mira',null,Number(pending.expiresAt)+1)).entries.length,0,'expired invitation is excluded by the same signed list function');
 assert.equal((await mutate('sam',id,{operation:'revoke',participant:'mira'})).status,200);
 assert.equal((await read('mira')).data.entries.length,0,'revoked access is excluded');
 const before=Number(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='coordination-group'").get()?.n);
 Object.assign(env,{GROUP_COORDINATION_PREVIEW:'false'});
 assert.equal((await get('sam')).status,404,'the directory uses the existing default-off preview gate');
 assert.equal(Number(f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='coordination-group'").get()?.n),before,'directory reads make no writes');
});

test('directory pagination is stable, bounded and validates the sole cursor parameter',async t=>{
 const f=groupPlanFixture();t.after(f.close);
 const groups:string[]=[];
 for(let index=0;index<26;index++){
  const response=await f.request('sam','',{title:'Group '+index});assert.equal(response.status,201);
  groups.push(String((await response.json() as Data).id));
 }
 const firstResponse=await f.request('sam','');assert.equal(firstResponse.status,200);
 const first=await firstResponse.json() as {entries:{id:string;title:string;access:string;expiresAt?:number}[];next:string|null};
 assert.equal(first.entries.length,25);assert.ok(first.next);assert.equal(first.next,first.entries.at(-1)?.id);
 assert.ok(first.entries.every(entry=>entry.access==='owner'&&!('expiresAt' in entry)));
 assert.deepEqual(first.entries.map(entry=>entry.id),[...first.entries.map(entry=>entry.id)].sort());
 const nextResponse=await f.request('sam','?after='+encodeURIComponent(first.next));assert.equal(nextResponse.status,200);
 const second=await nextResponse.json() as typeof first;
 assert.deepEqual(second.entries.map(entry=>entry.id),[...second.entries.map(entry=>entry.id)].sort());
 assert.equal(second.entries.length,1);assert.equal(second.next,null);
 assert.equal(new Set([...first.entries,...second.entries].map(entry=>entry.id)).size,26);
 assert.deepEqual(new Set([...first.entries,...second.entries].map(entry=>entry.id)),new Set(groups));
 for(const query of ['?after=invalid','?after='+first.next+'&after='+first.next,'?after='+first.next+'&actor=mira'])assert.equal((await f.request('sam',query)).status,400);
});
