const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function isNotionBlockId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

export function notionBlockUrl(pageId: string, blockId: string): string | undefined {
  const page = pageId.replace(/-/g, '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(page) || !isNotionBlockId(blockId)) return undefined;
  return 'https://www.notion.so/' + page + '#' + blockId.replace(/-/g, '').toLowerCase();
}
