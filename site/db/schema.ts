import { calendarIdentityKey } from './calendar-identity-sql';
import { outcomeRetryCandidates } from './outcome-retry-sql';
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { mailBucket, mailEventRow, mailStatus } from './mail-event-sql';
import { sql } from 'drizzle-orm';
import { storedMessageAttachment } from './message-attachment-sql';
import { hasWorkflowReceipt, isWorkflowResponse, messageConversation, workflowRequestMarker, workflowRunMarker } from './workflow-history-sql';
import { followupDeliveryAt, pendingFollowupDelivery } from './followup-delivery-sql';
import { commitmentRecoveryLink, pendingCommitmentRecovery, pendingWorkflowRecovery, workflowRecoveryStarted } from './action-recovery-sql';
export const records = sqliteTable('records', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  kind: text('kind').notNull(),
  data: text('data').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [
  index('records_owner_kind').on(table.owner,table.kind,table.updatedAt),
  index('records_calendar_identity')
    .on(table.owner,table.kind,sql.raw(calendarIdentityKey()),table.updatedAt)
    .where(sql.raw(`kind='action' AND ${calendarIdentityKey()} IS NOT NULL`)),
  index('records_outcome_retry').on(table.owner,table.kind,table.updatedAt).where(sql.raw(outcomeRetryCandidates)),
  index('records_conversation_page').on(table.owner,table.updatedAt,table.id).where(sql.raw("kind='conversation'")),
  index('records_student_expiry_memory').on(table.updatedAt).where(sql.raw("kind='student-text-memory-review'")),
  index('records_student_expiry_watch').on(table.updatedAt).where(sql.raw("kind='student-public-page-watch-delete-tombstone'")),
  index('records_retired_vault_source')
    .on(table.owner,table.kind,table.id)
    .where(sql.raw("kind='source' AND CASE WHEN json_valid(data) THEN data->>'$.vaultSyncRetired' END=1")),
  index('records_owner_message_conversation_created')
    .on(table.owner,table.kind,sql`${table.data} ->> '$.conversationId'`,table.createdAt,table.id)
    .where(sql`${table.kind} = 'message'`),
  index('records_owner_message_created')
    .on(table.owner,sql.raw('`created_at` DESC'),sql.raw('`id` DESC'))
    .where(sql`${table.kind} = 'message'`),
  index('records_workflow_response_request')
    .on(table.owner,sql.raw(workflowRequestMarker()),sql.raw(messageConversation()),table.createdAt,table.id)
    .where(sql.raw(`kind='message' AND ${isWorkflowResponse()}`)),
  index('records_workflow_receipt_run')
    .on(table.owner,sql.raw(workflowRunMarker()))
    .where(sql.raw(`kind='message' AND ${hasWorkflowReceipt()}`)),
  index('records_inbox_delivery')
    .on(table.owner,sql`json_extract(${table.data}, '$.event.provider')`,sql`json_extract(${table.data}, '$.event.accountId')`,table.createdAt)
    .where(sql`${table.kind} = 'inbox-draft' AND json_extract(${table.data}, '$.status') IN ('approved','sending')`),
  index('records_inbox_expiry')
    .on(table.owner,table.createdAt)
    .where(sql`${table.kind} = 'inbox-draft' AND (json_extract(${table.data}, '$.event.text') <> '' OR json_extract(${table.data}, '$.text') <> '')`),
  index('records_source_document_parent_updated')
    .on(table.owner,table.kind,sql`CAST(json_extract(${table.data}, '$.sourceId') AS TEXT)`,table.updatedAt)
    .where(sql`${table.kind} = 'source-document'`),
  index('records_followup_delivery_due')
    .on(table.owner,sql.raw(followupDeliveryAt),table.id)
    .where(sql.raw(pendingFollowupDelivery)),
  index('records_workflow_action_recovery')
    .on(table.owner,sql.raw(workflowRecoveryStarted('data','created_at')))
    .where(sql.raw(pendingWorkflowRecovery())),
  index('records_commitment_action_recovery')
    .on(table.owner,sql.raw(commitmentRecoveryLink('data')))
    .where(sql.raw(pendingCommitmentRecovery())),
  index('records_forget_lineage_target')
    .on(table.owner,table.kind,sql`json_extract(${table.data}, '$.targetKind')`,sql`json_extract(${table.data}, '$.targetId')`)
    .where(sql`${table.kind} = 'forget-tombstone' AND json_type(${table.data}, '$.targetKind') IS NOT NULL AND json_type(${table.data}, '$.targetId') IS NOT NULL`),
  index('records_commitment_confirmation')
    .on(table.owner,table.kind,sql`CAST(json_extract(${table.data}, '$.commitmentId') AS TEXT)`,table.createdAt,table.id)
    .where(sql`${table.kind} = 'message' AND json_extract(${table.data}, '$.role') = 'assistant' AND CAST(json_extract(${table.data}, '$.commitmentId') AS TEXT) IS NOT NULL`),
  index('records_message_attachment_cutoff')
    .on(table.owner,table.kind,sql`${table.data} ->> '$.conversationId'`,table.createdAt)
    .where(sql`${table.kind} = 'message' AND ${sql.raw(storedMessageAttachment('"records"."data"'))}`),
  index('records_turn_conversation_status_sequence')
    .on(table.owner, sql`json_extract(${table.data}, '$.conversationId')`, sql`json_extract(${table.data}, '$.status')`, sql`json_extract(${table.data}, '$.sequence')`)
    .where(sql`${table.kind} = 'agent-run' AND json_extract(${table.data}, '$.status') IN ('queued','pending')`),
  index('records_turn_conversation_sequence')
    .on(table.owner, sql`json_extract(${table.data}, '$.conversationId')`, sql`json_extract(${table.data}, '$.sequence')`)
    .where(sql`${table.kind} = 'agent-run'`),
]);
export const keys = sqliteTable('keys', {
  key: text('key').primaryKey(), value: text('value').notNull(), updatedAt: integer('updated_at').notNull(),
}, table => [
  index('keys_mail_event_queue').on(sql.raw(mailBucket), sql.raw(mailStatus), table.updatedAt, table.key).where(sql.raw(mailEventRow)),
]);
export const telegramUpdates = sqliteTable('telegram_updates', {
  id: integer('id').primaryKey(), status: text('status').notNull(), payload: text('payload'), reply: text('reply'), attempts: integer('attempts').notNull().default(0), updatedAt: integer('updated_at').notNull(),
});
