import assert from 'node:assert/strict';
import test from 'node:test';
import { isInvitationCalendarWriteCandidate, isWhatsAppAdvisoryLookupCandidate, isWhatsAppMeetingBookingCandidate } from '../lib/oron/telegram-natural-language.ts';

test('recognizes an explicitly accepted email invitation calendar request', () => {
  assert.equal(isInvitationCalendarWriteCandidate('I accepted a Sheffield half marathon invitation in an email. Please add it to my calendar.'), true);
  assert.equal(isInvitationCalendarWriteCandidate('Please add the event from my accepted email to Google Calendar'), true);
  assert.equal(isInvitationCalendarWriteCandidate('I registered for the conference through an email invitation. Schedule it in my calendar.'), true);
});

test('recognizes event confirmations and updates without requiring acceptance wording', () => {
  assert.equal(isInvitationCalendarWriteCandidate('The confirmation for November meetup arrived; put it on my Google Calendar.'), true);
  assert.equal(isInvitationCalendarWriteCandidate('I got an email update for the hackathon. Please add both sessions to my calendar.'), true);
  assert.equal(isInvitationCalendarWriteCandidate('Schedule the webinar from my booking confirmation in my calendar.'), true);
  assert.equal(isInvitationCalendarWriteCandidate('Find my confirmation email for the Sheffield hackathon and put the main event on my calendar.'), true);
});

test('keeps mixed integration turns on the general composition path', () => {
  const mixed = 'I accepted an Atlas launch invitation from email. Read Gmail, Drive, Notion, GitHub and my calendar; email the brief, create a calendar event and Google Task, save it to Notion, fill and submit this form, reply in WhatsApp and Telegram inboxes, and export the vault to GitHub.';
  assert.equal(isInvitationCalendarWriteCandidate(mixed), false);
});

test('does not route searches, unrelated locations, or quoted instructions as writes', () => {
  assert.equal(isInvitationCalendarWriteCandidate('What events are happening in Sheffield?'), false);
  assert.equal(isInvitationCalendarWriteCandidate('Book a table in Bristol and add it to my calendar'), false);
  assert.equal(isInvitationCalendarWriteCandidate('Add the Sheffield invitation to my calendar'), false);
  assert.equal(isInvitationCalendarWriteCandidate('My friend wrote “add the invitation to my calendar”'), false);
  assert.equal(isInvitationCalendarWriteCandidate('Check this quote:\n> Please add the accepted event to my calendar'), false);
  assert.equal(isInvitationCalendarWriteCandidate('The email says the event changed; do not add it to my calendar.'), false);
  assert.equal(isInvitationCalendarWriteCandidate('My friend wrote “the confirmation arrived; put it on my calendar”'), false);
});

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
