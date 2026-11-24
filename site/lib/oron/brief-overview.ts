import { addLocalDays, localDateTime } from './schedule-time';
import type { RecordItem } from './store';

export function briefOverviewRequest(message: string, now: number, timeZone: string) {
  const match = /^(?:please\s+)?(?:(?:show|give)\s+(?:me\s+)?(?:my\s+)?(?:morning\s+|daily\s+)?brief|brief\s+me)(?:\s+(?:for\s+)?(today|tomorrow))?(?:\s+(with|including)\s+(?:important unread|unread important)\s+gmail(?: messages)?)?[.!?]?$/i.exec(message.trim());
  if (!match) return null;
  const today = localDateTime(now, timeZone).date;
  return { date: match[1]?.toLowerCase() === 'tomorrow' ? addLocalDays(today, 1) : today, includeGmail: Boolean(match[2]) };
}

export function briefCommitmentItems(pending: RecordItem[], date: string) {
  const eligible = pending.filter(item => item.commitment && (!item.commitment.deadline || item.commitment.deadline <= date))
    .sort((a,b)=>(a.commitment.deadline ?? '9999-12-31').localeCompare(b.commitment.deadline ?? '9999-12-31') || a.createdAt-b.createdAt);
  const lines = eligible.slice(0, 8).map(item => {
    const task = item.title.replace(/\s+/g, ' ').slice(0, 240);
    const { deadline, timeZone } = item.commitment;
    return deadline ? `${task} · ${deadline < date ? 'Still open since' : 'Due'} ${deadline} (${timeZone})` : task;
  });
  if (eligible.length > lines.length) lines.push(`${eligible.length - lines.length} more open in Agents`);
  return lines;
}

export function briefOwnerContext(pending: RecordItem[], date: string) {
  const other = pending.filter(item => !item.commitment).slice(0, 6).map(item => ({
    title: String(item.title).slice(0, 240),
    note: typeof item.detail === 'string' ? item.detail.slice(0, 300) : '',
  }));
  return JSON.stringify({ commitments: briefCommitmentItems(pending, date), decisionsAndFollowups: other });
}
