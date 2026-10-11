import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sourceCitationUrl} from '../lib/oron/source-links.ts';
test('private captures receive a stable owner-protected citation; credential-bearing links are never returned',()=>{
 assert.equal(sourceCitationUrl({id:'abc',url:''},'https://oron.test'), 'https://oron.test/source/abc');
 assert.equal(sourceCitationUrl({id:'a/b',url:'https://user:secret@example.com'},'https://oron.test'), 'https://oron.test/source/a%2Fb');
 assert.equal(sourceCitationUrl({id:'x',url:'https://github.com/bede-lau/Oron'}), 'https://github.com/bede-lau/Oron');
 assert.equal(sourceCitationUrl({id:'x'}),null);
 assert.equal(sourceCitationUrl({id:'x'},'http://example.com'),null);
});
