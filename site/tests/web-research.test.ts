import test from 'node:test';
import assert from 'node:assert/strict';
import {citationSpans} from '../lib/oron/web-research.ts';

// Citation offsets bind output provenance. The bounded surrounding text remains model claim context, never a fetched quote.
test('citation spans: only source-listed url_citation annotations with numeric finite integer offsets retain marker provenance and same-part claim context',()=>{
 const parts=[
  {text:'The fair opens on 14 March 2031. 【1†source】 Tickets go on sale in January.',annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:33,end_index:43},{type:'url_citation',url:'https://example.org/tickets',title:'Tickets',start_index:60,end_index:10},{type:'url_citation',url:'https://unknown.example/not-listed',title:'Unknown',start_index:0,end_index:5},{type:'file_citation',url:'https://example.org/fair',title:'Wrong type',start_index:0,end_index:5}]},
  {text:'Parking is limited.',annotations:[{type:'url_citation',url:'https://example.org/parking',title:'',start_index:0,end_index:19},{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:'0',end_index:5},{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:NaN,end_index:5}]},
  {text:'No sources for this part.'},
 ];
 const citations=citationSpans(parts,['https://example.org/fair','https://example.org/tickets','https://example.org/parking']);
 assert.deepEqual(citations.map(c=>[c.url,c.part,c.marker]),[
  ['https://example.org/fair',0,'【1†source】'],
  ['https://example.org/tickets',undefined,undefined],
  ['https://example.org/parking',1,'Parking is limited.'],
 ]);
 assert.match(citations[0].modelClaimContext||'',/opens on 14 March 2031/,'marker-only offsets retain the preceding factual model claim');
 assert.equal(citations[2].title,'example.org','an empty title falls back to the host, never to model text');
});
test('citation spans: a title/host collision never borrows another source’s span; the first valid span per URL wins and later invalid ones do not overwrite it',()=>{
 const parts=[{text:'Alpha says yes. Beta says no.',annotations:[{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:0,end_index:15},{type:'url_citation',url:'https://beta.example/b',title:'Alpha',start_index:16,end_index:29},{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:-1,end_index:4}]}];
 const citations=citationSpans(parts,['https://alpha.example/a','https://beta.example/b']);
 assert.deepEqual(citations.map(c=>[c.url,c.marker]),[['https://alpha.example/a','Alpha says yes.'],['https://beta.example/b','Beta says no.']]);
});
