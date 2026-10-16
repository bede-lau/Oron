import test from 'node:test';
import assert from 'node:assert/strict';
import {selectResearchLinks,selectPriorResearchLinks,readResearchResourceUrls,legacyResearchResourceUrls,wantsLinkedResearch,publicTraceUrl} from '../lib/oron/research-input.ts';
test('selects actual research links and never login, unsubscribe, Discord or model-invented links',()=>{const docs=[{id:'message',sourceId:'gmail',title:'Video hackathon preparation',content:'Prepare using the resources https://luma.link/abc\nChallenge repo https://github.com/example/video-challenge\nUnsubscribe https://mail.example/unsubscribe?id=secret\nDiscord https://discord.com/channels/secret'}];const seeds=selectResearchLinks(docs,'Check the NVIDIA model for the video hackathon');assert.deepEqual(seeds.map(x=>x.url),['https://github.com/example/video-challenge','https://luma.link/abc']);assert.ok(seeds.every(x=>x.sourceId==='gmail'&&x.documentId==='message'));});
test('short model followups request investigation, small talk and logistics do not',()=>{assert.equal(wantsLinkedResearch('Can you check what NVIDIA model to use'),true);assert.equal(wantsLinkedResearch('What time do doors open?'),false);assert.equal(wantsLinkedResearch('Thanks!'),false);});
test('tracking identifiers never enter persisted traces',()=>{assert.equal(publicTraceUrl('https://example.com/resources?recipient=private#token'),'https://example.com/resources');assert.equal(publicTraceUrl('https://example.com/'+'x'.repeat(100)),'https://example.com/[private-link]');});
test('public discovery receives only canonical public URLs and no source body or tracking identifiers',async()=>{const {publicDiscoveryQuestion}=await import('../lib/oron/research-input.ts');const q=publicDiscoveryQuestion([{url:'https://tokensand.com/event?recipient=PRIVATE_TRACKER',content:'PRIVATE_PAGE_SENTINEL'},{url:'https://luma.link/secret-shortlink',content:'PRIVATE_SOURCE_SENTINEL'}]);assert.ok(q?.includes('https://tokensand.com/event'));assert.doesNotMatch(q||'',/PRIVATE|secret-shortlink/);assert.equal(publicDiscoveryQuestion([]),null);});
test('public repository discovery stays focused when event overviews crowd the read-page list',async()=>{const {publicDiscoveryQuestion}=await import('../lib/oron/research-input.ts');const pages=['https://tokensand.com/event','https://luma.com/event','https://docs.nvidia.com/vss/latest/','https://www.vastdata.com/blog/public-technical-guide','https://github.com/vast-data/vss-blueprint/tree/main/pipeline'].map(url=>({url:url+'?recipient=PRIVATE_TRACKER',content:'PRIVATE_BODY_SENTINEL'}));const q=publicDiscoveryQuestion(pages)!;assert.match(q,/site:github\.com\/vast-data \(hackathon OR builders OR challenge\)/);assert.ok(q.indexOf('vastdata.com/blog/')<q.indexOf('tokensand.com/event'));assert.doesNotMatch(q,/PRIVATE|luma\.com/);});

test('same-task public continuation retains only bounded canonical URL pointers, with config before architecture',()=>{
 const config='https://github.com/example/builders-challenge/blob/main/config.example',architecture='https://github.com/example/builders-challenge/blob/main/ARCHITECTURE_REFERENCE.md';
 const turns=[{role:'assistant',sourceIds:['gmail'],gmailMessageIds:['event'],researchResourceUrls:[config,architecture],content:{summary:'PRIVATE_PRIOR_FACT',sources:[{url:architecture},{url:config},{url:config},{url:'https://github.com/example/builders-challenge/blob/main/README.md'}]}}];
 const pointers=selectPriorResearchLinks(turns,[{id:'gmail:event',sourceId:'gmail'}]);
 assert.deepEqual(pointers.map(seed=>seed.url),[config,architecture]);
 assert.ok(pointers.every(seed=>seed.sourceId==='gmail'&&seed.documentId===undefined),'a task-level pointer must not invent a specific email-to-URL discovery edge');
 assert.doesNotMatch(JSON.stringify(pointers),/PRIVATE_PRIOR_FACT/);
 assert.deepEqual(selectPriorResearchLinks(turns,[{id:'gmail:different-event',sourceId:'gmail'}]),[]);
 assert.deepEqual(selectPriorResearchLinks(turns,[{id:'gmail:event',sourceId:'other-source'}]),[]);
 assert.deepEqual(selectPriorResearchLinks(turns,[{id:'gmail:event',sourceId:'gmail'},{id:'gmail:another',sourceId:'gmail'}]),[]);
});

test('same-task continuation reuses a verified receipt even when the prior reply omitted that citation',()=>{
 const config='https://github.com/example/builders-challenge/blob/main/config.example',architecture='https://github.com/example/builders-challenge/blob/main/ARCHITECTURE_REFERENCE.md';
 const turns=[{role:'assistant',sourceIds:['gmail'],gmailMessageIds:['event'],researchResourceUrls:[config,architecture],content:{summary:'Use vendor/event-reason.',sources:[{url:architecture}]}}];
 assert.deepEqual(selectPriorResearchLinks(turns,[{id:'gmail:event',sourceId:'gmail'}]).map(seed=>seed.url),[config,architecture]);
});

test('public continuation excludes unscoped/user citations, tracking URLs, private hosts and generic repositories',()=>{
 const urls=['https://github.com/example/builders-challenge/blob/main/config.example?token=private','https://github.com/example/builders-challenge/blob/main/config.example#private','https://mail.google.com/mail/u/0/#all/private','https://github.com/example/generic-blueprint/blob/main/config.example','https://user:secret@github.com/example/challenge/blob/main/config.example'];
 const message={sourceIds:['gmail'],gmailMessageIds:['event'],researchResourceUrls:urls,content:JSON.stringify({sources:urls.map(url=>({url}))})};
 assert.deepEqual(selectPriorResearchLinks([{...message,role:'assistant'}],[{id:'gmail:event',sourceId:'gmail'}]),[]);
 assert.deepEqual(selectPriorResearchLinks([{...message,role:'user',content:{sources:[{url:'https://github.com/example/challenge/blob/main/config.example'}]}}],[{id:'gmail:event',sourceId:'gmail'}]),[]);
});

test('unverified discovery citations and incomplete pages cannot create reusable URL receipts',()=>{
 const config='https://github.com/example/challenge/blob/main/config.example';
 const pages=[{url:config,content:'',truncated:false},{url:config,content:'partial assignment',truncated:true}];
 assert.deepEqual(readResearchResourceUrls(pages),[]);
 assert.deepEqual(readResearchResourceUrls([{url:config,content:'MODEL=nvidia/verified',truncated:false}]),[config]);
 const message={role:'assistant',sourceIds:['gmail'],gmailMessageIds:['event'],researchResourceUrls:[],content:{sources:[{url:config}]}};
 assert.deepEqual(selectPriorResearchLinks([message],[{id:'gmail:event',sourceId:'gmail'}]),[],'a search citation without an actual read receipt must not bypass repository association');
});

test('legacy resource recovery requires the exact captured message, conversation, source and successful read evidence',()=>{
 const url='https://github.com/example/event-challenge/blob/main/config.example';
 const turn={id:'assistant',role:'assistant',conversationId:'chat',taskCaptureId:'capture',sourceIds:['gmail'],content:{}};
 const outcome={result:'answered',taskCaptureId:'capture',conversationId:'chat',sourceIds:['gmail'],observableResult:{messageId:'assistant'},completion:{checks:[{id:'requested_configuration',status:'satisfied'}]},exploration:{trace:[{url,outcome:'fetched',status:200,bytes:100,truncated:false}]}};
 assert.deepEqual(legacyResearchResourceUrls(turn,outcome),[url]);
 for(const bad of [{...outcome,taskCaptureId:'other'},{...outcome,conversationId:'other'},{...outcome,sourceIds:['other']},{...outcome,observableResult:{messageId:'other'}},{...outcome,completion:{checks:[]}},{...outcome,exploration:{trace:[{url,outcome:'failed',status:404,bytes:0,truncated:false}]}}])assert.deepEqual(legacyResearchResourceUrls(turn,bad),[]);
});

test('public discovery preserves descriptive approved article slugs without exposing opaque tracking paths',async()=>{
 const {publicDiscoveryQuestion}=await import('../lib/oron/research-input.ts');
 const article='https://www.vastdata.com/blog/unlock-video-intelligence-build-real-time-video-search-and-ai-summary';
 assert.equal(publicTraceUrl(article+'?recipient=PRIVATE#secret'),article);
 assert.match(publicDiscoveryQuestion([{url:article,content:'Public organizer article'}])||'',/vastdata\.com\/blog\/unlock-video-intelligence/);
 for(const value of ['https://www.vastdata.com/blog/'+'x'.repeat(70),'https://www.vastdata.com/blog/private-campaign/unlock-video-intelligence-build-real-time-video-search-and-ai-summary','https://www.vastdata.com/blog/'+('Ab12Cd34-'.repeat(8)),'https://example.com/unlock-video-intelligence-build-real-time-video-search-and-ai-summary','https://luma.link/unlock-video-intelligence-build-real-time-video-search-and-ai-summary'])assert.match(publicTraceUrl(value),/\[private-link\]/);
 assert.equal(publicTraceUrl('https://user:secret@www.vastdata.com/blog/public-article'),'[invalid link]');
});
