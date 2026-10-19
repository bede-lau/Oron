import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeSourceSelection, normalizeNotionReference, sourceFailureKind } from '../lib/oron/source-selection.ts';
import { isSourceEligible, scopeKnowledgeContext } from '../lib/oron/knowledge.ts';

test('source scope excludes unprovenanced and mixed-origin context, revoked and expired captures',()=>{
 const sources=[{id:'a',status:'ready',revision:2},{id:'b',status:'ready',revision:1},{id:'r',status:'stale',accessStatus:'revoked'},{id:'x',status:'ready',expiresAt:10}];
 const memories=[{id:'manual'},{id:'selected',sourceIds:['a']},{id:'mixed',sourceIds:['a','b']},{id:'revoked',sourceIds:['r']}];
 const wiki=[{id:'old',sourceIds:['a'],sourceRevisions:[{id:'a',revision:1}]},{id:'fresh',sourceIds:['a'],sourceRevisions:[{id:'a',revision:2}]}];
 const history=[{id:'u',contextSourceIds:['b']},{id:'a',sourceIds:['a']},{id:'legacy'},{id:'mixed-profile',sourceIds:['a'],unscopedContext:true}];
 const scoped=scopeKnowledgeContext({sources,memories,wiki,history,sourceIds:['a'],now:20});
 assert.deepEqual(scoped.sources.map(row=>row.id),['a']);assert.deepEqual(scoped.memories.map(row=>row.id),['selected']);assert.deepEqual(scoped.wiki.map(row=>row.id),['fresh']);assert.deepEqual(scoped.history.map(row=>row.id),['a']);
 assert.equal(isSourceEligible(sources[2]),false);assert.equal(isSourceEligible(sources[3],20),false);
 assert.equal(scopeKnowledgeContext({sources,memories,wiki,history,sourceIds:[],now:20}).memories.length,0);
 const full=scopeKnowledgeContext({sources,memories,wiki,history,now:20});assert.deepEqual(full.memories.map(row=>row.id),['manual','selected','mixed']);
});

test('source selection rejects malformed IDs, unsafe scope changes and impossible dates before network',()=>{
 assert.throws(()=>normalizeSourceSelection('gmail',{after:'2026-02-30'}));assert.throws(()=>normalizeSourceSelection('gmail',{after:'2026-10-10',before:'2026-10-01'}));
 assert.throws(()=>normalizeSourceSelection('drive',{folderId:"abcde' or trashed=true"}));assert.throws(()=>normalizeSourceSelection('drive',{mimeTypes:['application/pdf']}));
 assert.throws(()=>normalizeSourceSelection('github',{paths:['../secret']}));assert.throws(()=>normalizeSourceSelection('github',{codeQuery:'word OR repo:other/private'}));
 assert.throws(()=>normalizeSourceSelection('gmail',{limit:101}));assert.throws(()=>normalizeNotionReference('https://evil.example/12345678123456781234567812345678'));
 assert.equal(normalizeNotionReference('https://www.notion.so/Page-12345678123456781234567812345678'),'12345678123456781234567812345678');
 assert.deepEqual(normalizeSourceSelection('gmail',{query:'from:person@example.com',labelIds:['Label_1'],after:'2026-01-01',limit:35}),{query:'from:person@example.com',labelIds:['Label_1'],after:'2026-01-01',limit:35});
});

test('access loss never becomes stale evidence; temporary rate limits and outages can',()=>{
 for(const status of [401,403,404,409])assert.equal(sourceFailureKind({status,message:'denied'}),'revoked');
 assert.equal(sourceFailureKind({status:409,code:'connection_settings_changed'}),'transient');
 assert.equal(sourceFailureKind({status:401,code:'connection_settings_changed'}),'revoked');
 for(const status of [0,429,502,503])assert.equal(sourceFailureKind({status}),'transient');
 assert.equal(sourceFailureKind({status:403,retryAfterSeconds:30,message:'GitHub rate limit reached.'}),'transient');
 assert.equal(sourceFailureKind(new TypeError('bad selection')),'invalid');
});


test('rolling Gmail and Calendar selections refresh their dates and include the current day',()=>{
 const gmail=normalizeSourceSelection('gmail',{query:'in:inbox',lookbackDays:30,after:'2020-01-01',before:'2020-02-01'});
 assert.equal(gmail.lookbackDays,30);assert.equal(gmail.after,new Date(Date.now()-30*86400000).toISOString().slice(0,10));assert.equal(gmail.before,new Date(Date.now()+86400000).toISOString().slice(0,10));
 const calendar=normalizeSourceSelection('calendar',{upcomingDays:14,timeMin:'2020-01-01T00:00:00Z',timeMax:'2020-02-01T00:00:00Z'});assert.equal(calendar.upcomingDays,14);assert.ok(Date.parse(calendar.timeMin!)>=Date.now()-1000);assert.ok(Date.parse(calendar.timeMax!)>=Date.now()+14*86400000-1000);
 assert.throws(()=>normalizeSourceSelection('gmail',{lookbackDays:3651}));assert.throws(()=>normalizeSourceSelection('calendar',{upcomingDays:366}));
});
