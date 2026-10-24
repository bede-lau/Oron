import test from 'node:test';
import assert from 'node:assert/strict';
import {assertOperation,operationFor,IntegrationOperationError} from '../lib/oron/integration-operations.ts';
import {loadNamedSourceDocuments} from '../lib/oron/source-documents.ts';

// Registry gates run at the real execution boundaries (negative cases): a mismatched or unregistered operation
// is rejected before any store or provider access.
test('assertOperation rejects an unregistered id and a mismatched kind/provider/approval/executor',()=>{
 assert.throws(()=>operationFor('vault.write'),IntegrationOperationError);
 assert.throws(()=>assertOperation('gmail.read',{kind:'write'}),IntegrationOperationError);
 assert.throws(()=>assertOperation('drive.read',{provider:'gmail'}),IntegrationOperationError);
 assert.throws(()=>assertOperation('inbox.reply.send',{approval:'none'}),IntegrationOperationError);
 assert.throws(()=>assertOperation('form.receipt.pilot',{executor:'browser.companion'}),IntegrationOperationError);
 assert.equal(assertOperation('inbox.reply.send',{kind:'write',approval:'owner_review',executor:'inbox.bridge'}).provider,'whatsapp');
 assert.equal(assertOperation('vault.read',{kind:'read',provider:'vault'}).approval,'none');
});
test('named source read boundary: a provider without a registered typed read is rejected before any lookup',async()=>{
 await assert.rejects(loadNamedSourceDocuments('owner',[],{provider:'memory' as never,artifactName:'Q3 Plan'}),IntegrationOperationError);
 await assert.rejects(loadNamedSourceDocuments('owner',[],{provider:'telegram' as never,artifactName:'Q3 Plan'}),IntegrationOperationError);
});
test('browser/form write operations are distinct capabilities with distinct approval classes',()=>{
 assert.equal(operationFor('browser.form.fill').approval,'owner_review');
 assert.equal(operationFor('browser.form.submit_owned').approval,'owner_review_owned_fixture');
 assert.notEqual(operationFor('browser.form.fill').id,operationFor('browser.form.submit_owned').id);
 assert.equal(operationFor('form.receipt.pilot').executor,'forms.pilot');
});
