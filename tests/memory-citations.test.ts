import test from 'node:test';
import assert from 'node:assert/strict';
import { bindMemoryEvidenceCitations } from '../lib/oron/memory-citations.ts';
const memory={title:'Email preference',content:'The owner prefers short emails.',evidence:[{url:'https://oron.example/chat-source/owner-message'}]};
const known=new Set([memory.evidence[0].url]);
const reply=(summary:string)=>({summary,sections:[],sources:[]});
test('a complete affirmative saved assertion retains its exact source even if synthesis omits it',()=>{
 assert.deepEqual(bindMemoryEvidenceCitations(reply('You prefer short emails.'),[memory],known,3).sources,[{title:'Email preference',url:memory.evidence[0].url}]);
});
test('refusals, questions, contradictions and overlapping paraphrases do not acquire a memory citation',()=>{
 for(const text of ['I have no saved email preference.','You prefer short emails?','You do not prefer short emails.','Short emails are a general preference.','You prefer long emails.'])assert.deepEqual(bindMemoryEvidenceCitations(reply(text),[memory],known,3).sources,[]);
});
test('untrusted and duplicate evidence URLs are never appended',()=>{
 assert.equal(bindMemoryEvidenceCitations(reply('You prefer short emails.'),[memory],new Set(),3).sources.length,0);
 const original={...reply('You prefer short emails.'),sources:[{title:'Original',url:memory.evidence[0].url}]};
 assert.deepEqual(bindMemoryEvidenceCitations(original,[memory],known,3).sources,original.sources);
});
