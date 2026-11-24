/** Prepare an editable public-topic watch request for the normal Chat review flow. */
export function projectWatchDraft(query: string): string | null {
  const topic = query.replace(/\s+/gu, ' ').trim()
    .replace(/^(?:find|search for|look for|look up|identify|research)\s+/iu, '')
    .replace(/[.?!]+$/u, '').trim();
  if (topic.length < 3 || topic.length > 240 || /https?:\/\/|[\u0000-\u001f]|\b(?:don't|do not|never|hypothetically)\b/iu.test(topic)) return null;
  return `Monitor ${topic} daily`;
}

/** The owner explicitly chooses to include saved criteria in a draft they can edit. */
export function projectCriteriaDraft(criteria: string): string {
  return [
    'Compare the opportunity in the selected reference against my criteria. Explain each match, conflict, and unknown. Cite evidence for claims about the opportunity.',
    'My criteria:',
    criteria.trim(),
  ].join('\n\n');
}
