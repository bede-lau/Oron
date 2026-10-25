import assert from 'node:assert/strict';
import test from 'node:test';
import {parseReplySummaryBlocks} from '../lib/oron/reply-summary-blocks.ts';

test('an intro, explicit bullet block, and outro become separate semantic blocks',()=>{
 assert.deepEqual(parseReplySummaryBlocks('Here are the options.\n\n- First option\n- Second option\n\nI can help choose.'),[
  {type:'paragraph',text:'Here are the options.'},
  {type:'unordered-list',items:['First option','Second option']},
  {type:'paragraph',text:'I can help choose.'},
 ]);
});

test('sequential ordered markers become a numbered list and indented continuations stay with their item',()=>{
 assert.deepEqual(parseReplySummaryBlocks('Steps:\n1. Open settings\n  Then choose Calendar\n2. Connect Google'),[
  {type:'paragraph',text:'Steps:'},
  {type:'ordered-list',start:1,items:['Open settings\n  Then choose Calendar','Connect Google']},
 ]);
});

test('ordinary inline hyphens and a lone marker remain plain text',()=>{
 assert.deepEqual(parseReplySummaryBlocks('One-to-one planning is useful.\n- A single note'),[
  {type:'paragraph',text:'One-to-one planning is useful.\n- A single note'},
 ]);
});

test('non-sequential ordered lines remain literal text',()=>{
 assert.deepEqual(parseReplySummaryBlocks('1. First\n3. Third'),[
  {type:'paragraph',text:'1. First\n3. Third'},
 ]);
});

test('unsafe integers, leading zeroes, and year labels remain literal text',()=>{
 for(const value of [
  '9007199254740993. Source ID\n9007199254740994. Source ID',
  '01. First\n02. Second',
  '2026. Year fact\n2027. Next year fact',
 ])assert.deepEqual(parseReplySummaryBlocks(value),[{type:'paragraph',text:value}]);
});
