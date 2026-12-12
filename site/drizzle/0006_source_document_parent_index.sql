CREATE INDEX `records_source_document_parent_updated` ON `records`
  (`owner`, `kind`, CAST(json_extract(`data`, '$.sourceId') AS TEXT), `updated_at`)
  WHERE `kind` = 'source-document';
