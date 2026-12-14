/** Words ignored in both document ranking and task planning. */
const common = `
  a about an and are as at be can do for from get give how i in is it me my of
  on or please tell that the their this to what which with would you
`.trim().split(/\s+/);

const taskFiller = new Set([...common, 'access', 'know', 'recent', 'tomorrow', 'use']);
const documentFiller = new Set([...common, ...`
  after all any because been before being between both but by cite citing could
  did document does drive file gmail had has have if into its just keep link more
  notion original our page show some source sources specific than them then there
  these they those under up us was we were when where who why will word words your
`.trim().split(/\s+/)]);

function distinctTerms(words: string[] | null, ignored: ReadonlySet<string>, limit = Infinity): string[] {
  const selected = new Set<string>();
  for (const word of words ?? []) {
    if (word.length > 1 && !ignored.has(word)) selected.add(word);
    if (selected.size === limit) break;
  }
  return [...selected];
}

export function knowledgeQueryTerms(query: string): string[] {
  return distinctTerms(query.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu), documentFiller);
}

export function taskTopicTerms(text: string): string[] {
  return distinctTerms(text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g), taskFiller, 24);
}
