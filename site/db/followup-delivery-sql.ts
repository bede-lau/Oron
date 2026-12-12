/** The scheduler query and its sparse index use the same safe due-time expression. */
export const followupDeliveryAt = `CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.status') IN ('active','snoozed')
    AND json_extract(data,'$.reminderSentAt') IS NULL
    AND COALESCE(json_extract(data,'$.deliveryState'),'')<>'uncertain'
  THEN CASE WHEN json_extract(data,'$.status')='snoozed'
    THEN json_extract(data,'$.snoozedUntil') ELSE json_extract(data,'$.dueAt') END
  END
END`;

export const pendingFollowupDelivery = `kind='followup' AND typeof(${followupDeliveryAt}) IN ('integer','real') AND ${followupDeliveryAt}>0`;
