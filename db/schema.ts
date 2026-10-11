import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
export const records = sqliteTable('records', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  kind: text('kind').notNull(),
  data: text('data').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, table => [
  index('records_owner_kind').on(table.owner,table.kind,table.updatedAt),
  index('records_owner_message_conversation_created')
    .on(table.owner,table.kind,sql`${table.data} ->> '$.conversationId'`,table.createdAt,table.id)
    .where(sql`${table.kind} = 'message'`),
]);
export const keys = sqliteTable('keys', {
  key: text('key').primaryKey(), value: text('value').notNull(), updatedAt: integer('updated_at').notNull(),
});
export const telegramUpdates = sqliteTable('telegram_updates', {
  id: integer('id').primaryKey(), status: text('status').notNull(), payload: text('payload'), reply: text('reply'), attempts: integer('attempts').notNull().default(0), updatedAt: integer('updated_at').notNull(),
});
