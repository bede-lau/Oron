/** Deterministic formatting for an observed watch change; source text remains data. */
function compact(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/gu, ' ').trim();
  const characters = Array.from(clean);
  return characters.length > max ? characters.slice(0, max - 1).join('').trimEnd() + '…' : clean;
}

/** Return an exact excerpt from the new snapshot around the first differing word. */
export function updatedPageExcerpt(previous: string, current: string): string | null {
  const before = previous.split(/\s+/u).filter(Boolean), after = current.split(/\s+/u).filter(Boolean);
  let index = 0;
  while (index < before.length && index < after.length && before[index] === after[index]) index++;
  if (index === before.length && index === after.length) return null;
  // Only deletions at the end have no changed text to display in the new page.
  if (index >= after.length) return null;
  return compact(after.slice(Math.max(0, index - 4), index + 12).join(' '), 200) || null;
}

export function formatWatchAlert(input: { title: string; sourceTitle: string; sourceUrl: string | null; refreshedAt: number | null; excerpt?: string | null }): string {
  const title = compact(input.title, 120) || 'Watched source';
  const sourceTitle = compact(input.sourceTitle, 120) || 'Source';
  const timestamp = input.refreshedAt !== null && Number.isFinite(new Date(input.refreshedAt).getTime()) ? new Date(input.refreshedAt).toISOString() : null;
  const excerpt = compact(input.excerpt, 200);
  let governmentSource = false;
  try { governmentSource = !!input.sourceUrl && ['www.gov.uk','www.gov.scot','www.gov.wales'].includes(new URL(input.sourceUrl).hostname); } catch { /* A missing source has no licence line. */ }
  return [
    'Watch update',
    title,
    '',
    `${sourceTitle} has changed.`,
    ...(excerpt ? [`Updated page excerpt: ${excerpt}`] : []),
    timestamp ? `Source checked: ${timestamp}` : 'Source refresh time is unavailable.',
    ...(input.sourceUrl ? [`Source: ${input.sourceUrl}`] : []),
    ...(governmentSource ? ['Contains public sector information licensed under the Open Government Licence v3.0: https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'] : []),
  ].join('\n');
}

export function formatApplePriceAlert(input: { title: string; pricePence: number; thresholdPence: number; sourceUrl: string; checkedAt: number }): string {
  const money = (value: number) => `£${(value / 100).toFixed(2)}`;
  return ['Price alert', compact(input.title, 120) || 'App Store listing', '', `GB listing price: ${money(input.pricePence)}`, `Your threshold: below ${money(input.thresholdPence)}`, 'Subscriptions and in-app purchases are excluded.', `Source checked: ${new Date(input.checkedAt).toISOString()}`, `Source: ${input.sourceUrl}`].join('\n');
}

export function formatGovNewsAlert(input: { topic: string; items: { title:string; url:string; updatedAt:string }[]; checkedAt: number; sourceUrl: string }): string {
  const visible = input.items.slice(0, 5);
  return ['GOV.UK news update', `Topic: ${compact(input.topic, 100)}`, '', ...visible.flatMap(item => [`• ${compact(item.title, 240)}`, `  ${item.url}`]), ...(input.items.length > visible.length ? [`${input.items.length - visible.length} more matching entries are in the feed.`] : []), '', 'Coverage: latest 20 feed entries; exact phrase match.', `Source checked: ${new Date(input.checkedAt).toISOString()}`, `Feed: ${input.sourceUrl}`, 'Contains public sector information licensed under the Open Government Licence v3.0: https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'].join('\n');
}
