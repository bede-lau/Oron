import test from 'node:test';
import assert from 'node:assert/strict';
import {assessTaskCompletion,bindVerifiedConfigurationCitation,type CompletionEvidence} from '../lib/oron/task-completion.ts';
const base:CompletionEvidence={mailboxRequested:false,mailboxStatus:'skipped',mailboxMatches:0,linksRequested:false,pagesRead:0,linkFailures:0,externalActionRequested:false};
const reply={summary:'Supported fact.',sections:[],sources:[{title:'Received evidence',url:'https://example.com/source'}],followUp:null};
test('an answer without requested mailbox evidence is never marked supported',()=>{const r=assessTaskCompletion(reply,{...base,mailboxRequested:true,mailboxStatus:'searched'});assert.equal(r.status,'incomplete');assert.match(r.limitations.join(' '),/No matching/);});
test('a link task requires actual reads and received citations, not a fluent answer',()=>{assert.equal(assessTaskCompletion(reply,{...base,linksRequested:true}).status,'incomplete');assert.equal(assessTaskCompletion({...reply,sources:[]},{...base,linksRequested:true,pagesRead:3,linkedUrls:['https://example.com/source']}).status,'incomplete');assert.equal(assessTaskCompletion(reply,{...base,linksRequested:true,pagesRead:3,linkedUrls:['https://example.com/source']}).status,'evidence_ready');});
test('external action success requires a real provider receipt and remains unavailable',()=>{assert.equal(assessTaskCompletion({...reply,summary:'Sent successfully.'},{...base,externalActionRequested:true}).status,'action_unavailable');});
test('partial exploration is explicit even when the supported answer is useful',()=>{const r=assessTaskCompletion(reply,{...base,linksRequested:true,pagesRead:2,linkFailures:1,linkedUrls:['https://example.com/source']});assert.match(r.limitations[0],/partial/);});
test('required clarification never counts as a fully supported completed answer',()=>{assert.equal(assessTaskCompletion({...reply,followUp:'Which event?'},base).status,'needs_input');});

test('unrelated citations cannot satisfy linked research',()=>{assert.equal(assessTaskCompletion(reply,{...base,linksRequested:true,pagesRead:3,linkedUrls:['https://example.com/different']}).status,'incomplete');});
test('writing proposed text is different from requesting an unsupported mutation',async()=>{const {requestsUnavailableAction}=await import('../lib/oron/task-completion.ts');for(const request of ['Send the email','Please archive it','Can you reply to the organizer','Remember that I like short answers'])assert.equal(requestsUnavailableAction(request),true);for(const request of ['Draft a reply to the organizer','What does my email say?','Explain how to send it'])assert.equal(requestsUnavailableAction(request),false);});
test('citing a shared config with only its embedding ID cannot satisfy the reasoner requirement',()=>{const r=assessTaskCompletion({...reply,summary:'Use vendor/embed-v1.'},{...base,linksRequested:true,pagesRead:1,linkedUrls:['https://example.com/source'],requiredTargetUrls:['https://example.com/source'],targetValues:['vendor/reason-v1']});assert.equal(r.status,'incomplete');assert.equal(r.checks.find(c=>c.id==='requested_configuration')?.status,'missing');});
test('a claimed model suffix cannot satisfy exact configuration completion even with a valid configuration citation',()=>{for(const suffix of ['-preview','.preview','/extra','_extra'])assert.equal(assessTaskCompletion({...reply,summary:'Use vendor/reason-v1'+suffix+'.'},{...base,requiredTargetUrls:['https://example.com/source'],targetValues:['vendor/reason-v1']}).status,'incomplete');});
test('a supported exact model ID promotes its already-read configuration when the model cited only architecture',()=>{
 const repaired=bindVerifiedConfigurationCitation({...reply,summary:'Use nvidia/cosmos3-reason.',sources:[{title:'Architecture',url:'https://github.com/vast-data/vast-builders-challenge/blob/main/ARCHITECTURE_REFERENCE.md'}]},[{url:'https://github.com/vast-data/vast-builders-challenge/blob/main/config.example',identifiers:['nvidia/cosmos3-reason'],title:'Hackathon configuration'}]);
 assert.deepEqual(repaired.sources.map(source=>source.url),['https://github.com/vast-data/vast-builders-challenge/blob/main/ARCHITECTURE_REFERENCE.md','https://github.com/vast-data/vast-builders-challenge/blob/main/config.example']);
 assert.equal(assessTaskCompletion(repaired,{...base,linksRequested:true,pagesRead:2,linkedUrls:repaired.sources.map(source=>source.url),requiredTargetUrls:['https://github.com/vast-data/vast-builders-challenge/blob/main/config.example'],targetValues:['nvidia/cosmos3-reason']}).status,'evidence_ready');
});
test('configuration citation binding requires a full supported identifier and never adds an unsupported source',()=>{
 const config={url:'https://github.com/example/event/blob/main/config.example',identifiers:['vendor/reason-v1'],title:'Event configuration'};
 for(const summary of ['Use vendor/reason-v1-preview.','Use vendor/reason-v1.preview.','Use vendor/reason-v1/extra.','Use vendor/reason-v1_extra.','Use vendor/embed-v1.','The configured model is unknown.']){
  const result=bindVerifiedConfigurationCitation({...reply,summary},[config]);
  assert.deepEqual(result.sources,reply.sources,summary);
 }
 assert.deepEqual(bindVerifiedConfigurationCitation({...reply,summary:'Use vendor/reason-v1.'},[]).sources,reply.sources);
});
test('configuration binding preserves an existing title and bounds sources to five',()=>{
 const config={url:'https://github.com/example/event/blob/main/config.example',identifiers:['vendor/reason-v1'],title:'Event configuration'};
 const existing={...reply,summary:'Use vendor/reason-v1.',sources:[{title:'Original title',url:config.url}]};
 assert.equal(bindVerifiedConfigurationCitation(existing,[config]).sources[0].title,'Original title');
 const full={...reply,summary:'Use vendor/reason-v1.',sources:Array.from({length:5},(_,index)=>({title:`Source ${index}`,url:`https://example.com/${index}`}))};
 const repaired=bindVerifiedConfigurationCitation(full,[config]);
 assert.equal(repaired.sources.length,5);assert.equal(repaired.sources.at(-1)?.url,config.url);
});
