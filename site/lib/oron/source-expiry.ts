// SQLite trim otherwise removes only the ASCII space.
const expiryWhitespace = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';
const isoDate = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;
const epochText = /^\d+$|^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Source deadlines use epoch milliseconds or an ISO calendar timestamp. */
export function sourceExpiryIsCurrent(value: unknown, now = Date.now()): boolean {
  if (value == null) return true;
  let deadline = typeof value === 'number' ? value : NaN;
  if (typeof value === 'string') {
    const text = value.trim();
    if (epochText.test(text)) deadline = Number(text);
    else {
      const match = isoDate.exec(text);
      if (!match || new Date(match[1]).toJSON()?.slice(0, 10) !== match[1]) return false;
      const [,day,time,zone] = match;
      deadline = Date.parse(time ? day + 'T' + time + (zone || 'Z') : day);
    }
  }
  return Number.isFinite(deadline) && deadline > now;
}

/** Use the database's statement clock by default. A batch can supply one bound cutoff for all its writes. */
export function sourceExpiryIsCurrentSql(value: string, cutoff = "round(unixepoch('subsec')*1000)"): string {
  // SQLite normalizes 24:01 to the following day and rounds sub-milliseconds.
  // Validate the complete wall clock first. Subtract the signed offset ourselves
  // so basic and extended forms work over the same range as Date.parse.
  const clock = "substr(wall,11,9)";
  const time = `CASE WHEN length(wall)=10 AND zone='' THEN unixepoch(wall,'subsec')
    WHEN (${clock} GLOB '[T ][0-9][0-9]:[0-5][0-9]'
      OR (${clock} GLOB '[T ][0-9][0-9]:[0-5][0-9]:[0-5][0-9]'
        AND (length(wall)=19 OR (substr(wall,20,1)='.' AND length(wall)>20 AND substr(wall,21) NOT GLOB '*[^0-9]*'))))
      AND (substr(wall,12,2)<'24' OR (substr(wall,12,2)='24' AND substr(wall,14) NOT GLOB '*[^0:.]*'))
      AND (zone='Z' OR (substr(zone,2,2)<'24' AND substr(zone,-2)<'60'))
    THEN unixepoch(substr(wall,1,23)||'Z','subsec')
      - iif(substr(zone,1,1)='-',-1,1)*(substr(zone,2,2)*3600+substr(zone,-2)*60)
    END`;
  const deadline = `CASE
    WHEN typeof(expiry_value) IN ('integer','real') THEN expiry_value
    WHEN instr(expiry_text,char(0)) THEN NULL
    WHEN expiry_text GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND date(substr(expiry_text,1,10))=substr(expiry_text,1,10) THEN round((${time})*1000)
    WHEN expiry_text<>'' AND expiry_text NOT GLOB '*[^0-9]*' THEN CAST(expiry_text AS REAL)
    WHEN expiry_text NOT GLOB '*[^0-9eE+.-]*' AND json_valid(expiry_text,2) THEN CAST(expiry_text AS REAL)
  END`;
  // Keep the clock comparison shallow in nested D1 write guards. A single
  // correlated row prevents SQLite from expanding the parser at every use.
  return `EXISTS (WITH expiry_input AS (
    SELECT expiry_value,upper(trim(expiry_value,${expiryWhitespace})) AS expiry_text FROM (SELECT ${value} AS expiry_value)
  ), expiry_zone AS (
    SELECT *,CASE WHEN expiry_text GLOB '*[+-][0-9][0-9]:[0-9][0-9]' THEN substr(expiry_text,-6)
      WHEN expiry_text GLOB '*[+-][0-9][0-9][0-9][0-9]' THEN substr(expiry_text,-5)
      WHEN expiry_text GLOB '*Z' THEN 'Z' ELSE '' END AS zone FROM expiry_input
  ), expiry_clock AS (
    SELECT *,substr(expiry_text,1,length(expiry_text)-length(zone)) AS wall FROM expiry_zone LIMIT 1 OFFSET 0
  ), expiry_result AS (
    SELECT expiry_value,${deadline} AS instant FROM expiry_clock LIMIT 1 OFFSET 0
  ) SELECT 1 FROM expiry_result WHERE expiry_value IS NULL OR NULLIF(instant,1e999)>(${cutoff}))`;
}
