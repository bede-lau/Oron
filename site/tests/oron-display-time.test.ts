import assert from "node:assert/strict";
import test from "node:test";

const IntlDateTimeFormat = Intl.DateTimeFormat;

// Reproduce the two observed JavaScriptCore differences in CLDR's combined
// text without depending on a particular engine being installed for this test.
function javascriptCoreDateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
  const formatter = new IntlDateTimeFormat(locales, options);
  if (options?.month === "short" && options.hour === "numeric") {
    const format = formatter.format;
    const formatToParts = formatter.formatToParts.bind(formatter);
    Object.defineProperty(formatter, "format", {
      value: (date?: Date | number) => format(date).replace(/\bSept\b/, "Sep").replace(", ", " at "),
    });
    Object.defineProperty(formatter, "formatToParts", {
      value: (date?: Date | number) => formatToParts(date).map(part => ({
        ...part,
        value: part.type === "month" && part.value === "Sept" ? "Sep" : part.type === "literal" && part.value === ", " ? " at " : part.value,
      })),
    });
  }
  return formatter;
}

test("dated owner timestamps agree across V8 and JavaScriptCore CLDR patterns", async t => {
  t.mock.method(Intl, "DateTimeFormat", javascriptCoreDateTimeFormat);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T12:00:00Z") });
  const { formatTime, formatStamp, formatClock } = await import("../app/oron-display-time");
  const first = "2026-12-03T13:59:59.990Z";
  assert.equal(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
  }).format(new Date(first)), "3 Dec at 13:59");
  const dated = [
    [first, "3 Dec, 13:59"],
    ["2019-01-01T00:00:00Z", "1 Jan, 0:00"],
    ["2026-12-03T14:00:00Z", "3 Dec, 14:00"],
    ["2026-09-04T03:02:00Z", "4 Sept, 4:02"],
    ["2026-07-03T23:00:00Z", "4 Jul, 0:00"],
    ["2026-12-03T00:00:00Z", "3 Dec, 0:00"],
  ];
  for (const [instant, expected] of dated) {
    assert.equal(formatTime(instant), expected);
    assert.equal(formatStamp(instant).short, expected);
  }
  assert.deepEqual(formatStamp(first), { short: "3 Dec, 13:59", full: "03/12/2026, 13:59:59" });
  assert.equal(formatStamp("2026-12-10T01:08:00Z").short, "1:08");
  assert.equal(formatClock("2026-12-10T01:08:00Z"), "01:08");
  assert.equal(formatTime("not a date"), "");
  assert.deepEqual(formatStamp("not a date"), { short: "", full: "" });
});

test("an explicit render clock preserves the London day until hydration finishes", async t => {
  const serverTime = Date.parse("2026-03-29T22:59:59.999Z");
  const browserTime = Date.parse("2026-03-29T23:00:00.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: browserTime });
  const { formatStamp } = await import("../app/oron-display-time");
  const message = "2026-03-29T22:10:00Z";
  assert.deepEqual(formatStamp(message, serverTime), { short: "23:10", full: "29/03/2026, 23:10:00" });
  assert.deepEqual(formatStamp(message), { short: "29 Mar, 23:10", full: "29/03/2026, 23:10:00" });
});
