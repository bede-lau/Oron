/**
 * A deliberately small, deterministic comparator for labelled facts.  This
 * does not interpret prose or instructions from connected content: a fact is
 * considered only when the source itself places it after one of these labels.
 */
export type EvidenceConflictDocument = { id: string; provider: string; content: string; title?: string; url?: string };
export type EvidenceClaimField = 'OAuth version' | 'Launch date' | 'Date' | 'Budget';
export type EvidenceClaim = { field: EvidenceClaimField; value: string; display: string; provider: string; id: string; title: string; url?: string };
export type EvidenceFinding = { field: EvidenceClaimField; values: Array<{ value: string; display: string; claims: EvidenceClaim[] }>; conflicted: boolean };

const fieldFor = (label: string): EvidenceClaimField | null => {
  const normalized = label.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/oauth/.test(normalized) && /version/.test(normalized)) return 'OAuth version';
  if (normalized === 'launch date') return 'Launch date';
  if (normalized === 'date') return 'Date';
  if (normalized === 'budget') return 'Budget';
  return null;
};
const providerLabel = (provider: string) => provider.replace(/[_-]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
const integerText = (value: string) => value.replace(/^0+(?=\d)/, '') || '0';
const groupedInteger = (value: string) => integerText(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const money = (value: string) => {
  const found = /^(USD|GBP|EUR|\$|£|€)\s*((?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d{1,2})?)(?=\s|$|[.;]|,(?!\d))/i.exec(value.trim());
  if (!found) return null;
  const currency = ({ '$': 'USD', '£': 'GBP', '€': 'EUR' } as Record<string, string>)[found[1]] || found[1].toUpperCase();
  const digits = found[2].replace(/,/g, '');
  const [whole, decimal = ''] = digits.split('.');
  const canonicalWhole = integerText(whole);
  const minor = `${canonicalWhole}${(decimal + '00').slice(0, 2)}`;
  const normalized = `${currency}:${minor}`;
  const shown = `${currency} ${groupedInteger(canonicalWhole)}${decimal ? `.${decimal}` : ''}`;
  return { value: normalized, display: shown };
};
const isoDate = (value: string) => {
  const found = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:\s|$|[.,;])/i.exec(value.trim());
  if (!found) return null;
  const [year, month, day] = found.slice(1).map(Number);
  const candidate = `${found[1]}-${found[2]}-${found[3]}`;
  const check = new Date(`${candidate}T00:00:00Z`);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return null;
  return { value: candidate, display: candidate };
};
const oauthVersion = (value: string) => {
  const found = /^(?:oauth\s*)?(?:v(?:ersion)?\s*)?(\d+(?:\.\d+)+)(?:\s|$|[.,;])/i.exec(value.trim());
  if (!found) return null;
  const normalized = found[1].split('.').map(integerText).join('.');
  return { value: normalized, display: `OAuth ${normalized}` };
};
const labelledLine = /^\s*(?:[-*]\s*)?(?:\*\*)?(oauth(?:\s+(?:protocol\s+)?)?version|launch date|date|budget)(?:\*\*)?\s*[:=]\s*(.{1,240}?)\s*$/i;

export function labelledEvidenceClaims(documents: EvidenceConflictDocument[]): EvidenceClaim[] {
  const claims: EvidenceClaim[] = [];
  for (const document of [...documents].sort((a, b) => [a.provider, a.id].join('\u0000').localeCompare([b.provider, b.id].join('\u0000')))) {
    for (const line of document.content.split(/\r?\n/).slice(0, 400)) {
      const match = labelledLine.exec(line); if (!match) continue;
      const field = fieldFor(match[1]); if (!field) continue;
      const normalized = field === 'Budget' ? money(match[2]) : field === 'OAuth version' ? oauthVersion(match[2]) : isoDate(match[2]);
      if (!normalized) continue;
      claims.push({ field, ...normalized, provider: document.provider, id: document.id, title: document.title || providerLabel(document.provider), ...(document.url ? { url: document.url } : {}) });
    }
  }
  return claims.sort((a, b) => [a.field, a.value, a.provider, a.id].join('\u0000').localeCompare([b.field, b.value, b.provider, b.id].join('\u0000')));
}

export function compareLabelledEvidence(documents: EvidenceConflictDocument[]): EvidenceFinding[] {
  const groups = new Map<EvidenceClaimField, Map<string, { display: string; claims: EvidenceClaim[] }>>();
  for (const claim of labelledEvidenceClaims(documents)) {
    const values = groups.get(claim.field) || new Map<string, { display: string; claims: EvidenceClaim[] }>();
    const entry = values.get(claim.value) || { display: claim.display, claims: [] };
    entry.claims.push(claim); values.set(claim.value, entry); groups.set(claim.field, values);
  }
  return [...groups.entries()].map(([field, values]) => ({ field, values: [...values.entries()].map(([value, entry]) => ({ value, display: entry.display, claims: [...entry.claims].sort((a, b) => [a.provider, a.id].join('\u0000').localeCompare([b.provider, b.id].join('\u0000'))) })).sort((a, b) => a.value.localeCompare(b.value)), conflicted: values.size > 1 })).sort((a, b) => a.field.localeCompare(b.field));
}

export function asksForEvidenceComparison(message: string) { return /\b(?:compare|comparison|conflict|disagree|agreement|agree|difference|which\s+(?:source|one))\b/i.test(message); }
export function conflictingActionFields(scope: string, findings: EvidenceFinding[], hasSelectedEvidence = false) {
  const derivesDetails = hasSelectedEvidence && /\b(?:using|use|from|based\s+on|according\s+to)\b/i.test(scope) && /\b(?:details?|evidence|results?|information|figures?|launch)\b/i.test(scope);
  const dateRequested = /\b(?:date|launch\s+date)\b/i.test(scope) || (hasSelectedEvidence && /\b(?:calendar|event|meeting|schedule|appointment)\b/i.test(scope) && /\b(?:using|use|from|based\s+on|according\s+to)\b/i.test(scope));
  const budgetRequested = /\b(?:budget|cost|spend|amount)\b/i.test(scope);
  return findings.filter(finding => finding.conflicted && (derivesDetails || (finding.field === 'Budget' && budgetRequested) || ((finding.field === 'Date' || finding.field === 'Launch date') && dateRequested))).map(finding => finding.field).sort();
}
