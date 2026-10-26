CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(owner UNINDEXED, record_id UNINDEXED, kind UNINDEXED, revision UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
INSERT INTO memory_fts(memory_fts, rank) VALUES('secure-delete', 1);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS memory_index_meta(owner TEXT PRIMARY KEY, indexed_through INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
