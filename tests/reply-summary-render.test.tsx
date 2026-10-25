import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ReplyCard,type Reply} from '../app/oron-shared.tsx';

const reply=(summary:string):Reply=>({summary,sections:[],sources:[],followUp:null});

test('ReplyCard renders explicit summary markers as semantic lists and escapes provider text',()=>{
 const html=renderToStaticMarkup(createElement(ReplyCard,{reply:reply('Today:\n\n- First <img src=x onerror=alert(1)>\n- Second & ready')}));
 assert.match(html,/<p>Today:<\/p>/);
 assert.match(html,/<ul class="reply-summary-list"><li><span>First &lt;img src=x onerror=alert\(1\)&gt;<\/span><\/li><li><span>Second &amp; ready<\/span><\/li><\/ul>/);
 assert.doesNotMatch(html,/<img\b/);
});

test('simple summaries remain paragraphs and ordered lists keep their numeric start',()=>{
 const simple=renderToStaticMarkup(createElement(ReplyCard,{reply:reply('A short answer with one-to-one wording.')}));
 assert.match(simple,/<p>A short answer with one-to-one wording\.<\/p>/);
 assert.doesNotMatch(simple,/<(?:ul|ol)\b/);

 const ordered=renderToStaticMarkup(createElement(ReplyCard,{reply:reply('2. Second step\n3. Third step')}));
 assert.match(ordered,/<ol class="reply-summary-list reply-summary-list--ordered" start="2"><li><span>Second step<\/span><\/li><li><span>Third step<\/span><\/li><\/ol>/);
});
