// SQLite trim otherwise removes only the ASCII space.
const expiryWhitespace = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const isoDate = /^\d{4}-\d{2}-\d{2}/;
const zoneLessTime = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/i;
const epochText = /^\d+$|^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Source deadlines use epoch milliseconds or an ISO calendar timestamp. */
export function sourceExpiryIsCurrent(value: unknown, now = Date.now()): boolean {
  if (value == null) return true;
  let deadline = typeof value === 'number' ? value : NaN;
  if (typeof value === 'string') {
    const text = value.trim();
    if (epochText.test(text)) deadline = Number(text);
    else if (isoDate.test(text)) {
      const day = text.slice(0, 10);
      if (new Date(day).toJSON()?.slice(0, 10) !== day) return false;
      deadline = Date.parse(zoneLessTime.test(text) ? text + 'Z' : text);
    }
  }
  return Number.isFinite(deadline) && deadline > now;
}

/** Use the database's statement clock by default. A batch can supply one bound cutoff for all its writes. */
export function sourceExpiryIsCurrentSql(value: string, cutoff = "round(unixepoch('subsec')*1000)"): string {
  const fraction = "instr(expiry_text,'.')";
  const seconds = "unixepoch(expiry_text,'subsec')";
  const zone = "CASE WHEN substr(expiry_text,-6,1) IN ('+','-') THEN substr(expiry_text,-6) ELSE 'Z' END";
  // Date.parse discards fractional digits beyond milliseconds. Validate the
  // original timestamp before discarding any extra digits in SQLite.
  const instant = `CASE WHEN ${fraction}>0 AND substr(expiry_text,${fraction}+4,1) GLOB '[0-9]' AND ${seconds} IS NOT NULL
    THEN unixepoch(substr(expiry_text,1,${fraction}+3)||(${zone}),'subsec') ELSE ${seconds} END`;
  const deadline = `CASE
    WHEN typeof(expiry_value) IN ('integer','real') THEN expiry_value
    WHEN expiry_text GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND date(substr(expiry_text,1,10))=substr(expiry_text,1,10) THEN round((${instant})*1000)
    WHEN expiry_text<>'' AND expiry_text NOT GLOB '*[^0-9]*' THEN CAST(expiry_text AS REAL)
    WHEN expiry_text NOT GLOB '*[^0-9eE+.-]*' AND json_valid(expiry_text,2) THEN CAST(expiry_text AS REAL)
  END`;
  // Guarded writes combine several nested scopes. Keep the parser at its own
  // query level so it fits D1's expression depth limit in those statements.
  return `EXISTS (SELECT 1
    FROM (SELECT expiry_value,upper(trim(expiry_value,${expiryWhitespace})) AS expiry_text FROM (SELECT ${value} AS expiry_value))
    WHERE expiry_value IS NULL OR NULLIF((${deadline}),1e999)>(${cutoff}))`;
}
