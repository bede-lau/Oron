import assert from 'node:assert/strict';
import test from 'node:test';
import {contactQuestion} from '../lib/oron/student-chat-contacts.ts';

test('contacts chat distinguishes a saved name from an explicit address request',()=>{
 for(const [prompt,name] of [
  ['Can you look up José Cruz in my contacts?','José Cruz'],
  ['Check my Google Contacts for 林 晨','林 晨'],
  ['please find Aïsha O’Neill in contacts','Aïsha O’Neill'],
 ])assert.deepEqual(contactQuestion(prompt),{name,email:false},prompt);
 for(const [prompt,name] of [
  ['What’s Maya Chen’s email in my Google Contacts?','Maya Chen'],
  ['What is the email address for José Cruz?','José Cruz'],
  ["Show me James' saved email address","James"],
  ["Give me Zoë O'Neill's email","Zoë O'Neill"],
 ])assert.deepEqual(contactQuestion(prompt),{name,email:true},prompt);
});

test('no Contacts provider read for general search, another action, a definition or a broad query',()=>{
 for(const prompt of ['Find Maya Chen','Show my schedule with Gmail','What does my day look like today?',
  'Remind me to look up Maya in my contacts','How does Google Contacts work?','Check Gmail','Show my Google Calendar',
  'I promised to find Maya Chen in my contacts', 'What are my open commitments?'])
  assert.equal(contactQuestion(prompt),null,prompt);
 for(const prompt of ['Find everyone in my contacts', 'Find Maya and Chen in my contacts','Look up Maya in contacts and send a message',
   'What is the email for a student?', 'Give me his email address in my contacts','What’s Maya Chen’s email and send it to Jo?',
   'Find https://example.com in my contacts','Check my contacts for Maya\nChen','What’s Maya Chen’s email password?'])
  assert.equal(contactQuestion(prompt),'clarify',prompt);
});
