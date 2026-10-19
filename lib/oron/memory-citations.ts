type Reply = { summary: string; sections: { items: string[] }[]; sources: { title: string; url: string }[] };
type MemoryEvidence = { title?: string; content?: string; evidence?: { url?: string }[] };

function assertion(value: string) {
  return value.trim().toLocaleLowerCase()
    .replace(/^(?:the owner|the user|you|they)\s+/, '')
    .replace(/\b(prefers|uses|likes|wants|lives|works)\b/g, word => word.slice(0, -1))
    .replace(/[.!]+$/, '').replace(/\s+/g, ' ').trim();
}

/** Only an entire affirmative saved assertion can supply an omitted citation.
 * Token overlap, refusals and paraphrases are insufficient evidence of use. */
export function bindMemoryEvidenceCitations<T extends Reply>(reply: T, memories: MemoryEvidence[], known: Set<string>, limit: number): T {
  const statements = [reply.summary, ...reply.sections.flatMap(section => section.items)]
    .flatMap(value => value.split(/(?<=[.!?])\s+|\n/))
    .filter(value => !value.trim().endsWith('?')).map(assertion);
  const sources = [...reply.sources];
  for (const memory of memories) {
    const claim = assertion(memory.content || '');
    if (claim.length < 8 || !statements.includes(claim)) continue;
    const evidence = memory.evidence?.find(item => typeof item.url === 'string' && known.has(item.url));
    if (!evidence?.url || sources.some(source => source.url === evidence.url) || sources.length >= limit) continue;
    sources.push({ title: (memory.title || 'Saved memory').slice(0, 120), url: evidence.url });
  }
  return { ...reply, sources };
}
