/** An owner edit can advance the wiki version without changing its millisecond timestamp. */
export function wikiVersion(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

export function wikiRevisionMatches(page: {updatedAt:number;version?:unknown}, ref: {updatedAt?:unknown;version?:unknown}) {
  return page.updatedAt===ref.updatedAt&&(ref.version===undefined||wikiVersion(page.version)===ref.version);
}

/** Older snapshots may carry only the timestamp. Explicit null pins a page with no numeric version. */
export function wikiRevisionSql(page: string, ref: string) {
  const version = `CASE WHEN json_type(${page}.data,'$.version') IN ('integer','real') THEN json_extract(${page}.data,'$.version') END`;
  return `${page}.updated_at=json_extract(${ref},'$.updatedAt')
    AND (json_type(${ref},'$.version') IS NULL OR (${version}) IS json_extract(${ref},'$.version'))`;
}
