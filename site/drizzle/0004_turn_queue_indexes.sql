CREATE INDEX `records_turn_conversation_status_sequence` ON `records`
  (`owner`, json_extract(`data`, '$.conversationId'), json_extract(`data`, '$.status'), json_extract(`data`, '$.sequence'))
  WHERE `kind` = 'agent-run' AND json_extract(`data`, '$.status') IN ('queued','pending');
--> statement-breakpoint
CREATE INDEX `records_turn_conversation_sequence` ON `records`
  (`owner`, json_extract(`data`, '$.conversationId'), json_extract(`data`, '$.sequence'))
  WHERE `kind` = 'agent-run';
