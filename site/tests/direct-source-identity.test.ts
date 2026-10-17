import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveDirectSourceEvidence} from '../lib/oron/direct-source-identity.ts';
import type {DirectSourceEvidence} from '../lib/oron/direct-source-reply.ts';

function evidence(id:string,sourceId:string,title:string,url:string|null|undefined,content='saved content'):DirectSourceEvidence{
 return {id,sourceId,title,url,content,capturedAt:'2026-01-01T00:00:00.000Z',freshness:'snapshot',partial:false};
}

test('an explicit artifact must match its title, not unrelated content or a similar title',()=>{
 const sources=[{id:'notion-source',provider:'notion'}];
 const context=[
  evidence('other','notion-source','Other notes','https://www.notion.so/other','Python Notes contains the requested answer'),
  evidence('similar','notion-source','Python Notes Archive','https://www.notion.so/archive','needle'),
 ];
 assert.deepEqual(resolveDirectSourceEvidence({provider:'notion',artifactName:'Python Notes'},context,sources),{status:'missing',sources:[]});
});

test('matching names from two document URLs remain ambiguous after title normalization',()=>{
 const context=[
  evidence('one','notion-source','Python Notes','https://www.notion.so/one'),
  evidence('two','notion-source','📚 PYTHON NOTES','https://www.notion.so/two'),
 ];
 assert.deepEqual(resolveDirectSourceEvidence({provider:'notion',artifactName:'python notes'},context,[{id:'notion-source',provider:'notion'}]),{status:'ambiguous',sources:[]});
});

test('normalizes Unicode, emoji and case while retaining every chunk of the matched URL in order',()=>{
 const chunks=[
  evidence('first','drive-source','📚 ＰＹＴＨＯＮ Notes','https://drive.google.com/open?id=doc','first chunk'),
  evidence('second','drive-source','PYTHON NOTES','https://drive.google.com/open?id=doc','second chunk'),
 ];
 const unrelated=evidence('other','drive-source','Other Notes','https://drive.google.com/open?id=other');
 assert.deepEqual(resolveDirectSourceEvidence({provider:'drive',artifactName:'python notes'},[chunks[0],unrelated,chunks[1]],[{id:'drive-source',provider:'drive'}]),{status:'resolved',sources:chunks});
});

test('a matching title cannot cross a parent provider boundary',()=>{
 const notion=evidence('notion','notion-source','Python Notes','https://www.notion.so/page');
 const drive=evidence('drive','drive-source','Python Notes','https://drive.google.com/open?id=doc');
 const parents=[{id:'notion-source',provider:'notion'},{id:'drive-source',provider:'drive'}];
 assert.deepEqual(resolveDirectSourceEvidence({provider:'notion',artifactName:'Python Notes'},[drive,notion],parents),{status:'resolved',sources:[notion]});
 assert.deepEqual(resolveDirectSourceEvidence({provider:'notion',artifactName:'Python Notes'},[drive],parents),{status:'missing',sources:[]});
});

test('a named artifact without a canonical HTTPS URL cannot resolve',()=>{
 const parents=[{id:'notion-source',provider:'notion'}];
 for(const url of [undefined,null,'','http://www.notion.so/page','https://user:pass@www.notion.so/page','https://www.notion.so']){
  const result=resolveDirectSourceEvidence({provider:'notion',artifactName:'Python Notes'},[evidence('one','notion-source','Python Notes',url)],parents);
  assert.notEqual(result.status,'resolved',`invalid URL ${String(url)} must not identify an artifact`);
 }
});
