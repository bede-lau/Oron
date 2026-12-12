import assert from 'node:assert/strict';
import test from 'node:test';
import {commitmentQuestion} from '../lib/oron/student-open-commitments.ts';

test('student phrasing maps to explicit commitment filters without swallowing actions',()=>{
 for(const text of ["what haven't I finished yet?", "Can you show me what I haven't finished?", 'what do i still need to do', 'What’s on my plate?', 'what have i not done yet', 'show my open commitments'])
  assert.deepEqual(commitmentQuestion(text),{filter:'all'},text);
 for(const text of ['Is anything overdue?', 'what’s overdue?','show my overdue tasks'])
  assert.deepEqual(commitmentQuestion(text),{filter:'overdue'},text);
 for(const text of ['show my commitments for tomorrow','What tasks are due tomorrow?', 'what’s due tmr?'])
  assert.deepEqual(commitmentQuestion(text),{filter:'tomorrow'},text);
 for(const text of ['show my open tasks for today','what is due today?'])
  assert.deepEqual(commitmentQuestion(text),{filter:'today'},text);
 for(const text of ['What do I owe Maya?', 'my commitments to Maya', 'What did I promise Maya?'])
  assert.deepEqual(commitmentQuestion(text),{filter:'person',person:'Maya'},text);
 for(const text of ['Can you send Maya my open tasks?', 'remind me to check what’s due tomorrow', 'What do I owe Maya by Friday?', 'How much do I owe Maya?', 'How do I manage overdue tasks?', 'What did I promise them?', 'Check my calendar', 'mark all open tasks complete','Tell me about my bank account', 'show my commitments for tomorrow and cancel them'])
  assert.equal(commitmentQuestion(text),null,text);
});
