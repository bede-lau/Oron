import {lumaSignupTarget} from './luma-signup-url.ts';
import {ukCallNumber} from './call-number.ts';
import {isVenueOwnedImage} from './venue-media.ts';

export type AssistantReply = {
  callHandoff?: {number:string; expires:number};
  /** Exact, public provider action link issued by the Luma signup handler. */
  lumaSignupUrl?: string;
  /** Owner-only status card issued after a signed executor start. */
  computerJobId?: string;
  summary: string;
  sections: Array<{ title: string; items: string[] }>;
  sources: Array<{ title: string; url: string }>;
  followUp: string | null;
  calendarLocationCandidate?: { name: string; address: string; url: string };
  /** Verified venue links and photo, attached by code from retrieved evidence, never written by a model. */
  venueCards?: VenueCard[];
  /** What kind of reply this is, set only by Oron's own code where it produced the reply from a verified read. */
  display?: ReplyDisplay;
};

/**
 * A trusted display marker. It travels with the saved reply (and its replay receipt) and is never accepted from a
 * model. `calendar_agenda` gives, for each section (day) and item (event), which lines follow the title: a time
 * line, and a location line that is plain text or a street address.
 */
export type ReplyDisplay =
  | { kind: 'calendar_agenda'; v: 1; events: Array<Array<{ time?: true; place?: 'text' | 'address' }>> }
  | { kind: 'public_research'; v: 1; sources?: { title: string; url: string }[] };

export type VenueCard = { name: string; website?: string; map?: string; booking?: string; photo?: string; photoBackup?: string;
  /** The venue's own menu page from the search results. Shown only in a rich Telegram reply. */
  menu?: string;
  /** One entry of a reply about several venues: its photo and links are its own, never the whole reply's. */
  listed?: true;
  /** The photo is the brand's own picture of a branch whose page is gone: the caption says so. */
  archived?: true };
export const VENUE_CARD_LIMITS = { cards: 5, name: 120, url: 1024 } as const;
/** Telegram caption limit, in UTF-16 code units. */
export const TELEGRAM_CAPTION_UNITS = 1024;
export type TelegramButton = { text: string; url: string };
export type TelegramVisual = RenderedReply & { buttons: TelegramButton[]; photo: string | null; photoBackup: string | null };

export type TelegramEntity = {
  type: 'bold' | 'text_link';
  offset: number;
  length: number;
  url?: string;
};

export type RenderedReply = {
  text: string;
  entities: TelegramEntity[];
};

/** Maximum normalized/display text size, measured in JavaScript UTF-16 code units. */
export const MAX_RENDERED_REPLY_UNITS = 64_000;
export const ASSISTANT_REPLY_LIMITS = {
  summary: 8_000, sections: 32, sectionTitle: 1_000, itemsPerSection: 100,
  item: 8_000, sources: 5, sourceTitle: 1_000, followUp: 2_000, url: 2_048,
} as const;
const MAX_SUMMARY = ASSISTANT_REPLY_LIMITS.summary;
const MAX_SECTIONS = ASSISTANT_REPLY_LIMITS.sections;
const MAX_SECTION_TITLE = ASSISTANT_REPLY_LIMITS.sectionTitle;
const MAX_ITEMS_PER_SECTION = ASSISTANT_REPLY_LIMITS.itemsPerSection;
const MAX_ITEM = ASSISTANT_REPLY_LIMITS.item;
const MAX_SOURCES = ASSISTANT_REPLY_LIMITS.sources;
const MAX_SOURCE_TITLE = ASSISTANT_REPLY_LIMITS.sourceTitle;
const MAX_FOLLOW_UP = ASSISTANT_REPLY_LIMITS.followUp;
const MAX_URL = ASSISTANT_REPLY_LIMITS.url;

function graphemes(value: string): string[] {
  const SegmenterCtor = (Intl as unknown as {
    Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => {
      segment(input: string): Iterable<{ segment: string }>;
    };
  }).Segmenter;
  if (SegmenterCtor) {
    return Array.from(new SegmenterCtor(undefined, { granularity: 'grapheme' }).segment(value), x => x.segment);
  }
  // Code point fallback preserves surrogate pairs, though not joined emoji sequences.
  return Array.from(value);
}

/** Normalize inline Markdown and whitespace without truncating searchable content. */
export function normalizePlainText(value: string): string {
  return normalizeInlineMarkdown(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Compare reply text after plain-text, whitespace, and case normalization. */
export function sameReplyText(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return normalizePlainText(a).toLowerCase() === normalizePlainText(b).toLowerCase();
}

function normalizeSummaryText(value: string): string {
  return normalizeInlineMarkdown(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.replace(/[\t\f\v ]+/gu, ' ').trim())
    .join('\n')
    .trim();
}

function normalizeMultilineText(value: string): string {
  return normalizeSummaryText(value);
}

function boundedText(value: string, maxUnits: number, label: string, multiline = false): string {
  const normalized = multiline ? normalizeMultilineText(value) : normalizePlainText(value);
  if (normalized.length > maxUnits) throw new TypeError(`${label} exceeds the ${maxUnits}-unit limit`);
  return normalized;
}

/** Remove common inline Markdown markers while keeping all content as plain text. */
function normalizeInlineMarkdown(value: string): string {
  return value
    .replace(/(?<!!)\[((?:\\.|[^\]\\\n])+)\]\((https?:\/\/[^\s)]+)(?:\s+["'][^"'\n]*["'])?\)/giu, '$1')
    .replace(/(`{1,3})([^`\n]+)\1/gu, '$2')
    .replace(/\*\*(\S(?:[^\n]*?\S)?)\*\*/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])__((?:\S|\S[^\n]*?\S)?)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_([^\s_](?:[^_\n]*?[^\s_])?)_(?![\p{L}\p{N}_])/gu, '$1');
}

function parseInput(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  if (input.length > MAX_RENDERED_REPLY_UNITS * 8) throw new TypeError('Assistant reply input is too large');
  try {
    return JSON.parse(input) as unknown;
  } catch {
    throw new TypeError('Assistant reply must be valid JSON or an object');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new TypeError(`Unexpected ${label} field: ${key}`);
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  return value;
}

function safeHttpUrl(input: string): string {
  if (input.length > MAX_URL) throw new TypeError('Source URL is too long');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new TypeError('Source URL must be an absolute HTTP(S) URL');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
    throw new TypeError('Source URL must be a safe HTTP(S) URL');
  }
  return url.toString();
}

/** Strictly validate and bound the assistant's structured reply. Markup remains literal text. */
export function normalizeAssistantReply(input: unknown): AssistantReply {
  const value = parseInput(input);
  if (!isRecord(value)) throw new TypeError('Assistant reply must be an object');
  assertKeys(value, ['summary', 'sections', 'sources', 'followUp', 'calendarLocationCandidate', 'venueCards', 'callHandoff', 'computerJobId', 'display', 'lumaSignupUrl'], 'reply');
  const summary = boundedText(requireString(value.summary, 'summary'), MAX_SUMMARY, 'summary', true);
  if (!summary) throw new TypeError('summary must not be empty');
  if (!Array.isArray(value.sections)) throw new TypeError('sections must be an array');
  if (!Array.isArray(value.sources)) throw new TypeError('sources must be an array');
  if (value.followUp !== null && typeof value.followUp !== 'string') {
    throw new TypeError('followUp must be a string or null');
  }

  if (value.sections.length > MAX_SECTIONS) throw new TypeError(`sections must contain at most ${MAX_SECTIONS} entries`);
  const sections = value.sections.map((section, index) => {
    if (!isRecord(section)) throw new TypeError(`sections[${index}] must be an object`);
    assertKeys(section, ['title', 'items'], `sections[${index}]`);
    const title = boundedText(requireString(section.title, `sections[${index}].title`), MAX_SECTION_TITLE, `sections[${index}].title`);
    if (!title) throw new TypeError(`sections[${index}].title must not be empty`);
    if (!Array.isArray(section.items)) throw new TypeError(`sections[${index}].items must be an array`);
    if (section.items.length > MAX_ITEMS_PER_SECTION) {
      throw new TypeError(`sections[${index}].items must contain at most ${MAX_ITEMS_PER_SECTION} entries`);
    }
    const items = section.items.map((item, itemIndex) => {
      const text = boundedText(requireString(item, `sections[${index}].items[${itemIndex}]`), MAX_ITEM, `sections[${index}].items[${itemIndex}]`, true);
      if (!text) throw new TypeError(`sections[${index}].items[${itemIndex}] must not be empty`);
      return text;
    });
    return { title, items };
  });

  if (value.sources.length > MAX_SOURCES) throw new TypeError(`sources must contain at most ${MAX_SOURCES} entries`);
  const sources = value.sources.map((source, index) => {
    if (!isRecord(source)) throw new TypeError(`sources[${index}] must be an object`);
    assertKeys(source, ['title', 'url'], `sources[${index}]`);
    const title = boundedText(requireString(source.title, `sources[${index}].title`), MAX_SOURCE_TITLE, `sources[${index}].title`);
    if (!title) throw new TypeError(`sources[${index}].title must not be empty`);
    const url=requireString(source.url, `sources[${index}].url`);
    // Private upload citations stay on the current Site, including on local previews.
    return { title, url: /^\/api\/attachments\/[a-zA-Z0-9_-]{1,128}$/.test(url) ? url : safeHttpUrl(url) };
  });

  const followUp = value.followUp === null
    ? null
    : boundedText(value.followUp as string, MAX_FOLLOW_UP, 'followUp') || null;
  let calendarLocationCandidate: AssistantReply['calendarLocationCandidate'];
  if (value.calendarLocationCandidate !== undefined && value.calendarLocationCandidate !== null) {
    if (!isRecord(value.calendarLocationCandidate)) throw new TypeError('calendarLocationCandidate must be an object or null');
    assertKeys(value.calendarLocationCandidate, ['name', 'address', 'url'], 'calendarLocationCandidate');
    const name = boundedText(requireString(value.calendarLocationCandidate.name, 'calendarLocationCandidate.name'), 200, 'calendarLocationCandidate.name');
    const address = boundedText(requireString(value.calendarLocationCandidate.address, 'calendarLocationCandidate.address'), 300, 'calendarLocationCandidate.address');
    if (!name || !address) throw new TypeError('calendarLocationCandidate name and address must not be empty');
    calendarLocationCandidate = {
      name,
      address,
      url: safeHttpUrl(requireString(value.calendarLocationCandidate.url, 'calendarLocationCandidate.url')),
    };
  }
  let callHandoff:AssistantReply['callHandoff'];
  if(value.callHandoff!==undefined){
    const call=value.callHandoff;
    if(!isRecord(call) || !ukCallNumber(call.number) || ukCallNumber(call.number)!==call.number || typeof call.expires!=='number' || !Number.isSafeInteger(call.expires))throw new TypeError('Invalid call handoff');
    callHandoff={number:call.number as string,expires:call.expires};
  }
  const lumaSignupUrl=value.lumaSignupUrl;
  if(lumaSignupUrl!==undefined&&(typeof lumaSignupUrl!=='string'||lumaSignupTarget(lumaSignupUrl)?.url!==lumaSignupUrl)){
    throw new TypeError('Invalid Luma signup handoff');
  }
  const venueCards = normalizeVenueCards(value.venueCards);
  const display = normalizeDisplay(value.display, sections);
  const computerJobId = value.computerJobId;
  if (computerJobId !== undefined && (typeof computerJobId !== 'string' || !/^cj_[A-Za-z0-9]{1,80}$/.test(computerJobId))) throw new TypeError('Invalid computer job reference');
  const reply = { summary, sections, sources, followUp, ...(callHandoff?{callHandoff}:{}), ...(lumaSignupUrl?{lumaSignupUrl}:{}), ...(computerJobId ? { computerJobId } : {}), ...(calendarLocationCandidate ? { calendarLocationCandidate } : {}), ...(venueCards.length ? { venueCards } : {}), ...(display ? { display } : {}) };
  if (estimateRenderedUnits(reply) > MAX_RENDERED_REPLY_UNITS) {
    throw new TypeError(`Assistant reply exceeds the ${MAX_RENDERED_REPLY_UNITS}-unit display limit`);
  }
  return reply;
}

/**
 * A reply written by a model. Venue cards are a transport capability (a photo URL and link buttons sent to
 * Telegram), so they are never accepted from model output: only `buildVenueCards` attaches them, from search evidence.
 */
export function normalizeModelReply(input: unknown): AssistantReply {
  const reply = normalizeAssistantReply(input);
  delete reply.venueCards;
  delete reply.display;
  delete reply.callHandoff;
  delete reply.lumaSignupUrl;
  delete reply.computerJobId;
  return reply;
}

/** The marker must describe the reply it travels with: one entry per event row, with as many lines as it names. */
function normalizeDisplay(value: unknown, sections: AssistantReply['sections']): ReplyDisplay | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || value.v !== 1) throw new TypeError('display must be a known display marker');
  if (value.kind === 'public_research') {
    assertKeys(value, ['kind', 'v', 'sources'], 'display');
    if (value.sources === undefined) return { kind: 'public_research', v: 1 };
    // The pages this turn's public search returned, by exact address: the only ones the layout may link.
    if (!Array.isArray(value.sources) || value.sources.length > 8) throw new Error('display.sources is invalid');
    return { kind: 'public_research', v: 1, sources: value.sources.map((source: unknown) => {
      if (!isRecord(source) || typeof source.title !== 'string' || typeof source.url !== 'string' || !source.title.trim() || source.title.length > 200 || source.url.length > 2000) throw new Error('display.sources is invalid');
      let url: URL; try { url = new URL(source.url); } catch { throw new Error('display.sources is invalid'); }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('display.sources is invalid');
      return { title: source.title.trim(), url: url.href };
    }) };
  }
  if (value.kind !== 'calendar_agenda') throw new TypeError('display must be a known display marker');
  assertKeys(value, ['kind', 'v', 'events'], 'display');
  if (!Array.isArray(value.events) || value.events.length !== sections.length || !sections.length) throw new TypeError('display.events must have one entry per section');
  const events = value.events.map((day, index) => {
    if (!Array.isArray(day) || day.length !== sections[index].items.length) throw new TypeError('display.events must have one entry per item');
    return day.map((entry, row) => {
      if (!isRecord(entry)) throw new TypeError('display event must be an object');
      assertKeys(entry, ['time', 'place'], 'display event');
      if (entry.time !== undefined && entry.time !== true) throw new TypeError('display event time must be true');
      if (entry.place !== undefined && entry.place !== 'text' && entry.place !== 'address') throw new TypeError('display event place must be text or address');
      const lines = sections[index].items[row].split('\n').filter(line => line.trim()).length;
      if (lines !== 1 + (entry.time ? 1 : 0) + (entry.place ? 1 : 0)) throw new TypeError('display event does not match its row');
      return { ...(entry.time ? { time: true as const } : {}), ...(entry.place ? { place: entry.place as 'text' | 'address' } : {}) };
    });
  });
  return { kind: 'calendar_agenda', v: 1, events };
}

function cardUrl(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const url = safeHttpUrl(requireString(value, label));
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || url.length > VENUE_CARD_LIMITS.url) throw new TypeError(`${label} must be a plain https URL`);
  return url;
}

function normalizeVenueCards(value: unknown): VenueCard[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > VENUE_CARD_LIMITS.cards) throw new TypeError(`venueCards must be an array of at most ${VENUE_CARD_LIMITS.cards} entries`);
  return value.map((card, index) => {
    if (!isRecord(card)) throw new TypeError(`venueCards[${index}] must be an object`);
    assertKeys(card, ['name', 'website', 'map', 'booking', 'photo', 'photoBackup', 'menu', 'listed', 'archived'], `venueCards[${index}]`);
    const name = boundedText(requireString(card.name, `venueCards[${index}].name`), VENUE_CARD_LIMITS.name, `venueCards[${index}].name`);
    if (!name) throw new TypeError(`venueCards[${index}].name must not be empty`);
    const website = cardUrl(card.website, `venueCards[${index}].website`), map = cardUrl(card.map, `venueCards[${index}].map`);
    const booking = cardUrl(card.booking, `venueCards[${index}].booking`), photo = cardUrl(card.photo, `venueCards[${index}].photo`);
    const photoBackup = cardUrl(card.photoBackup, `venueCards[${index}].photoBackup`), menu = cardUrl(card.menu, `venueCards[${index}].menu`);
    if (!website && !map && !booking) throw new TypeError(`venueCards[${index}] needs a website, map or booking link`);
    for (const [label, value] of [['photo', photo], ['photoBackup', photoBackup]] as const) {
      if (!value) continue;
      // Defence in depth for stored cards: a photo is only ever the venue's own image, a plain https image file on
      // its site or in that venue's pinned image store.
      if (!website || !isVenueOwnedImage(value, website)) throw new TypeError(`venueCards[${index}].${label} must be an image on the venue website`);
    }
    if (photoBackup && (!photo || photoBackup === photo)) throw new TypeError(`venueCards[${index}].photoBackup needs a different photo before it`);
    if (map && !/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=[^&#]+$/.test(map)) throw new TypeError(`venueCards[${index}].map must be a map search link`);
    if (menu && (!website || new URL(menu).hostname.replace(/^www\./, '') !== new URL(website).hostname.replace(/^www\./, ''))) throw new TypeError(`venueCards[${index}].menu must be a page on the venue website`);
    return { name, ...(website ? { website } : {}), ...(map ? { map } : {}), ...(booking ? { booking } : {}), ...(photo ? { photo } : {}), ...(photoBackup ? { photoBackup } : {}), ...(menu ? { menu } : {}), ...(card.listed === true ? { listed: true as const } : {}), ...(card.archived === true && photo ? { archived: true as const } : {}) };
  });
}

/**
 * Telegram rendering with verified venue links. One venue: its links become inline buttons and its photo, when
 * there is one, may carry the reply as a caption. Several venues: each name in the text links to that venue, with
 * no extra words. Text and entity offsets are UTF-16 code units, the same units Telegram counts.
 */
export function renderTelegramVisual(input: unknown, options: { includeSources?: boolean; links?: boolean; photos?: boolean } = {}): TelegramVisual {
  const links = options.links !== false, photos = options.photos !== false;
  const normalized = normalizeAssistantReply(input);
  if(!links)delete normalized.lumaSignupUrl;
  const sources = options.includeSources === true && links;
  // Several venues: this renderer only links each name. Their photos, maps and menus belong to the rich reply.
  const all = normalized.venueCards ?? [];
  const cards: VenueCard[] = all.length > 1 || all.some(card => card.listed) ? all.flatMap(card => card.website ? [{ name: card.name, website: card.website }] : []) : all;
  const none = { buttons: [], photo: null, photoBackup: null };
  if (!cards.length) return { ...renderNormalizedReply(normalized, sources, true), ...none };
  const lone = cards.length === 1 && cards[0].photo ? cards[0] : null;
  // A native photo replaces any picture the text spells out as Markdown, whichever site it is on.
  const reply = withoutRedundantVenueMarkup(normalized, cards, !links, photos && !!lone);
  // Text only: the venue's raw URLs are still folded out, since Telegram would turn them into the links the owner declined.
  if (!links && !photos) return { ...renderNormalizedReply(reply, false, true), ...none };
  if (!links) {
    // No clickable link, footer or button: only the one named venue's photo, which the owner asked for.
    const plain = renderNormalizedReply(reply, false, true);
    const named = cards.length === 1 && plain.text.toLocaleLowerCase().includes(cards[0].name.toLocaleLowerCase());
    return { ...plain, buttons: [], photo: named ? cards[0].photo ?? null : null, photoBackup: named ? cards[0].photoBackup ?? null : null };
  }
  // A venue already linked on its own name is not repeated in the Sources footer.
  const body = renderNormalizedReply(reply, false, true).text;
  const page = (value: string) => { try { const url = new URL(value); return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`; } catch { return ''; } };
  const shownPages = new Set(cards.filter(card => card.website && body.toLocaleLowerCase().includes(card.name.toLocaleLowerCase())).map(card => page(card.website!)));
  const shown = new Set(reply.sources.filter(source => shownPages.has(page(source.url))).map(source => source.url));
  const base = renderNormalizedReply(reply, sources, true, shown);
  // Every supported name is linked where the reply says it. Offsets are UTF-16 units of the rendered text.
  const entities = [...base.entities];
  const lower = base.text.toLocaleLowerCase();
  const sameUnits = lower.length === base.text.length;
  const linked = new Set<VenueCard>();
  for (const card of cards) {
    const url = card.website ?? card.booking ?? card.map;
    if (!url) continue;
    let offset = base.text.indexOf(card.name);
    if (offset < 0 && sameUnits) {
      const name = card.name.toLocaleLowerCase();
      if (name.length === card.name.length) offset = lower.indexOf(name);
    }
    if (offset < 0) continue;
    const end = offset + card.name.length;
    // Bold may wrap a link; a second link or code may not.
    if (entities.some(entity => entity.type !== 'bold' && entity.offset < end && offset < entity.offset + entity.length)) continue;
    entities.push({ type: 'text_link', offset, length: card.name.length, url });
    linked.add(card);
  }
  entities.sort((a, b) => a.offset - b.offset || b.length - a.length);
  // Buttons and a photo describe one place, so they are used only when the reply is about exactly that one place
  // and its name is visibly linked: never for one verified entry of a longer shortlist.
  const card = cards.length === 1 && linked.has(cards[0]) ? cards[0] : null;
  const buttons: TelegramButton[] = [];
  if (card?.map) buttons.push({ text: 'Map', url: card.map });
  if (card?.booking && card.booking !== card.website) buttons.push({ text: 'Book', url: card.booking });
  return { text: base.text, entities, buttons, photo: photos ? card?.photo ?? null : null, photoBackup: photos ? card?.photoBackup ?? null : null };
}

/**
 * A reply that already carries a venue card says the same thing twice when its text also spells out that venue's
 * site or photo as a raw URL or Markdown link: Telegram would show the Markdown literally. Those pieces, and only
 * those on the venue's own host, are folded into plain words so the linked name and the native photo stand alone.
 * Every other word, number and link is kept, and the original is returned if the venue's name would be lost.
 */
export function withoutRedundantVenueMarkup(reply: AssistantReply, cards: VenueCard[], everyVenueUrl = false, everyPicture = false, dead: readonly string[] = [], headed = false): AssistantReply {
  // Only what the card already carries is redundant: its exact website, map, booking and photo addresses, and any
  // other image file on a host whose photo is sent natively. A menu or any other page on the venue's site stays.
  const key = (value: string) => { try { const url = new URL(value); if (dead.length) for (const name of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(name)) url.searchParams.delete(name); return /^https?:$/.test(url.protocol) ? `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}` : ''; } catch { return ''; } };
  const exact = new Set([...cards.flatMap(card => [card.website, card.map, card.booking, card.photo, card.photoBackup]), ...dead].filter((url): url is string => !!url).map(key));
  const photoHosts = new Set(cards.map(card => card.photo).filter((url): url is string => !!url).map(url => new URL(url).hostname.replace(/^www\./, '')));
  // The owner declined links: Telegram would make any raw URL clickable, so every URL on a card venue's own site goes.
  const venueHosts = new Set(cards.flatMap(card => [card.website, card.photo, card.photoBackup]).filter((url): url is string => !!url).map(url => new URL(url).hostname.replace(/^www\./, '')));
  // One verified place with a Map button: a map search the text spells out says the same thing again.
  const mapped = cards.length === 1 && !!cards[0].map;
  const own = (value: string) => { const id = key(value); if (!id) return false; if (exact.has(id)) return true; const url = new URL(value); if (mapped && /^(?:www\.|maps\.)?google\.[a-z.]{2,6}$/i.test(url.hostname) && /^\/maps(?:\/|$)/.test(url.pathname)) return true; if (everyVenueUrl && venueHosts.has(url.hostname.replace(/^www\./, ''))) return true; if (everyPicture && /\.(?:jpe?g|png|webp|gif|avif)$/i.test(url.pathname)) return true; return photoHosts.has(url.hostname.replace(/^www\./, '')) && /\.(?:jpe?g|png|webp|gif|avif)$/i.test(url.pathname); };
  const GONE = '\u0001';
  const LABEL = /(?:[,;]?\s*(?:\b(?:and|with|plus)\s+)?(?:\b(?:the|its|their|a|an|official|venue|restaurant|main|here(?:'|’)s|here\s+is|see|visit|view)\s+)*\b(?:web\s?site|site|links?|(?:photos?|images?|pictures?|pics?)(?:\s+(?:from|via|source|credit|by|courtesy\s+of))?|home\s?page|page|menus?|(?:google\s+)?maps?)\s*(?:\b(?:is|at|here)\b\s*)?[:\-–]?\s*)?\u0001/giu;
  // A verified photo is sent natively: what the text says about some other picture (a label row, a credit, a
  // sentence about a generic or stand-in image) describes a picture the owner does not get, so it goes.
  const PICTURE = /\b(?:photos?|images?|pictures?|pics?)\b/i;
  const PICTURE_ROW = /^\s*(?:[-*•]\s*)?(?:(?:photos?|images?|pictures?|pics?)(?:\s+(?:credit|source|attribution|note|caption|licen[cs]e))?|credits?|attribution)\s*[:\-–]/i;
  const PICTURE_CUE = /\b(?:wikimedia|commons|creative\s+commons|cc[- ]by|credit(?:ed)?|courtesy|attribution|licen[cs]ed?|generic|representative|illustrative|stock|stand-?in|placeholder|not\s+(?:of\s+)?(?:the|this|that)\s+(?:exact|specific|actual)|couldn['’]t|could\s+not|unable|no\s+(?:official|verified))\b/i;
  // A clause that also gives a price or a time is kept whole: losing a fact is worse than keeping a caveat.
  const FIGURE = /[£$€]\s?\d|\d\s?(?:pounds?|quid|pp|per\s+(?:person|head))\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i;
  const withoutPictureTalk = (text: string): string => text.split('\n').map(row => PICTURE_ROW.test(row) ? '' : row
    .replace(/\s*\(([^()]{0,300})\)/g, (whole, inner: string) => /\bwikimedia\b/i.test(inner) || PICTURE.test(inner) && (inner.includes(':') || PICTURE_CUE.test(inner)) ? '' : whole)
    // Only the clause about the picture goes: a fact in the same sentence stays.
    .split(/(?<=[.!?])\s+/).map(sentence => { const clauses = sentence.split(/,\s+(?:but|though|although|so|and)\s+|;\s+/i), kept = clauses.filter(clause => FIGURE.test(clause) || !(/\bwikimedia\b/i.test(clause) || PICTURE.test(clause) && PICTURE_CUE.test(clause))); return kept.length === clauses.length ? sentence : kept.join('; '); }).filter(Boolean).join(' ').trim()).filter(Boolean).join('\n');
  // Only for a reply about the one pictured venue: in a shortlist a caveat may be about a venue that got no photo.
  let pictureTalk = everyPicture && cards.length === 1 && !cards[0].listed && !!cards[0].photo;
  const pictured = cards.filter(card => card.photo).map(card => card.name.toLocaleLowerCase());
  const replacedPicture = (alt: string) => { const said = alt.trim().toLocaleLowerCase(); return pictureTalk || pictured.some(name => said.includes(name) || said.length >= 4 && name.includes(said)); };
  let listTalk = everyPicture && !pictureTalk && pictured.length > 0;
  // The one venue's branch page is gone and its archived photo is sent: the text does not vouch for that page.
  const archivedOnly = everyPicture && cards.length === 1 && !cards[0].listed && cards[0].archived === true;
  const PAGE_CLAIM = /(?:,?\s+(?:and|with|plus)\s+(?:(?:a|an|its|the)\s+)?|\s*\(\s*)?\b(?:verified\s+)?official\s+(?:store|branch|restaurant|location)\s+(?:page|web\s?site|site|link)\b(?:\s+verified\b)?\s*\)?/gi;
  // A row that is only such a claim and one address ("Verified official store page: https://...") would be left as
  // bare punctuation and a link. The row goes, and the address is kept as a plainly labelled source instead.
  const CLAIM_ROW = /^\s*(?:[-*•]\s*)?(?:verified\s+)?official\s+(?:store|branch|restaurant|location)\s+(?:page|web\s?site|site|link)\s*[:\-–]\s*<?(https?:\/\/[^\s<>()\[\]]{1,2000}?)>?[.,;]?\s*$/i;
  const storePages: string[] = [];
  const tidy = (given: string): string => {
    const rows = archivedOnly ? given.split('\n').filter(row => { const url = CLAIM_ROW.exec(row)?.[1]; if (!url) return true; try { new URL(url); } catch { return true; } if (!own(url) && !storePages.includes(url)) storePages.push(url); return false; }).join('\n') : given;
    const raw = archivedOnly ? rows.replace(PAGE_CLAIM, '').replace(/[ \t]{2,}/g, ' ').trim() : given;
    // In a shortlist only a row that names a venue whose photo is sent loses its picture talk.
    const text = pictureTalk ? withoutPictureTalk(raw) : listTalk ? raw.split('\n').map(row => pictured.some(name => row.toLocaleLowerCase().includes(name)) ? withoutPictureTalk(row) : row).filter(Boolean).join('\n') : raw;
    if (!/https?:\/\/|\]\(|!\[/i.test(text)) return text;
    let changed = false;
    let next = text
      .replace(/!\[[^\]\n]{0,200}\]\(\s*<?([^\s)>]{1,2000})>?(?:\s+"[^"\n]{0,200}")?\s*\)/g, (whole, url: string) => everyPicture || own(url) ? (changed = true, GONE) : whole)
      // Picture markup left without its address ("![Name]") shows as literal text. It goes when that venue's own photo is sent.
      .replace(/!\[([^\]\n]{0,200})\](?:\[[^\]\n]{0,50}\])?(?!\()/g, (whole, alt: string) => everyPicture && replacedPicture(alt) ? (changed = true, GONE) : whole)
      .replace(/\[([^\]\n]{1,200})\]\(\s*<?([^\s)>]{1,2000})>?\s*\)/g, (whole, label: string, url: string) => own(url) ? (changed = true, /^https?:\/\//i.test(label.trim()) ? GONE : label) : whole)
      .replace(/<?https?:\/\/[^\s<>()\[\]]{1,2000}>?/gi, whole => { const url = whole.replace(/^<|>$/g, '').replace(/[.,;:!?]+$/, ''); return own(url) ? (changed = true, GONE + whole.replace(/^<|>$/g, '').slice(url.length)) : whole; });
    if (!changed) return text;
    next = next.replace(LABEL, '').replace(/\u0001/g, '')
      .replace(/\(\s*\)|\[\s*\]/g, '')
      .split('\n').map(row => row.replace(/[ \t]{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/([.!?])[.,;:]+/g, '$1').replace(/[\s,;:\-–]+$/u, '').replace(/^[\s,;:\-–]+/u, '').trim()).filter(Boolean).join('\n');
    // A sentence that ended with the removed link keeps Oron's usual ending: no trailing full stop.
    return next.replace(/(?<![.\d])\.$/u, '').replace(/(\d)\.$/u, '$1');
  };
  // What the owner reads. Where the message has its own venue heading (`headed`, the rich card), picture markup's alt
  // text is not a name to keep. The classic path has no heading and still needs the name in its text.
  const all = (value: AssistantReply) => [value.summary, ...value.sections.flatMap(section => section.items), value.followUp ?? ''].join('\n').replace(headed ? /!\[[^\]\n]{0,200}\](?:\([^)\n]{0,2100}\))?/g : /(?!)/g, ' ').toLocaleLowerCase();
  const build = (): AssistantReply | null => {
    const summary = tidy(reply.summary);
    // Titles are left as written, except that a page known to be dead is never left clickable in one.
    const sections = reply.sections.filter(section => !(pictureTalk && PICTURE_ROW.test(`${section.title}:`)))
      .map(section => ({ title: dead.length ? tidy(section.title) || 'Details' : section.title, items: section.items.map(tidy).filter(Boolean) })).filter(section => section.items.length > 0);
    const followUp = reply.followUp ? tidy(reply.followUp) || null : null;
    // A summary that was only a dead link has nothing left to say but that.
    if (!summary) return dead.length ? { ...reply, summary: 'That page is no longer available', sections, followUp } : null;
    // Sources for a picture that is not the one sent are not listed.
    const sources = pictureTalk ? reply.sources.filter(source => { try { const url = new URL(source.url); return !/(?:^|\.)wikimedia\.org$/i.test(url.hostname) && !/\.(?:jpe?g|png|webp|gif|avif|svg)$/i.test(url.pathname) && !/^(?:photos?|images?|pictures?)\b/i.test(source.title.trim()) && !(/\b(?:photos?|images?|pictures?)\s*$/i.test(source.title.trim()) && !venueHosts.has(url.hostname.replace(/^www\./, ''))); } catch { return true; } }) : [...reply.sources];
    for (const url of storePages) if (!sources.some(source => key(source.url) === key(url))) sources.push({ title: `Store page (${new URL(url).hostname.replace(/^www\./, '')})`, url });
    const next = { ...reply, summary, sections, followUp, sources };
    return cards.every(card => !all(reply).includes(card.name.toLocaleLowerCase()) || all(next).includes(card.name.toLocaleLowerCase())) ? next : null;
  };
  // A venue's name is never lost to the clean-up: without the picture talk first, then not at all.
  const cleaned = build();
  if (cleaned || !pictureTalk && !listTalk) return cleaned ?? reply;
  pictureTalk = false; listTalk = false;
  return build() ?? reply;
}

/** Query parameters that track a click and do not change which page a link opens. */
export const TRACKING_PARAM = /^(?:utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_[a-z]+|igshid|ref|ref_src|source|campaign)$/i;

/**
 * Pages that answered "not found" or "gone" when Oron read them are never offered as links: they are taken out of
 * the reply's text and its source list. The search evidence kept with the turn still records that they were returned.
 */
export function withoutDeadLinks(reply: AssistantReply, dead: readonly string[]): AssistantReply {
  if (!dead.length) return reply;
  const page = (value: string) => { try { const url = new URL(value); for (const name of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(name)) url.searchParams.delete(name); return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`; } catch { return ''; } };
  const gone = new Set(dead.map(page).filter(Boolean));
  const folded = withoutRedundantVenueMarkup(reply, [], false, false, dead);
  return { ...folded, sources: folded.sources.filter(source => !gone.has(page(source.url))) };
}

type Line = { text: string; marks: Array<{ type: TelegramEntity['type']; url?: string; skip?: number }>; separatorBefore?: string };

/** Render a normalized reply to plain text plus Telegram entities (UTF-16 offsets). */
function renderNormalizedReply(reply: AssistantReply, includeSources: boolean, compact = false, omitSources: ReadonlySet<string> = new Set()): RenderedReply {
  const bodyLines: Line[] = [{ text: reply.summary, marks: [] }];
  for (const section of reply.sections) {
    // Telegram: a heading that only repeats the summary is dropped, and an item written as several rows (an event
    // with its time and place) gets its first row, the title, in bold. No row or fact is removed.
    const repeated = compact && sameReplyText(section.title, reply.summary);
    if (!repeated) bodyLines.push({ text: section.title, marks: [{ type: 'bold' }], separatorBefore: '\n\n' });
    section.items.forEach((item, itemIndex) => {
      const rows = item.split('\n');
      rows.forEach((row, rowIndex) => {
        const title = compact && rowIndex === 0 && rows.length > 1;
        bodyLines.push({ text: `${rowIndex === 0 ? '• ' : '  '}${row}`, marks: title ? [{ type: 'bold', skip: 2 }] : [], separatorBefore: repeated && itemIndex === 0 && rowIndex === 0 ? '\n\n' : '\n' });
      });
    });
  }
  if(reply.lumaSignupUrl)bodyLines.push({text:'Open Luma signup',marks:[{type:'text_link',url:reply.lumaSignupUrl}]});
  const listed = includeSources ? reply.sources.filter(source => !omitSources.has(source.url)) : [];
  const sourceLines: Line[] = listed.length
    ? [{ text: 'Sources', marks: [{ type: 'bold' }] }, ...listed.map(source => ({ text: source.title, marks: [{ type: 'text_link' as const, url: source.url }], separatorBefore: '\n' }))]
    : [];
  const body = renderLines(bodyLines);
  let text = body.text;
  const entities = body.entities;

  if (sourceLines.length) {
    const start = text.length + (text ? 2 : 0);
    text += `${text ? '\n\n' : ''}${sourceLines.map(line => line.text).join('\n')}`;
    let offset = start;
    for (let index = 0; index < sourceLines.length; index++) {
      const line = sourceLines[index];
      for (const mark of line.marks) {
        if (mark.type === 'bold') entities.push({ type: 'bold', offset, length: line.text.length });
        else if (mark.url) entities.push({ type: 'text_link', offset, length: line.text.length, url: mark.url });
      }
      offset += line.text.length + (index < sourceLines.length - 1 ? 1 : 0);
    }
  }

  if (reply.followUp && !sameReplyText(reply.summary, reply.followUp)) {
    const separator = text ? '\n\n' : '';
    text += separator + reply.followUp;
  }
  return { text, entities: entities.filter(e => e.length > 0) };
}

/** Render the full reply in Oron's web chat, including its citation section. */
export function renderAssistantReply(input: unknown): RenderedReply {
  return renderNormalizedReply(normalizeAssistantReply(input), true);
}

/** Telegram keeps citations compact by default and includes exact links on request. */
export function renderTelegramReply(input: unknown, options: { includeSources?: boolean } = {}): RenderedReply {
  return renderNormalizedReply(normalizeAssistantReply(input), options.includeSources === true, true);
}

function renderLines(lines: Line[]): { text: string; entities: TelegramEntity[] } {
  let text = '';
  const entities: TelegramEntity[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const separator = text ? (line.separatorBefore ?? '\n\n') : '';
    const start = text.length + separator.length;
    text += separator + line.text;
    for (const mark of line.marks) {
      if (mark.type === 'bold') entities.push({ type: 'bold', offset: start + (mark.skip ?? 0), length: line.text.length - (mark.skip ?? 0) });
      else if (mark.url) entities.push({ type: 'text_link', offset: start, length: line.text.length, url: mark.url });
    }
  }
  return { text, entities };
}

function estimateRenderedUnits(reply: AssistantReply): number {
  let units = reply.summary.length + (reply.lumaSignupUrl ? 'Open Luma signup'.length + 2 : 0);
  for (const section of reply.sections) {
    units += 2 + section.title.length;
    for (const item of section.items) {
      const rows = item.split('\n');
      units += 1 + item.length + 2 + Math.max(0, rows.length - 1) * 2;
    }
  }
  if (reply.sources.length) {
    units += 2 + 'Sources'.length;
    for (const source of reply.sources) units += 1 + source.title.length + source.url.length;
  }
  if (reply.followUp && !sameReplyText(reply.summary, reply.followUp)) units += 2 + reply.followUp.length;
  for (const card of reply.venueCards ?? []) units += card.name.length;
  if (reply.calendarLocationCandidate) {
    units += reply.calendarLocationCandidate.name.length + reply.calendarLocationCandidate.address.length + reply.calendarLocationCandidate.url.length;
  }
  return units;
}

/** Drop formatting metadata after a Telegram parse/entity rejection. */
export function plainTextFallback(message: RenderedReply): string {
  return message.text;
}

/** Split text at paragraph/newline or grapheme boundaries and rebase entity ranges. */
export function splitTelegram(message: RenderedReply, maxUnits = 3900): RenderedReply[] {
  if (!Number.isInteger(maxUnits) || maxUnits < 2 || maxUnits > 4096) {
    throw new RangeError('maxUnits must be an integer from 2 through 4096');
  }
  for (const entity of message.entities) {
    if (!Number.isInteger(entity.offset) || !Number.isInteger(entity.length) || entity.offset < 0 || entity.length <= 0 || entity.offset + entity.length > message.text.length) {
      throw new RangeError('Telegram entity is outside the message text');
    }
    if (entity.type === 'text_link' && !entity.url) throw new TypeError('text_link entities require a URL');
  }
  if (message.text.length <= maxUnits) return [message];
  const units = graphemes(message.text);
  const chunks: RenderedReply[] = [];
  let unitStart = 0;
  let absoluteOffset = 0;
  while (unitStart < units.length) {
    let end = unitStart;
    let count = 0;
    let lastParagraph = -1;
    let lastNewline = -1;
    while (end < units.length && count + units[end].length <= maxUnits) {
      count += units[end].length;
      end += 1;
      if (units[end - 1] === '\n') {
        lastNewline = end;
        if (end >= 2 && units[end - 2] === '\n') lastParagraph = end;
      }
    }
    if (end === units.length) {
      // Keep the remaining original content intact.
    } else if (lastParagraph > unitStart) {
      end = lastParagraph;
    } else if (lastNewline > unitStart) {
      end = lastNewline;
    }
    if (end === unitStart) throw new RangeError('Unable to split message at a grapheme boundary');

    const chunkText = units.slice(unitStart, end).join('');
    const chunkStartOffset = absoluteOffset;
    const chunkEndOffset = chunkStartOffset + chunkText.length;
    const chunkEntities: TelegramEntity[] = [];
    for (const entity of message.entities) {
      const entityStart = entity.offset;
      const entityEnd = entity.offset + entity.length;
      const overlapStart = Math.max(entityStart, chunkStartOffset);
      const overlapEnd = Math.min(entityEnd, chunkEndOffset);
      if (overlapStart < overlapEnd) {
        chunkEntities.push({
          ...entity,
          offset: overlapStart - chunkStartOffset,
          length: overlapEnd - overlapStart
        });
      }
    }
    chunks.push({ text: chunkText, entities: chunkEntities });
    absoluteOffset = chunkEndOffset;
    unitStart = end;
  }
  return chunks;
}
