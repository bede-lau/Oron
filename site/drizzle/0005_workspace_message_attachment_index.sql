CREATE INDEX `records_message_attachment_cutoff` ON `records` (`owner`,`kind`,"data" ->> '$.conversationId',`created_at`) WHERE "records"."kind" = 'message' AND (CASE WHEN json_type("records"."data",'$.attachments')='text'
  THEN CASE WHEN json_valid(json_extract("records"."data",'$.attachments'))
    THEN json_array_length(json_extract("records"."data",'$.attachments'))>0 ELSE 1 END
  ELSE json_array_length("records"."data",'$.attachments')>0 END);