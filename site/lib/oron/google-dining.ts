import type { DiningRequest } from './dining';
import { googleToken } from './google';
import { assertOperation } from './integration-operations';
import { GoogleClient, type SourceDocument } from './providers';
import { settings } from './store';
import { zonedTimeToUtc } from './schedule-time';

const receiptSender = 'reserve-noreply@google.com';
const gmailReadScope = 'https://www.googleapis.com/auth/gmail.readonly';
const fold = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const fullDate = (date: string) => new Intl.DateTimeFormat('en-GB', {dateStyle:'full',timeZone:'UTC'})
  .format(new Date(`${date}T12:00:00Z`));

export function googleDiningReceiptReply(request: DiningRequest): string {
  return `Google emailed a confirmation for ${request.venue} on ${fullDate(request.date)} at ${request.time} for ${request.partySize === 1 ? 'one guest' : `${request.partySize} guests`}`;
}

export function googleDiningCheckout(request: DiningRequest, approvedPublicQuery: string): string {
  const url = new URL('https://www.google.com/maps/search/');
  url.search = new URLSearchParams({ api: '1', query: approvedPublicQuery }).toString();
  return [
    `Open ${request.venue} in Google Maps and check the branch before selecting Reserve a table.`,
    `• ${fullDate(request.date)} at ${request.time} (${request.timeZone})
• ${request.partySize === 1 ? '1 guest' : `${request.partySize} guests`}`,
    'At checkout, open Edit contact info, verify your details, then click Update info before Book. If Google gives an error, check your booking history before trying again.',
    'Reply “check” here to look for the Google confirmation in your connected Gmail',
    url.href,
  ].join('\n\n');
}

export function matchesGoogleDiningReceipt(message: SourceDocument, request: DiningRequest): boolean {
  if (message.metadata?.authenticatedGoogleSender !== true
    || !/^(?:Reserve with Google\s*<reserve-noreply@google\.com>|reserve-noreply@google\.com)$/i.test(String(message.metadata.from))) return false;
  const subject = /^Your reservation at (.+) is confirmed$/i.exec(message.title)?.[1];
  if (!subject || fold(subject) !== fold(request.venue) && fold(subject) !== fold(`${request.venue} ${request.area}`)) return false;
  const content = message.content.replace(/\s+/g, ' ');
  if (!/\b(?:reservation confirmed|your (?:class|reservation|table) is booked)\b/i.test(content)) return false;
  const summary = /\breservation for (\d+)\s+(?:mon|tue|wed|thu|fri|sat|sun)\s*[·•]\s*(\d{2}:\d{2})\s*\(([^)]+)\)/i.exec(content);
  if (!summary || Number(summary[1]) !== request.partySize || summary[2] !== request.time) return false;
  const [year, month, day] = request.date.split('-').map(Number);
  const monthName = new Intl.DateTimeFormat('en-GB', {month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(year, month - 1, day)));
  const detail = new RegExp(`\\breservation\\s*[·•]\\s*${request.time}\\s*[·•]\\s*${day} ${monthName} ${year}\\b`, 'i');
  if (!detail.test(content)) return false;
  const instant = zonedTimeToUtc(request.date, request.time, request.timeZone);
  if (instant === null) return false;
  const format = (locale: string, timeZoneName: 'short'|'shortOffset'|'long') => new Intl.DateTimeFormat(locale, {timeZone:request.timeZone,timeZoneName})
    .formatToParts(new Date(instant)).find(part => part.type === 'timeZoneName')?.value.toLowerCase();
  const expectedZones = [format('en-GB', 'short'), format('en-GB', 'shortOffset'), format('en-GB', 'long'), format('en-US', 'short')];
  return expectedZones.includes(summary[3].trim().toLowerCase());
}

export async function checkGoogleDiningReceipt(owner: string, request: DiningRequest, location: 'mail'|'trash'): Promise<'found'|'missing'|'unavailable'> {
  try {
    const before = await settings(owner);
    if (!before.googleAccessToken || !Array.isArray(before.googleScopes) || !before.googleScopes.includes(gmailReadScope)) return 'unavailable';
    const identity = (config: typeof before) => config.googleConnectionId ?? config.googleRefreshToken ?? config.googleAccessToken;
    assertOperation('gmail.read', {kind:'read',provider:'gmail'});
    const token = await googleToken(owner);
    if (identity(await settings(owner)) !== identity(before)) return 'unavailable';
    const messages = await new GoogleClient(token, {timeoutMs:5_000,maxContentChars:8_000})
      .listGmail(`${location === 'trash' ? 'in:trash ' : ''}from:${receiptSender} subject:confirmed newer_than:7d`, 8, {verifyGoogleSender:true});
    if (identity(await settings(owner)) !== identity(before)) return 'unavailable';
    return messages.some(message => matchesGoogleDiningReceipt(message, request)) ? 'found' : 'missing';
  } catch {
    return 'unavailable';
  }
}
