import test from 'node:test';
import assert from 'node:assert/strict';
import {planRoute} from '../lib/oron/router.ts';
test('short multi-hop followups use the standard model without enabling new tools',()=>{const r=planRoute('Which model?',false,{fast:'cheap',standard:'capable',multiStep:true});assert.equal(r.tier,'standard');assert.equal(r.model,'capable');assert.equal(r.web,false);assert.equal(r.maxToolCalls,0);assert.equal(r.reason,'multi_hop_evidence_investigation');});
test('greetings keep the cheap route and multi-hop budgets remain enforced',()=>{assert.equal(planRoute('Hello',false,{fast:'cheap',standard:'capable'}).model,'cheap');assert.throws(()=>planRoute('Which model?',false,{multiStep:true,standard:'capable',outputUsdPerMillion:{capable:1000},maxCostUsd:0.01}),/budget/);});
