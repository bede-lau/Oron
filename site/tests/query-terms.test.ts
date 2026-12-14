import assert from 'node:assert/strict';
import {test} from 'node:test';
import {knowledgeQueryTerms} from '../lib/oron/knowledge.ts';
import {resolveTaskPlan} from '../lib/oron/task-plan.ts';

test('document and task terms keep different vocabularies, grammars and bounds', () => {
  const prefix = "Which Drive FILE Gmail Notion access tomorrow recent use know O'Neil Lab-5 明日 𐐨𐐩";
  for (let count = 0; count <= 64; count++) {
    const unique = Array.from({length: count}, (_, i) => 'slot' + i);
    const query = [prefix, ...unique.flatMap(word => [word.toUpperCase(), 'please', word]), prefix].join(' ');
    const task = ['drive', 'file', 'gmail', 'notion', "o'neil", 'lab-5', ...unique];
    const document = ['access', 'tomorrow', 'recent', 'use', 'know', 'neil', 'lab', '明日', '𐐨𐐩', ...unique];
    assert.deepEqual(knowledgeQueryTerms(query), document);
    const plan = resolveTaskPlan({latestUserMessage: query});
    assert.deepEqual(plan.topic, task.slice(0, 24));
    assert.deepEqual(plan.sourceStrategy.queryTerms, task.slice(0, 16));
    assert.notEqual(plan.topic, plan.sourceStrategy.queryTerms);
  }
});
