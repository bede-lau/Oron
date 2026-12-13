CREATE INDEX records_calendar_identity ON records (owner, kind, (CASE WHEN json_valid(data) THEN json_extract(data,'$.eventIdentity.key') ELSE '' END), updated_at)
WHERE kind='action' AND (CASE WHEN json_valid(data) THEN json_extract(data,'$.eventIdentity.key') ELSE '' END) IS NOT NULL;
