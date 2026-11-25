export type QuietHours = { start: string; end: string };

export function validClockTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length > 100) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(0); return true; } catch { return false; }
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
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    weekday: 'short', hourCycle: 'h23',
  }).formatToParts(timestamp);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}`, weekday: part('weekday') };
}

export function addLocalDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return `${result.getUTCFullYear()}-${String(result.getUTCMonth() + 1).padStart(2, '0')}-${String(result.getUTCDate()).padStart(2, '0')}`;
}

/** Convert a local wall-clock time to UTC, handling DST gaps by using the next valid minute. */
export function zonedTimeToUtc(date: string, time: string, timeZone: string): number {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let candidate = target;
  for (let i = 0; i < 5; i++) {
    const local = localDateTime(candidate, timeZone);
    const [localYear, localMonth, localDay] = local.date.split('-').map(Number);
    const [localHour, localMinute] = local.time.split(':').map(Number);
    const represented = Date.UTC(localYear, localMonth - 1, localDay, localHour, localMinute);
    const correction = target - represented;
    candidate += correction;
    if (correction === 0) return candidate;
  }
  for (let i = 0; i <= 180; i++) {
    const probe = candidate + i * 60_000;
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
  return zonedTimeToUtc(date, hours.end, timeZone);
}
