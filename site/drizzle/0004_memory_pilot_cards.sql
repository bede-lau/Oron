CREATE TRIGGER IF NOT EXISTS evidence_cards_on_update AFTER UPDATE OF data, updated_at ON records WHEN NEW.kind='memory' BEGIN DELETE FROM records WHERE owner=NEW.owner AND kind='evidence-card' AND json_extract(data,'$.memoryId')=NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS evidence_cards_on_delete AFTER DELETE ON records WHEN OLD.kind='memory' BEGIN DELETE FROM records WHERE owner=OLD.owner AND kind='evidence-card' AND json_extract(data,'$.memoryId')=OLD.id; END;
