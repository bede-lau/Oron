CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(owner UNINDEXED, record_id UNINDEXED, kind UNINDEXED, revision UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS memory_index_meta(owner TEXT PRIMARY KEY, indexed_through INTEGER NOT NULL DEFAULT 0, cursor_id TEXT NOT NULL DEFAULT '', generation INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS memory_fts_on_update AFTER UPDATE OF data, updated_at ON records WHEN NEW.kind IN ('memory','wiki-page') BEGIN DELETE FROM memory_fts WHERE owner=NEW.owner AND record_id=NEW.id; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||NEW.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS memory_fts_on_delete AFTER DELETE ON records WHEN OLD.kind IN ('memory','wiki-page') BEGIN DELETE FROM memory_fts WHERE owner=OLD.owner AND record_id=OLD.id; INSERT INTO keys(key,value,updated_at) VALUES('pilot:memory-dirty:'||OLD.owner,'1',0) ON CONFLICT(key) DO UPDATE SET value='1'; END;
