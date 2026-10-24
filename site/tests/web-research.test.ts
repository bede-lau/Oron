import test from 'node:test';
import assert from 'node:assert/strict';
import {citationSpans} from '../lib/oron/web-research.ts';

// Citation binding policy: only a validated url_citation span (part + start/end offsets) yields a quote; everything else is unbound.
test('citation spans: validated offsets quote the exact text of their own part; malformed offsets, missing annotations and insecure URLs yield no quote',()=>{
 const parts=[
  {text:'The fair opens on 14 March 2031. Tickets go on sale in January.',annotations:[{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:0,end_index:32},{type:'url_citation',url:'https://example.org/tickets',title:'Tickets',start_index:60,end_index:10},{type:'url_citation',url:'http://insecure.example/x',title:'x',start_index:0,end_index:5}]},
  {text:'Parking is limited.',annotations:[{type:'url_citation',url:'https://example.org/parking',title:'',start_index:0,end_index:19},{type:'url_citation',url:'https://example.org/fair',title:'Example Fair',start_index:0,end_index:999}]},
  {text:'No sources for this part.'},
 ];
 const citations=citationSpans(parts);
 assert.deepEqual(citations.map(c=>[c.url,c.part,c.quote]),[
  ['https://example.org/fair',0,'The fair opens on 14 March 2031.'],
  ['https://example.org/tickets',undefined,undefined],
  ['https://example.org/parking',1,'Parking is limited.'],
 ]);
 assert.equal(citations[2].title,'example.org','an empty title falls back to the host, never to model text');
});
test('citation spans: a title/host collision never borrows another source’s span; the first valid span per URL wins and later invalid ones do not overwrite it',()=>{
 const parts=[{text:'Alpha says yes. Beta says no.',annotations:[{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:0,end_index:15},{type:'url_citation',url:'https://beta.example/b',title:'Alpha',start_index:16,end_index:29},{type:'url_citation',url:'https://alpha.example/a',title:'Beta',start_index:-1,end_index:4}]}];
 const citations=citationSpans(parts);
 assert.deepEqual(citations.map(c=>[c.url,c.quote]),[['https://alpha.example/a','Alpha says yes.'],['https://beta.example/b','Beta says no.']]);
});
