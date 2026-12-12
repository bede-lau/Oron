import { readBoundedResponseBytes } from './bounded-response-bytes';

export const INVALID_FEED_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
export const XML_SPACE = /^[\t\n\r ]*$/;
export const XML_CLOSE_TAG = /^\/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*$/u;
export const XML_OPEN_TAG = /^([A-Za-z_:][A-Za-z0-9_.:-]*)([\s\S]*?)\s*(\/?)$/u;

type FeedTextErrors = { size: string; empty: string; encoding: string };

/** Read the complete body within its byte budget and reject invalid UTF-8. */
export async function readFeedUtf8(response: Response, limit: number, errors: FeedTextErrors): Promise<string> {
  const bytes = await readBoundedResponseBytes(response, limit, errors);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(errors.encoding);
  }
}

type XmlTextErrors = { text: string; reference: string };
const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeFeedXmlText(value: string, errors: XmlTextErrors): string {
  if (INVALID_FEED_TEXT.test(value) || /&(?!amp;|lt;|gt;|quot;|apos;|#\d{1,7};|#x[0-9a-fA-F]{1,6};)/u.test(value)) {
    throw new Error(errors.text);
  }
  return value.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/gu, (_match, entity: string) => {
    if (Object.hasOwn(XML_ENTITIES, entity)) return XML_ENTITIES[entity];
    const point = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    if (!Number.isInteger(point) || (point < 0x20 && ![9, 10, 13].includes(point)) || point > 0x10ffff
      || (point >= 0xd800 && point <= 0xdfff) || point === 0xfffe || point === 0xffff) {
      throw new Error(errors.reference);
    }
    return String.fromCodePoint(point);
  });
}

export function endOfFeedXmlTag(input: string, start: number, malformed: string): number {
  let quote = '';
  for (let end = start + 1; end < input.length; end++) {
    const character = input[end];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return end;
    } else if (character === '<') {
      break;
    }
  }
  throw new Error(malformed);
}

export function readFeedXmlAttributes(raw: string, errors: XmlTextErrors & { attribute: string }): Record<string, string> {
  const attributes: Record<string, string> = {};
  let remaining = raw;
  while (remaining.trim()) {
    const attribute = /^\s+([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(["'])([^<>]*?)\2/u.exec(remaining);
    if (!attribute || Object.hasOwn(attributes, attribute[1])) throw new Error(errors.attribute);
    attributes[attribute[1]] = decodeFeedXmlText(attribute[3], errors);
    remaining = remaining.slice(attribute[0].length);
  }
  return attributes;
}

export type XmlNode = {
  name: string;
  attributes: Record<string, string>;
  text: string;
  contentText: string;
  children: XmlNode[];
};

export const feedXmlLimits = {
  govuk: { bytes: 250_000, nodes: 2000, depth: 16 },
  publisher: { bytes: 300_000, nodes: 5000, depth: 24 },
} as const;

const declarations = {
  govuk: /^<\?xml\s+version=(['"])1\.0\1(?:\s+encoding=(['"])UTF-8\2)?\s*\?>$/i,
  publisher: /^<\?xml\s+version=(['"])1\.0\1(?:\s+encoding=(['"])UTF-8\2)?(?:\s+standalone=(['"])(?:yes|no)\3)?\s*\?>$/iu,
};

/** Bounded feed reader. Each caller retains its XML dialect and diagnostic order. */
export function parseFeedXml(input: string, profile: keyof typeof feedXmlLimits): XmlNode {
  const govuk = profile === 'govuk';
  const label = govuk ? 'The GOV.UK feed' : 'The publisher feed';
  const error = (message: string) => new Error(`${label} ${message}.`);
  const { bytes, nodes, depth } = feedXmlLimits[profile];
  if (input.length > bytes || INVALID_FEED_TEXT.test(input) || /<!DOCTYPE|<!ENTITY/iu.test(input)) {
    throw error('contains unsupported XML');
  }
  const xmlErrors = {
    text: `${label} contains invalid ${govuk ? '' : 'XML '}text.`,
    reference: govuk ? `${label} contains invalid character references.` : `${label} contains an invalid character reference.`,
    attribute: `${label} has malformed ${govuk ? '' : 'XML '}attributes.`,
  };
  const malformed = `${label} is malformed.`;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let cursor = 0;
  let nodeCount = 0;
  const append = (text: string) => {
    stack[stack.length - 1].text += text;
    if (!govuk) for (const parent of stack) parent.contentText += text;
  };

  while (cursor < input.length) {
    const nextTag = input.indexOf('<', cursor);
    const textEnd = nextTag < 0 ? input.length : nextTag;
    const rawText = input.slice(cursor, textEnd);
    if (rawText.includes(']]>')) throw new Error(malformed);
    if (stack.length) {
      // The document-wide check already ruled out invalid raw characters.
      if (rawText) append(rawText.includes('&') ? decodeFeedXmlText(rawText, xmlErrors) : rawText);
    } else if (!XML_SPACE.test(rawText.replace(/^\ufeff/u, ''))) throw error('has text outside its root');
    cursor = textEnd;
    if (nextTag < 0) break;

    if (!root && !stack.length && cursor <= 1 && input.startsWith('<?xml', cursor)) {
      const end = input.indexOf('?>', cursor + 5);
      if (end < 0) throw govuk ? new Error(malformed) : error('has a malformed XML declaration');
      if (!declarations[profile].test(input.slice(cursor, end + 2))) throw error('uses an unsupported XML declaration');
      cursor = end + 2;
      continue;
    }
    if (input.startsWith('<!--', cursor)) {
      const end = input.indexOf('-->', cursor + 4);
      if (end < 0 || input.slice(cursor + 4, end).includes('--')) throw error(govuk ? 'contains a malformed comment' : 'has a malformed comment');
      cursor = end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', cursor)) {
      if (!stack.length) throw error('has data outside its root');
      const end = input.indexOf(']]>', cursor + 9);
      if (end < 0) throw error(govuk ? 'contains malformed CDATA' : 'has malformed CDATA');
      append(input.slice(cursor + 9, end));
      cursor = end + 3;
      continue;
    }
    if (input.startsWith('<!', cursor) || input.startsWith('<?', cursor)) throw error(govuk ? 'contains unsupported XML' : 'contains unsupported XML declarations');

    const end = endOfFeedXmlTag(input, cursor, malformed);
    const tag = input.slice(cursor + 1, end);
    cursor = end + 1;
    const close = XML_CLOSE_TAG.exec(tag);
    if (close) {
      if (stack[stack.length - 1]?.name !== close[1]) throw error(govuk ? 'has mismatched tags' : 'has mismatched XML tags');
      stack.pop();
      continue;
    }
    const open = XML_OPEN_TAG.exec(tag);
    if (!open || ++nodeCount > nodes || stack.length >= depth) throw error('is malformed or too complex');
    const [, name, rawAttributes, selfClosing] = open;
    const attributes = readFeedXmlAttributes(rawAttributes, xmlErrors);
    if (govuk && (name.includes(':') || root && Object.hasOwn(attributes, 'xmlns'))) throw error('uses unsupported namespaces');
    const node: XmlNode = { name, attributes, text: '', contentText: '', children: [] };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else {
      if (root) throw error(govuk ? 'has multiple roots' : 'has multiple XML roots');
      root = node;
    }
    if (!selfClosing) stack.push(node);
  }
  if (!root || stack.length || govuk && (root.name !== 'feed' || root.attributes.xmlns !== 'http://www.w3.org/2005/Atom')) {
    throw error(govuk ? 'is incomplete or not an Atom feed' : 'is incomplete');
  }
  return root;
}
