// Keep noncanonical rows in the lookup so the original JSON predicate still evaluates them.
export const calendarIdentityKey = (data = 'data') =>
  `(CASE WHEN json_valid(${data}) THEN json_extract(${data},'$.eventIdentity.key') ELSE '' END)`;
