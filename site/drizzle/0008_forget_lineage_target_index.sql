CREATE INDEX `records_forget_lineage_target` ON `records`
  (`owner`, `kind`, json_extract(`data`, '$.targetKind'), json_extract(`data`, '$.targetId'))
  WHERE `kind` = 'forget-tombstone' AND json_type(`data`, '$.targetKind') IS NOT NULL
    AND json_type(`data`, '$.targetId') IS NOT NULL;
