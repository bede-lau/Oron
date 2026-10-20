import assert from 'node:assert/strict';
import test from 'node:test';
import {withoutRenderedTerminalPeriod,withoutTerminalPeriod} from '../lib/oron/final-text.ts';

test('removes only one final sentence period',()=>{
 assert.equal(withoutTerminalPeriod('I can make it later probably.'),'I can make it later probably');
 assert.equal(withoutTerminalPeriod('Hey, how are you? I’m free later probably.'),'Hey, how are you? I’m free later probably');
});

test('preserves ellipses, questions, quoted periods, and internal punctuation',()=>{
 for(const value of ['Thinking...','Are you free?','She said “I’m free.”','Hey, I’m free. Let’s meet later','Read https://example.com/path?x=1'])assert.equal(withoutTerminalPeriod(value),value);
 assert.equal(withoutTerminalPeriod('https://example.com.'),'https://example.com');
 assert.equal(withoutTerminalPeriod('See [source].'),'See [source]');
});

test('changes only the final segment a reply renderer will show',()=>{
 const reply=withoutRenderedTerminalPeriod({summary:'The answer is ready.',sections:[{title:'Details',items:['First point.','Last point.']}],sources:[{title:'Source.',url:'https://example.com/reference.'}],followUp:'What should we do next.'});
 assert.equal(reply.summary,'The answer is ready.');
 assert.deepEqual(reply.sections[0].items,['First point.','Last point.']);
 assert.equal(reply.sources[0].title,'Source.');
 assert.equal(reply.sources[0].url,'https://example.com/reference.');
 assert.equal(reply.followUp,'What should we do next');
});
