export type QuietHours = { start: string; end: string };

const minuteMs = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  const existing = formatters.get(timeZone);
  if (existing) return existing;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    weekday: 'short', hourCycle: 'h23',
  });
  // Bound process-wide storage even when many owners request different zones.
  if (formatters.size === 64) {
    const oldest = formatters.keys().next();
    if (!oldest.done) formatters.delete(oldest.value);
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

export function validClockTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length > 100) return false;
  try { formatFor(zone); return true; } catch { return false; }
}

export function deliverySchedule(prefs: { timeZone?: unknown; quietHours?: unknown }) {
  const hours = prefs.quietHours && typeof prefs.quietHours === 'object' ? prefs.quietHours as Record<string, unknown> : {};
  return {
    timeZone: validTimeZone(prefs.timeZone) ? prefs.timeZone : 'Europe/London',
    quietHours: {
      start: validClockTime(hours.start) ? hours.start : '22:00',
      end: validClockTime(hours.end) ? hours.end : '07:00',
    },
  };
}

export function localDateTime(timestamp: number, timeZone: string): { date: string; time: string; weekday: string } {
  const parts = formatFor(timeZone).formatToParts(timestamp);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}`, weekday: part('weekday') };
}

export function addLocalDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return `${result.getUTCFullYear()}-${String(result.getUTCMonth() + 1).padStart(2, '0')}-${String(result.getUTCDate()).padStart(2, '0')}`;
}

function wallMinute(date: string, time: string): number {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return Date.UTC(year, month - 1, day, hour, minute);
}

function wallMinuteAt(timestamp: number, timeZone: string): number {
  const { date, time } = localDateTime(timestamp, timeZone);
  return wallMinute(date, time);
}

/** Convert a local wall-clock time to UTC, handling gaps by using the next valid minute. */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): number {
  const target = wallMinute(date, time);
  let candidate = target;
  let previous = target;
  for (let i = 0; i < 5; i++) {
    const correction = target - wallMinuteAt(candidate, timeZone);
    if (correction === 0) return candidate;
    previous = candidate;
    candidate += correction;
  }

  // A forward clock change can make the estimates alternate across the gap.
  // Search that bracket for the first valid minute instead of starting at its far edge.
  let before = Math.min(previous, candidate);
  let after = Math.max(previous, candidate);
  if (wallMinuteAt(before, timeZone) < target && wallMinuteAt(after, timeZone) >= target) {
    while (after - before > minuteMs) {
      const probe = before + Math.floor((after - before) / (2 * minuteMs)) * minuteMs;
      if (wallMinuteAt(probe, timeZone) < target) before = probe;
      else after = probe;
    }
    return after;
  }
  for (let i = 0; i <= 180; i++) {
    const probe = candidate + i * minuteMs;
    const local = localDateTime(probe, timeZone);
    if (local.date > date || (local.date === date && local.time >= time)) return probe;
  }
  return candidate;
}

export function isQuietTime(timestamp: number, timeZone: string, hours: QuietHours): boolean {
  if (hours.start === hours.end) return false;
  const time = localDateTime(timestamp, timeZone).time;
  return hours.start < hours.end ? time >= hours.start && time < hours.end : time >= hours.start || time < hours.end;
}

export function isBriefDue(timestamp: number, briefTime: string, timeZone: string): boolean {
  return localDateTime(timestamp, timeZone).time >= briefTime;
}

/** Use the next local morning for the evening part of a cross-midnight window. */
export function quietHoursEnd(timestamp: number, timeZone: string, hours: QuietHours): number {
  const current = localDateTime(timestamp, timeZone);
  const date = hours.start > hours.end && current.time >= hours.start ? addLocalDays(current.date, 1) : current.date;
  const preferred = zonedTimeToUtc(date, hours.end, timeZone);
  // The current offset can identify the next occurrence during either side of a repeated hour.
  const currentMinute = Math.floor(timestamp / minuteMs) * minuteMs;
  const alternative = currentMinute + wallMinute(date, hours.end) - wallMinute(current.date, current.time);
  if (alternative <= timestamp || (preferred > timestamp && preferred <= alternative)) return preferred;
  const end = localDateTime(alternative, timeZone);
  return end.date === date && end.time === hours.end ? alternative : preferred;
}
