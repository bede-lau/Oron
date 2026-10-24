/**
 * Google Calendar event colour identifiers (Calendar API `event.colorId`).
 * Names follow the Calendar UI; `plain` is the official Apps Script
 * `CalendarApp.EventColor` name (e.g. BLUE = "9", shown as "Blueberry").
 */
export const CALENDAR_EVENT_COLORS = {
  '1': {name: 'Lavender', plain: 'pale blue'},
  '2': {name: 'Sage', plain: 'pale green'},
  '3': {name: 'Grape', plain: 'mauve'},
  '4': {name: 'Flamingo', plain: 'pale red'},
  '5': {name: 'Banana', plain: 'yellow'},
  '6': {name: 'Tangerine', plain: 'orange'},
  '7': {name: 'Peacock', plain: 'cyan'},
  '8': {name: 'Graphite', plain: 'grey'},
  '9': {name: 'Blueberry', plain: 'blue'},
  '10': {name: 'Basil', plain: 'green'},
  '11': {name: 'Tomato', plain: 'red'},
} as const;
export type CalendarEventColorId = keyof typeof CALENDAR_EVENT_COLORS;

const ALIASES: Record<string, CalendarEventColorId> = {
  blue: '9', 'dark blue': '9', navy: '9', blueberry: '9',
  'light blue': '7', 'sky blue': '7', turquoise: '7', teal: '7', cyan: '7', peacock: '7',
  'pale blue': '1', lavender: '1', lilac: '1',
  green: '10', 'dark green': '10', basil: '10',
  'light green': '2', 'pale green': '2', sage: '2', mint: '2',
  purple: '3', violet: '3', mauve: '3', grape: '3',
  pink: '4', 'pale red': '4', salmon: '4', flamingo: '4',
  yellow: '5', banana: '5',
  orange: '6', tangerine: '6',
  grey: '8', gray: '8', graphite: '8',
  red: '11', tomato: '11',
};

/** Spoken colour words, longest first so "light blue" wins over "blue". */
export const CALENDAR_COLOR_WORDS = Object.keys(ALIASES).sort((a, b) => b.length - a.length);

export function isCalendarEventColorId(value: unknown): value is CalendarEventColorId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CALENDAR_EVENT_COLORS, value);
}

/** Map a spoken colour ("blue", "Blueberry", "blue colour") to its Calendar `colorId`, or null. */
export function calendarColorIdFor(value: unknown): CalendarEventColorId | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/\b(?:colou?r|the|event|make|it)\b/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (isCalendarEventColorId(key)) return key;
  return ALIASES[key] ?? null;
}

/** Human-readable review label, e.g. "Blue (Blueberry)". */
export function calendarColorLabel(colorId: unknown): string | null {
  if (!isCalendarEventColorId(colorId)) return null;
  const color = CALENDAR_EVENT_COLORS[colorId];
  return `${color.plain.replace(/^./, c => c.toUpperCase())} (${color.name})`;
}
