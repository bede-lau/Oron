import assert from 'node:assert/strict';
import test from 'node:test';
import {observeStudentLemmy,studentLemmyUrl,verifyStudentLemmy,type StudentLemmyBinding} from '../lib/oron/student-lemmy-watch.ts';
import {studentFeedLabel} from '../lib/oron/student-watch-feeds.ts';

const origin='https://lemmy.world',community:StudentLemmyBinding={id:2478,title:'Technology'};
const communityRow=(extra:Record<string,unknown>={})=>({id:2478,name:'technology',title:'Technology',actor_id:origin+'/c/technology',local:true,visibility:'Public',deleted:false,removed:false,hidden:false,nsfw:false,...extra});
const communityResponse=(extra:Record<string,unknown>={})=>Response.json({community_view:{community:communityRow(extra)}});
const post=(id:number,extra:Record<string,unknown>={})=>({post:{id,community_id:2478,local:true,deleted:false,removed:false,nsfw:false,name:`News ${id}`,published:'2026-12-01T10:00:00Z',ap_id:'https://remote.example/posts/secret',thumbnail_url:'https://media.example/private.png',...extra},community:communityRow()});
const json=(posts:unknown[])=>Response.json({posts});

test('canonical Lemmy.World URLs accept one exact community path only',()=>{
 assert.equal(studentLemmyUrl('https://lemmy.world/c/technology'),'https://lemmy.world/c/technology');
 assert.equal(studentLemmyUrl('https://lemmy.world/c/technology/'),'https://lemmy.world/c/technology');
 for(const value of ['http://lemmy.world/c/technology','https://lemmy.world.evil/c/technology','https://lemmy.world:443/c/technology','https://lemmy.world/c/technology?sort=New','https://lemmy.world/post/1','https://remote.example/c/technology','https://lemmy.world/c/a.b','https://lemmy.world/c/../admin'])assert.equal(studentLemmyUrl(value),null,value);
});

test('community verification uses one fixed exact public identity and rejects private, remote or mismatched communities',async()=>{
 const requests:string[]=[],fetcher:typeof fetch=async(input,init)=>{requests.push(String(input));assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');assert.equal(new Headers(init?.headers).get('accept'),'application/json');return communityResponse();};
 assert.deepEqual(await verifyStudentLemmy('https://lemmy.world/c/technology',fetcher),community);
 assert.deepEqual(requests,[origin+'/api/v3/community?name=technology']);
 for(const fields of [{id:0},{local:false},{visibility:'Local'},{deleted:true},{removed:true},{hidden:true},{nsfw:true},{actor_id:'https://elsewhere.example/c/technology'}])
  await assert.rejects(verifyStudentLemmy('https://lemmy.world/c/technology',async()=>communityResponse(fields)));
 assert.equal((await verifyStudentLemmy('https://lemmy.world/c/technology',async()=>communityResponse({title:'\u202eHostile'}))).title,'Hostile');
 assert.equal((await verifyStudentLemmy('https://lemmy.world/c/technology',async()=>communityResponse({title:'A'.repeat(139)+' B'}))).title,'A'.repeat(139));
 let calls=0;await assert.rejects(verifyStudentLemmy('https://lemmy.world/c/technology',async()=>{calls++;return new Response(null,{status:302,headers:{location:'https://elsewhere.example/'}});}));assert.equal(calls,1);
});

test('observer reads exact local community and latest 20 posts; first read is silent and later stable IDs notify once',async()=>{
 const addresses:string[]=[],now=Date.parse('2026-12-02T10:00:00Z');let posts=[post(12),post(11),post(13,{deleted:true}),post(14,{removed:true}),post(15,{nsfw:true}),post(17,{local:false})];
 const fetcher:typeof fetch=async(input,init)=>{const address=String(input);addresses.push(address);assert.equal(init?.redirect,'manual');assert.equal(init?.credentials,'omit');return address.includes('/api/v3/community?')?communityResponse():json(posts);};
 const first=await observeStudentLemmy(community,'https://lemmy.world/c/technology',null,fetcher,now);
 assert.deepEqual(first.changes,[]);assert.deepEqual(first.latest.map(row=>row.id),['12','11']);assert.equal(first.latest[0].url,origin+'/post/12');assert.equal(first.latest[0].title,'News 12');
 assert.equal(addresses[0],origin+'/api/v3/community?name=technology');assert.equal(addresses[1],origin+'/api/v3/post/list?community_id=2478&type_=Local&sort=New&limit=20');
 assert.equal(first.checkedAt,now);assert.match(first.baseline,/"seen":\["12","11"\]/u);
 assert.equal(studentFeedLabel(first.latest[0]),'Lemmy post · 2026-12-01 10:00 UTC · News 12');
 posts=[post(12),post(11),post(16,{name:'New local discussion',published:'2026-12-02T10:30:00Z'})];
 const second=await observeStudentLemmy(community,'https://lemmy.world/c/technology',first.baseline,fetcher,now+60*60_000);
 assert.deepEqual(second.changes.map(row=>row.id),['16']);assert.deepEqual(second.latest.map(row=>row.id),['12','11','16']);
 const replay=await observeStudentLemmy(community,'https://lemmy.world/c/technology',second.baseline,fetcher,now+60*60_000);
 assert.deepEqual(replay.changes,[]);
 assert.doesNotMatch(JSON.stringify(second.latest),/remote\.example|media\.example|thumbnail|ap_id/u);
});

test('observer fails closed on a cross-community row and preserves the caller baseline on provider errors',async()=>{
 const prior=JSON.stringify({asOf:Date.parse('2026-12-01T10:00:00Z'),seen:['10']});
 await assert.rejects(observeStudentLemmy(community,'https://lemmy.world/c/technology',prior,async input=>String(input).includes('/community?')?communityResponse():json([{...post(11),community:communityRow({id:999})}])));
 await assert.rejects(observeStudentLemmy(community,'https://lemmy.world/c/technology',prior,async input=>String(input).includes('/community?')?communityResponse():new Response(null,{status:503})));
 await assert.rejects(observeStudentLemmy(community,'https://lemmy.world/c/technology?sort=Top',prior,async()=>{throw new Error('must not fetch');}));
});

test('non-local rows are skipped, while an invalid locality flag fails closed',async()=>{
 const now=Date.parse('2026-12-02T10:00:00Z');
 const result=await observeStudentLemmy(community,'https://lemmy.world/c/technology',null,async input=>String(input).includes('/community?')?communityResponse():json([post(12,{local:false}),post(13)]),now);
 assert.deepEqual(result.latest.map(row=>row.id),['13']);
 await assert.rejects(observeStudentLemmy(community,'https://lemmy.world/c/technology',null,async input=>String(input).includes('/community?')?communityResponse():json([post(12,{local:null})]),now));
});
