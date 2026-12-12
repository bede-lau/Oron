CREATE INDEX `records_commitment_confirmation` ON `records`
  (`owner`, `kind`, CAST(json_extract(`data`, '$.commitmentId') AS TEXT), `created_at`, `id`)
  WHERE `kind` = 'message' AND json_extract(`data`, '$.role') = 'assistant'
    AND CAST(json_extract(`data`, '$.commitmentId') AS TEXT) IS NOT NULL;
