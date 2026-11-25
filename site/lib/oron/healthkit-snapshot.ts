export const HEALTHKIT_FORMAT = 'oron.apple-health.steps.v1';
export type StepSnapshot = {
  format: typeof HEALTHKIT_FORMAT;
  generatedAt: string;
  timeZone: string;
  days: { date: string; steps: number | null }[];
};
export type HealthImportView = { enabled: boolean; revision: string | null; snapshot: StepSnapshot | null };

function hasKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function readStepSnapshot(input: unknown, now = Date.now()): StepSnapshot {
  const invalid = () => new Error('Choose a reviewed Oron Health export for one or seven complete days.');
  if (!hasKeys(input, ['format', 'generatedAt', 'timeZone', 'days']) || input.format !== HEALTHKIT_FORMAT
    || typeof input.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(input.generatedAt)
    || typeof input.timeZone !== 'string' || !input.timeZone.length || input.timeZone.length > 100
    || !Array.isArray(input.days) || ![1, 7].includes(input.days.length)) throw invalid();

  const at = Date.parse(input.generatedAt);
  if (!Number.isFinite(at) || at > now + 5 * 60_000 || new Date(at).toISOString().replace('.000Z','Z') !== input.generatedAt) throw invalid();
  let today: string;
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone: input.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
    const part = (type: string) => parts.find(value => value.type === type)?.value;
    today = [part('year'), part('month'), part('day')].join('-');
  } catch { throw invalid(); }

  const dayCount = input.days.length;
  const localMidnight = Date.parse(today + 'T00:00:00Z');
  const days = input.days.map((day, index) => {
    const expected = new Date(localMidnight - (dayCount - index) * 86_400_000).toISOString().slice(0, 10);
    if (!hasKeys(day, ['date', 'steps']) || day.date !== expected || !(day.steps === null ||
      (typeof day.steps === 'number' && Number.isSafeInteger(day.steps) && day.steps >= 0))) throw invalid();
    return {date: expected, steps: day.steps};
  });
  return {format: HEALTHKIT_FORMAT, generatedAt: input.generatedAt, timeZone: input.timeZone, days};
}

export function weeklyStepsReport(snapshot: StepSnapshot): string | null {
  if (snapshot.days.length !== 7) return null;
  const recorded = snapshot.days.flatMap(day => day.steps === null ? [] : [{date: day.date, steps: day.steps}]);
  if (!recorded.length) return 'No step totals were visible for these seven days.';
  const coverage = `Step totals were visible on ${recorded.length} of 7 days.`;
  if (recorded.length === 1) return coverage + ' One day is too little to compare.';
  const values = recorded.map(day => day.steps);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const format = new Intl.NumberFormat('en-GB');
  if (low === high) return coverage + ` Each recorded day showed ${format.format(high)} steps.`;
  const peakDates = recorded.filter(day => day.steps === high).map(day => day.date);
  return coverage + ` Recorded daily totals ranged from ${format.format(low)} to ${format.format(high)} steps. The highest total was recorded on ${peakDates.join(', ')}.`;
}
