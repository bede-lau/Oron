CREATE INDEX records_followup_delivery_due ON records (owner, CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.status') IN ('active','snoozed')
    AND json_extract(data,'$.reminderSentAt') IS NULL
    AND COALESCE(json_extract(data,'$.deliveryState'),'')<>'uncertain'
  THEN CASE WHEN json_extract(data,'$.status')='snoozed'
    THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END
  END
END, id)
WHERE kind='followup' AND typeof(CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.status') IN ('active','snoozed')
    AND json_extract(data,'$.reminderSentAt') IS NULL
    AND COALESCE(json_extract(data,'$.deliveryState'),'')<>'uncertain'
  THEN CASE WHEN json_extract(data,'$.status')='snoozed'
    THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END
  END
END) IN ('integer','real') AND CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.status') IN ('active','snoozed')
    AND json_extract(data,'$.reminderSentAt') IS NULL
    AND COALESCE(json_extract(data,'$.deliveryState'),'')<>'uncertain'
  THEN CASE WHEN json_extract(data,'$.status')='snoozed'
    THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END
  END
END>0;
