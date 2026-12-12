const displayLocale = "en-GB";
const displayTimezone = "Europe/London";
const shortMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
const dateTimeFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23" });
const timeFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, hour: "numeric", minute: "2-digit" });
const fullStampFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, dateStyle: "short", timeStyle: "medium" });
const dayFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, year: "numeric", month: "numeric", day: "numeric" });
const clockFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, hour: "2-digit", minute: "2-digit", hour12: false });

export function toDate(value?: string | number) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function datedStamp(date: Date) {
  // Numeric London fields are stable across engines. CLDR punctuation and
  // month abbreviations vary, so use the same visible text on both sides of hydration.
  const { day, month, hour, minute } = Object.fromEntries(dateTimeFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${Number(day)} ${shortMonths[Number(month) - 1]}, ${Number(hour)}:${minute.padStart(2, "0")}`;
}

export function formatTime(value?: string | number) {
  const date = toDate(value);
  return date ? datedStamp(date) : "";
}

export function formatStamp(value?: string | number, referenceTime = Date.now()) {
  const date = toDate(value);
  if (!date) return { short: "", full: "" };
  const sameDay = dayFormatter.format(date) === dayFormatter.format(new Date(referenceTime));
  return { short: sameDay ? timeFormatter.format(date) : datedStamp(date), full: fullStampFormatter.format(date) };
}

export function formatClock(value?: string | number) {
  const date = toDate(value);
  return date ? clockFormatter.format(date) : "";
}
