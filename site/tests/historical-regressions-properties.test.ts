import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarAction } from "../lib/oron/action-types.ts";
import type { AssistantReply, VenueCard } from "../lib/oron/format.ts";

const HOUR_MS = 3_600_000;
const YEARS = [1900, 1999, 2000, 2026, 2028, 2100];
const OFFSETS = [
  { suffix: "Z", minutes: 0 },
  { suffix: "+05:45", minutes: 345 },
  { suffix: "-03:30", minutes: -210 },
];

function monthLengths(year: number) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
}

function isoDay(year: number, monthIndex: number, day: number) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

test("D1 diagnostic never enables on an impossible calendar day or hour", async () => {
  const { d1DiagnosticActive } = await import("../lib/oron/d1-diagnostic.ts");
  for (const year of YEARS) {
    for (const [month, lastDay] of monthLengths(year).entries()) {
      for (const { suffix, minutes } of OFFSETS) {
        // Measure from the first actual instant of the next day or month. These clocks would accept a normalized date.
        const dayEnd = Date.UTC(year, month + 1) - minutes * 60_000;
        for (let day = lastDay + 1; day <= 31; day++) {
          const raw = `${isoDay(year, month, day)}T12:00:00${suffix}`;
          const normalized = dayEnd + (day - lastDay - 1) * 24 * HOUR_MS + 12 * HOUR_MS;
          assert.equal(d1DiagnosticActive({ D1_QUERY_DIAGNOSTIC: "on", D1_QUERY_DIAGNOSTIC_UNTIL: raw }, normalized - 1), false, raw);
        }
        const invalidHour = `${isoDay(year, month, lastDay)}T24:00:00${suffix}`;
        assert.equal(d1DiagnosticActive({ D1_QUERY_DIAGNOSTIC: "on", D1_QUERY_DIAGNOSTIC_UNTIL: invalidHour }, dayEnd - 1), false, invalidHour);
      }
    }
  }
});

test("D1 diagnostic admits valid deadlines exactly inside the 24-hour window", async () => {
  const { d1DiagnosticActive } = await import("../lib/oron/d1-diagnostic.ts");
  const times = [
    { raw: "00:00", elapsed: 0 },
    { raw: "12:30:15.4", elapsed: 12 * HOUR_MS + 30 * 60_000 + 15_400 },
    { raw: "23:59:59.999", elapsed: 24 * HOUR_MS - 1 },
  ];
  for (const year of YEARS) {
    for (const [month, lastDay] of monthLengths(year).entries()) {
      for (const { suffix, minutes } of OFFSETS) {
        for (const time of times) {
          const raw = `${isoDay(year, month, lastDay)}T${time.raw}${suffix}`;
          const deadline = Date.UTC(year, month + 1) - 24 * HOUR_MS + time.elapsed - minutes * 60_000;
          const env = { D1_QUERY_DIAGNOSTIC: "on", D1_QUERY_DIAGNOSTIC_UNTIL: raw };
          for (const [distance, expected] of [[24 * HOUR_MS + 1, false], [24 * HOUR_MS, true], [1, true], [0, false]] as const) {
            assert.equal(d1DiagnosticActive(env, deadline - distance), expected, `${raw} at ${distance}ms before expiry`);
          }
        }
      }
    }
  }
});

const APPROVED_LOCATIONS = [
  ...["blank", "none", "empty", "n/a", "tbd", "no location"].flatMap(word => [word, word.toUpperCase()]),
  "Room 4",
  "L’Atelier / Salle 2",
  "Øster Hall 🏛️",
  "",
];

test("Calendar faithfully writes and verifies approved location strings", async () => {
  const { ActionProviderError, executeProviderAction, reconcileProviderAction } = await import("../lib/oron/action-providers.ts");
  const eventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const credentials = { googleAccessToken: "fixture-only" };
  const originalFetch = globalThis.fetch;
  try {
    for (const [index, location] of APPROVED_LOCATIONS.entries()) {
      const action: CalendarAction = {
        kind: "calendar", calendarId: "primary", title: "Fixture event", description: "Fixture notes", location,
        start: "2026-12-01T16:00:00Z", end: "2026-12-01T16:30:00Z", timeZone: "Europe/London",
      };
      for (const readBackLocation of new Set([location || undefined, undefined, "Different room"])) {
        const label = `approved=${JSON.stringify(location)}, readback=${JSON.stringify(readBackLocation)}`;
        const executionId = `calendar-location-property-${index}`;
        const calls: string[] = [];
        let posted: Record<string, unknown> = {};
        globalThis.fetch = async (input, init) => {
          const method = init?.method ?? "GET";
          const url = String(input);
          calls.push(method);
          if (method === "POST" && url === eventsUrl) {
            posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return Response.json({ id: posted.id });
          }
          if (method === "GET" && url === `${eventsUrl}/${posted.id}`) {
            return Response.json({ ...posted, location: readBackLocation });
          }
          return Response.json({}, { status: 404 });
        };
        if ((readBackLocation ?? "") === location) {
          const receipt = await executeProviderAction(action, credentials, executionId);
          assert.equal(posted.location, location || undefined, label);
          assert.equal(receipt.externalId, posted.id, label);
          assert.match(receipt.detail, /created and verified/, label);
          const reconciled = await reconcileProviderAction(action, credentials, executionId);
          assert.equal(reconciled?.externalId, receipt.externalId, label);
        } else {
          await assert.rejects(executeProviderAction(action, credentials, executionId), error =>
            error instanceof ActionProviderError && error.outcome === "unknown", label);
          assert.equal(posted.location, location || undefined, label);
          assert.equal(await reconcileProviderAction(action, credentials, executionId), null, label);
        }
        assert.deepEqual(calls, ["POST", "GET", "GET"], label);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function* archivedVenueReplies() {
  const venues = [
    { brand: "Grey Wren", branch: "Grey Wren Harbour Row", address: "12 Harbour Row" },
    { brand: "Bel Épi", branch: "Bel Épi at The Quay", address: "42 The Quay" },
    { brand: "The Fox & Hare", branch: "The Fox & Hare Northbank", address: "7 Northbank Walk" },
  ];
  for (const [index, venue] of venues.entries()) {
    const card: VenueCard = {
      name: venue.branch, website: `https://venue-${index}.example/`,
      photo: `https://venue-${index}.example/archived.jpg`, archived: true,
    };
    for (const claim of ["store page", "branch website", "restaurant site", "location link"]) {
      for (const extension of ["jpg", "webp", "png"]) {
        const price = `Dinner from £${12 + index}`;
        const reply: AssistantReply = {
          summary: `${venue.brand} near the water, with a verified official ${claim}`,
          sections: [{ title: "Details", items: [`![${venue.branch}](https://images.example/replacement.${extension})`, venue.address, price] }],
          sources: [], followUp: null,
        };
        yield { label: `${venue.branch} / ${claim} / ${extension}`, reply, card, venue, price };
      }
    }
  }
}

test("Telegram rich venue heading permits removing replaced picture markup and archived claim", async () => {
  const { withoutRedundantVenueMarkup } = await import("../lib/oron/format.ts");
  for (const { label, reply, card, venue, price } of archivedVenueReplies()) {
    const rich = withoutRedundantVenueMarkup(reply, [card], false, true, [], true);
    assert.equal(rich.summary, `${venue.brand} near the water`, label);
    assert.deepEqual(rich.sections, [{ title: "Details", items: [venue.address, price] }], label);
  }
});

test("Telegram classic venue replies preserve the branch name without a card heading", async () => {
  const { withoutRedundantVenueMarkup } = await import("../lib/oron/format.ts");
  for (const { label, reply, card, venue } of archivedVenueReplies()) {
    const classic = withoutRedundantVenueMarkup(reply, [card], false, true);
    const text = [classic.summary, ...classic.sections.flatMap(section => section.items)].join("\n");
    assert.ok(text.includes(venue.branch), label);
  }
});

test("Attachment booking keeps the provider intent when followed by a calendar instruction", async () => {
  const { attachmentBookingIntent } = await import("../lib/oron/attachment-calendar.ts");
  const destinations = ["on my calendar", "in our calendar", "on the Google calendar"];
  for (const lead of ["Book this class", "Reserve the court", "Register me for the seminar", "Enrol me in this workshop"]) {
    assert.equal(attachmentBookingIntent(lead), "external_booking", lead);
    for (const destination of destinations) {
      for (const conjunction of ["and", "and also", ", then"]) {
        for (const instruction of ["create an event", "make an entry", "draft an event", "add it"]) {
          const compound = `${lead}${conjunction.startsWith(",") ? "" : " "}${conjunction} ${instruction} ${destination}`;
          assert.equal(attachmentBookingIntent(compound), "external_booking", compound);
        }
      }
    }
  }
  for (const destination of destinations) {
    const calendarOnly = `Book this class as an event ${destination}`;
    assert.equal(attachmentBookingIntent(calendarOnly), "calendar_copy", calendarOnly);
  }
  assert.equal(attachmentBookingIntent("Add this to my calendar"), "calendar_copy");
  for (const [left, right] of [["Ada", "Ben"], ["Jo", "Lee"], ["Mélanie", "Nóra"]]) {
    const joinedNames = `Book a meeting with ${left} and ${right} on my calendar`;
    assert.equal(attachmentBookingIntent(joinedNames), "calendar_copy", joinedNames);
  }
});
