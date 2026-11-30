import { emptyEventState, eventStateDraft, eventStateQuestion, extractEventText, mergeEventState, missingEventFields } from './calendar-event-state';
import { localDateTime, validTimeZone } from './schedule-time';
import { requestedActionClauses, stripQuotedData } from './workflow-contracts';

/** The validated plan can read an owner event, but cannot supply or replace its fields. */
export function readWorkflowRequestEvent(request: string, timeZone: string | undefined, admittedAt: number, now: number) {
  const calendar = requestedActionClauses(request).filter(clause => clause.kind === 'calendar');
  if (calendar.length !== 1) return { question: 'Which single Calendar event should I use for this plan?' };
  const { text } = calendar[0];
  const outside = stripQuotedData(text);
  const eventOptions = outside.replace(/\b(?:no|without)[\s\p{Pd}]+(?:any\s+)?(?:guests?|attendees?)\b(?!\s*,?\s*(?:except|other than)\b)/giu, '');
  if (/\b(?:invite|guests?|attendees?|all[- ]day|recurr\w*|repeat\w*|remind\w*|availability|if i(?:’m|'m| am) free)\b/i.test(eventOptions)) {
    return { question: 'This plan supports one timed Calendar event with no guests. Want to use that here?' };
  }
  const specifiedZone = /\b([A-Za-z_]+\/[A-Za-z_]+)\b/.exec(outside)?.[1]
    ?? (/\b(?:London|UK) time\b/i.test(outside) ? 'Europe/London' : /\bUTC\b/.test(outside) ? 'UTC' : undefined);
  const hasOtherZone = /\b(?:[A-Za-z]+(?:\s+[A-Za-z]+)?\s+time(?:\s+zone)?|[A-Z]{2,5}T)\s*(?=[,.!?;]|$)/.test(outside);
  const zone = specifiedZone ?? timeZone;
  if ((!specifiedZone && hasOtherZone) || !validTimeZone(zone)) return { question: 'Which time zone should I use for the event?' };

  // A shared am/pm applies to both clocks when they increase within the same half-day.
  // Match against masked text, then insert the suffix into the original without changing the title.
  const shared = /(?<![\d:-])((1[0-2]|0?[1-9])(?::([0-5]\d))?)\s*(?:[-–]|\b(?:to|until|till)\b)\s*(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap]m)\b/i.exec(outside);
  let normalized = text;
  if (shared) {
    const [, firstClock, h1, m1, h2, m2, suffix] = shared;
    if (Number(h1) % 12 * 60 + Number(m1 ?? 0) >= Number(h2) % 12 * 60 + Number(m2 ?? 0)) {
      return { question: 'What are the start and end times, with am or pm for each?' };
    }
    const separator = shared.index + firstClock.length;
    normalized = `${text.slice(0, separator)} ${suffix}${text.slice(separator)}`;
  }
  const initial = emptyEventState(zone);
  const { update, ambiguous } = extractEventText(normalized, initial, admittedAt);
  const state = mergeEventState(initial, update);
  const missing = missingEventFields(state, now);
  if (ambiguous.length || missing.missing.length) return { question: eventStateQuestion(state, missing, ambiguous[0]) };
  const draft = eventStateDraft(state, text);
  if (!draft || draft.payload.colorId || draft.payload.meet || draft.payload.literalLocation) {
    return { question: 'Can you give me the event title, time and location for a plain Calendar event?' };
  }
  const { payload, slot } = draft;
  if (localDateTime(slot.start, zone).time !== state.startTime || (state.endTime && localDateTime(slot.end, zone).time !== state.endTime)) {
    return { question: 'That time falls inside a clock change. Which start and end times should I use?' };
  }
  return { fields: { title: payload.title, start: payload.start, end: payload.end, timeZone: zone, location: payload.location, description: payload.description,
    visibility: /\bprivate\s*,?\s+(?:google\s+)?(?:calendar\s+)?event\b/i.test(eventOptions) ? 'private' : '' } };
}
