CREATE INDEX `records_owner_message_created` ON `records` (`owner`,`created_at` DESC,`id` DESC) WHERE "records"."kind" = 'message';
