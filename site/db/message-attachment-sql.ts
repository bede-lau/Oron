/**
 * The historic JSON-extract form also recognized JSON arrays stored as strings.
 * A malformed string is an uncertain upload boundary, so legacy context after it
 * stays fenced. The partial index and its readers must use the same expression.
 */
export const storedMessageAttachment = (data: string) => `(CASE WHEN json_type(${data},'$.attachments')='text'
  THEN CASE WHEN json_valid(json_extract(${data},'$.attachments'))
    THEN json_array_length(json_extract(${data},'$.attachments'))>0 ELSE 1 END
  ELSE json_array_length(${data},'$.attachments')>0 END)`;
