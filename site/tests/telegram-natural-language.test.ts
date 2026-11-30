import assert from 'node:assert/strict';
import test from 'node:test';
import { isWhatsAppAdvisoryLookupCandidate, isWhatsAppMeetingBookingCandidate } from '../lib/oron/telegram-natural-language.ts';

test('meeting-link booking requires WhatsApp source, meeting link, and an explicit schedule request', () => {
  assert.equal(isWhatsAppMeetingBookingCandidate('Find the meeting link Matt sent on WhatsApp and schedule the meeting'), true);
  assert.equal(isWhatsAppMeetingBookingCandidate('Book a call using the Zoom meeting link from WhatsApp'), true);
  assert.equal(isWhatsAppMeetingBookingCandidate('Find the meeting link Matt sent on WhatsApp'), false);
  assert.equal(isWhatsAppMeetingBookingCandidate('Please schedule a meeting with Matt'), false);
  assert.equal(isWhatsAppMeetingBookingCandidate('My friend wrote “schedule the Teams meeting from WhatsApp”'), false);
});

test('retained WhatsApp lookup requires lookup and message context in the WhatsApp clause', () => {
  assert.equal(isWhatsAppAdvisoryLookupCandidate('Find the hiking invitation Matt sent on WhatsApp last week'), true);
  assert.equal(isWhatsAppAdvisoryLookupCandidate('Show me the WhatsApp message about the team meeting'), true);
  assert.equal(isWhatsAppAdvisoryLookupCandidate('Find Yan Jin’s WhatsApp invitation to go hiking on 15 November 2026 and check whether I’m free that day.'), true);
  assert.equal(isWhatsAppAdvisoryLookupCandidate("Find Yan Jin's WhatsApp invitation to go hiking on 15 November 2026 and check whether I'm free that day."), true);
  assert.equal(isWhatsAppAdvisoryLookupCandidate('I remember my friend wrote “find the WhatsApp hiking invitation”'), false);
  assert.equal(isWhatsAppAdvisoryLookupCandidate("I remember my friend wrote 'find the WhatsApp hiking invitation'"), false);
  assert.equal(isWhatsAppAdvisoryLookupCandidate('Search the web for Atlas launch date. Email the brief and reply in WhatsApp inbox draft 123.'), false);
  assert.equal(isWhatsAppAdvisoryLookupCandidate('Reply in WhatsApp inbox draft 123'), false);
});
