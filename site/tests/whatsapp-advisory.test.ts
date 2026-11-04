import assert from 'node:assert/strict';
import test from 'node:test';
import { extractTrustedMeetingLinks, extractWhatsAppInvitationDates, parseWhatsAppInvitationTimeRange } from '../lib/oron/inbox-advisory.ts';

test('WhatsApp advisory accepts only credential-free HTTPS links on known meeting hosts', () => {
  assert.deepEqual(extractTrustedMeetingLinks('Join: https://meet.google.com/abc-defg-hij'), ['https://meet.google.com/abc-defg-hij']);
  assert.deepEqual(extractTrustedMeetingLinks('https://us02web.zoom.us/j/123'), ['https://us02web.zoom.us/j/123']);
  assert.deepEqual(extractTrustedMeetingLinks('https://teams.microsoft.com/l/meetup-join/abc'), ['https://teams.microsoft.com/l/meetup-join/abc']);
  assert.deepEqual(extractTrustedMeetingLinks('http://meet.google.com/abc https://meet.google.com@evil.test/abc https://meet.google.com.evil.test/abc'), []);
});

test('WhatsApp invitation date parser resolves one future ordinal day from message timestamp', () => {
  assert.deepEqual(extractWhatsAppInvitationDates('Fancy hiking on the 15th?', new Date('2026-11-04T12:00:00Z')), ['2026-11-15']);
  assert.deepEqual(extractWhatsAppInvitationDates('Let’s go on the 15th', new Date('2026-11-20T12:00:00Z')), ['2026-12-15']);
  assert.deepEqual(extractWhatsAppInvitationDates('Hike on 15 Nov 2026', new Date('2026-11-04T12:00:00Z')), ['2026-11-15']);
});

test('WhatsApp invitation date parser refuses multiple ordinal dates and invalid days', () => {
  assert.deepEqual(extractWhatsAppInvitationDates('Hike on the 15th or 16th', new Date('2026-11-04T12:00:00Z')), []);
  assert.deepEqual(extractWhatsAppInvitationDates('Hike on the 32nd', new Date('2026-11-04T12:00:00Z')), []);
});

test('WhatsApp invitation time parser accepts exact 24-hour and explicit AM/PM ranges only', () => {
  assert.deepEqual(parseWhatsAppInvitationTimeRange('09:00–13:30'), { start: '09:00', end: '13:30', overnight: false });
  assert.deepEqual(parseWhatsAppInvitationTimeRange('10am to 12pm'), { start: '10:00', end: '12:00', overnight: false });
  assert.deepEqual(parseWhatsAppInvitationTimeRange('22:00-01:00 overnight'), { start: '22:00', end: '01:00', overnight: true });
  assert.equal(parseWhatsAppInvitationTimeRange('9-12'), null);
  assert.equal(parseWhatsAppInvitationTimeRange('10:00-09:00'), null);
  assert.equal(parseWhatsAppInvitationTimeRange('22:00-01:00'), null);
});
