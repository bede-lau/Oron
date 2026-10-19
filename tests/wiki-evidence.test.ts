import assert from 'node:assert/strict';
import test from 'node:test';
import {selectWikiEvidence} from '../lib/oron/wiki-evidence.ts';

function item(sourceId:string,id:string,content:string){return {id,sourceId,provider:sourceId,title:id,url:`https://example.com/${id}`,content,parentRevision:4};}

test('wiki evidence respects the character and document bounds while sampling parents evenly',()=>{
 const input=[
  ...Array.from({length:12},(_,index)=>item('gmail','mail-'+index,'a'.repeat(5000))),
  ...Array.from({length:12},(_,index)=>item('drive','drive-'+index,'b'.repeat(5000))),
  ...Array.from({length:12},(_,index)=>item('notion','notion-'+index,'c'.repeat(5000))),
 ];
 const selected=selectWikiEvidence(input,{maxDocuments:9,maxTotalChars:20_000,maxDocumentChars:4_000});
 assert.equal(selected.documents.length,9);
 assert.ok(selected.contentCharacters<=20_000);
 assert.deepEqual(new Set(selected.documents.map(value=>value.sourceId)),new Set(['gmail','drive','notion']));
 assert.equal(selected.omittedDocuments,27);
 assert.ok(selected.documents.every(value=>value.excerpted&&value.partial&&value.excerpt.length<=4000));
 assert.deepEqual(selectWikiEvidence(input,{maxDocuments:9,maxTotalChars:20_000,maxDocumentChars:4_000}),selected);
});

test('manual saved notes remain eligible evidence and empty content is excluded',()=>{
 const result=selectWikiEvidence([item('note','manual:one','Owner-authored note'),item('drive','empty','   ')]);
 assert.equal(result.documents.length,1);
 assert.equal(result.documents[0].id,'manual:one');
 assert.equal(result.documents[0].partial,false);
 assert.equal(result.omittedDocuments,0);
});

test('unused provider quota reaches deeper documents in a single remaining parent',()=>{
 const selection=selectWikiEvidence([
  ...Array.from({length:8},(_,index)=>item('gmail','mail-'+index,'Saved email content')),
  item('drive','only-drive','Saved document content'),
 ],{maxDocuments:6,maxTotalChars:10000,maxDocumentChars:1000});
 assert.equal(selection.documents.length,6);
 assert.equal(selection.documents.filter(item=>item.provider==='gmail').length,5);
 assert.equal(selection.documents.filter(item=>item.provider==='drive').length,1);
});

test('provider quotas keep a wide source set from crowding out smaller connectors',()=>{
 const providers=['calendar','drive','gmail','github','notion','note'];
 const input=providers.flatMap(provider=>Array.from({length:10},(_,index)=>({
  id:`${provider}-parent-${index}`,sourceId:`${provider}-parent-${index}`,provider,title:`${provider} ${index}`,
  url:`https://example.com/${provider}/${index}`,content:`Evidence from ${provider} parent ${index}.`,parentRevision:8,
 })));
 const selected=selectWikiEvidence(input,{maxDocuments:18,maxTotalChars:18_000,maxDocumentChars:1000});
 assert.equal(selected.documents.length,18);
 assert.deepEqual(new Set(selected.documents.map(value=>value.provider)),new Set(providers));
 for(const provider of providers)assert.equal(selected.documents.filter(value=>value.provider===provider).length,3);
});
