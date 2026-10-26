import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserFixtureServer} from './browser-fixture-server.mjs';
import {browserForms,BrowserFormError} from '../lib/oron/browser-forms';

const OWNER='owner',EXT='abcdefghijklmnopabcdefghijklmnop';
async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
 const f=await createBrowserFixtureServer();t.after(f.close);
 const store=browserForms(f.database as D1Database,{siteOrigin:f.origin});
 const deviceId=crypto.randomUUID(),pair=await store.pairing(OWNER,{deviceId,extensionId:EXT});await store.connect(OWNER,{code:pair.code,deviceId,extensionId:EXT});
 return {...f,store,deviceId};
}

test('observe records a bounded read-only page view for a paired device and never creates a proposal, grant or inspection',async t=>{
 const f=await fixture(t);
 const page={url:'https://docs.example.test/pricing?plan=team#top',title:'  Pricing   plans  ',headings:['Team','Enterprise','',42,'x'.repeat(400)],fieldCount:3,formCount:1};
 const observation=await f.store.observe(OWNER,f.deviceId,page);
 assert.equal(observation.readOnly,true);assert.equal(observation.url,'https://docs.example.test/pricing','query strings never land in observations');assert.equal(observation.origin,'https://docs.example.test');
 assert.equal(observation.title,'Pricing plans');assert.deepEqual(observation.headings,['Team','Enterprise','x'.repeat(160)]);assert.equal(observation.fieldCount,3);
 const kinds=(await f.database.prepare("SELECT kind,COUNT(*) AS n FROM records WHERE owner=? GROUP BY kind").bind(OWNER).all()).results as unknown as {kind:string;n:number}[];
 assert.ok(kinds.some(k=>k.kind==='browser-observation'&&k.n===1));
 for(const kind of ['browser-inspection','browser-proposal','browser-grant'])assert.ok(!kinds.some(k=>k.kind===kind),`${kind} is never derived from an observation`);
 const state=await f.store.state(OWNER);
 assert.equal(state.proposals.length,0);assert.equal(state.inspections.length,0);
 const listed=await f.store.observations(OWNER);
 assert.equal(listed.length,1);assert.equal(listed[0].id,observation.id);
 // Local owned fixture over http is allowed, other http is not; strangers and revoked devices are refused.
 await f.store.observe(OWNER,f.deviceId,{url:f.origin+'/browser-fixture',title:'Fixture'});
 await assert.rejects(f.store.observe(OWNER,f.deviceId,{url:'http://plain.example.test/'}),(e:unknown)=>e instanceof BrowserFormError&&/owned local fixture/.test(e.message));
 await assert.rejects(f.store.observe(OWNER,f.deviceId,{url:'not a url'}),/invalid|URL/);
 await assert.rejects(f.store.observe(OWNER,f.deviceId,{}),/page URL/);
 await assert.rejects(f.store.observe(OWNER,crypto.randomUUID(),page),/not paired/);
 await f.store.revoke(OWNER,f.deviceId);
 await assert.rejects(f.store.observe(OWNER,f.deviceId,page),/not paired/);
});

test('observations are capped at the most recent fifty per owner',async t=>{
 const f=await fixture(t);
 for(let i=0;i<55;i++)await f.store.observe(OWNER,f.deviceId,{url:`https://site.example.test/page/${i}`,title:`Page ${i}`});
 const listed=await f.store.observations(OWNER,50);
 assert.equal(listed.length,50);assert.equal(listed[0].title,'Page 54');assert.ok(!listed.some(o=>o.title==='Page 4'));
 assert.equal((await f.database.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='browser-observation'").first())!.n,50);
});
