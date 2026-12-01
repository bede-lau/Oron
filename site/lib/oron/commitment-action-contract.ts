import { actionReviewUrl } from './action-review-link';
import { notionBlockUrl } from './notion-action-link';
import type { ActionPayload, ActionProviderReceipt, ActionRecord } from './action-types';
import type { commitmentObservers } from './commitment-action-observers';

type ReviewedName = {
  path: string;
  read: (action: ActionRecord) => string | undefined;
  startsWith?: true;
};

const reviewedNames = {
  title: { path: '$.payload.title', read: (action: ActionRecord) => 'title' in action.payload ? action.payload.title : undefined },
  subject: { path: '$.payload.subject', read: (action: ActionRecord) => 'subject' in action.payload ? action.payload.subject : undefined },
  pageTitle: { path: '$.target.title', read: (action: ActionRecord) => action.target?.type === 'page' ? action.target.title : undefined },
  noteStart: { path: '$.payload.text', read: (action: ActionRecord) => action.payload.kind === 'notion' ? action.payload.text : undefined, startsWith: true },
} satisfies Record<string, ReviewedName>;

type DirectActionContract = {
  kind: ActionPayload['kind'];
  provider: ActionProviderReceipt['provider'];
  name: ReviewedName;
  argument: string;
  role: string;
  finish: string;
  ownerVerb: string;
  pastVerb: string;
  observationVerb?: string;
  observation?: keyof typeof commitmentObservers;
  watchingFor?: string;
  awaiting?: string;
  draft: string;
  missing: string;
  duplicate: string;
  link: string;
  verified: string;
  sourceLabel: string;
  verifyReceipt?: (action: ActionRecord, receipt: ActionProviderReceipt) => boolean;
  receiptSource?: (action: ActionRecord) => string | undefined;
  service: string;
};

const notionAppend = {
  kind: 'notion', provider: 'notion',
  finish: String.raw`(?:verified\s+as\s+)?(?:appended|added|saved)`,
  ownerVerb: 'append|add|save', pastVerb: 'appended|added|saved',
  draft: 'Notion note', link: 'I’ll mark it done once I’ve verified the note on that Notion page',
  verified: 'Done. I verified the note in Notion', sourceLabel: 'Appended Notion note', service: 'Notion',
  verifyReceipt: (action, receipt) => action.payload.kind === 'notion'
    && receipt.url === notionBlockUrl(action.payload.pageId, receipt.externalId),
} satisfies Omit<DirectActionContract, 'name' | 'argument' | 'role' | 'missing' | 'duplicate'>;

/** These conditions refer to the effect of the exact reviewed provider action. */
export const directActionCompletions = {
  'calendar-event': {
    kind: 'calendar', provider: 'calendar', name: reviewedNames.title, argument: 'calendarEventTitle',
    role: String.raw`calendar\s+(?:event|draft)`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?(?:added|created)(?:\s+(?:to|on)\s+(?:my|the)\s+(?:Google\s+)?calendar)?`,
    ownerVerb: 'add|create', pastVerb: 'added|created',
    draft: 'Calendar draft', missing: 'I couldn’t find that reviewed Calendar event in this chat',
    duplicate: 'I found more than one Calendar draft with that title',
    link: 'I’ll mark it done once I’ve verified it was added to your calendar',
    verified: 'Done. I verified it was added to your calendar', sourceLabel: 'Calendar event', service: 'Calendar',
  },
  'calendar-update': {
    kind: 'calendar-update', provider: 'calendar', name: reviewedNames.title, argument: 'calendarUpdateTitle',
    role: String.raw`calendar\s+(?:event|update\s+(?:for|to))`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?(?:updated|moved|rescheduled)(?:\s+(?:in|on)\s+(?:my|the)\s+(?:Google\s+)?calendar)?`,
    ownerVerb: 'update|move|reschedule', pastVerb: 'updated|moved|rescheduled',
    draft: 'Calendar update', missing: 'I couldn’t find that reviewed Calendar update in this chat',
    duplicate: 'I found more than one Calendar update for that title',
    link: 'I’ll mark it done once I’ve verified the Calendar update',
    verified: 'Done. I verified the update in Calendar', sourceLabel: 'Updated Calendar event', service: 'Calendar',
    verifyReceipt: (action, receipt) => action.payload.kind === 'calendar-update' && receipt.externalId === action.payload.eventId,
  },
  'calendar-cancel': {
    kind: 'calendar-cancel', provider: 'calendar', name: reviewedNames.title, argument: 'calendarCancellationTitle',
    role: String.raw`calendar\s+(?:event|cancell?ation\s+(?:for|of))`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?(?:cancelled|canceled|removed)(?:\s+from\s+(?:my|the)\s+(?:Google\s+)?calendar)?`,
    ownerVerb: 'cancel|remove', pastVerb: 'cancelled|canceled|removed',
    draft: 'Calendar cancellation', missing: 'I couldn’t find that reviewed Calendar cancellation in this chat',
    duplicate: 'I found more than one Calendar cancellation for that title',
    link: 'I’ll mark it done once I’ve verified the cancellation',
    verified: 'Done. I verified the cancellation in Calendar', sourceLabel: 'Verified cancellation receipt', service: 'Calendar',
    verifyReceipt: (action, receipt) => action.payload.kind === 'calendar-cancel' && receipt.externalId === action.payload.eventId,
    receiptSource: action => actionReviewUrl(action.id) || undefined,
  },
  'gmail-send': {
    kind: 'email', provider: 'gmail', name: reviewedNames.subject, argument: 'emailSubject',
    role: String.raw`(?:gmail\s+(?:email|draft)|(?:gmail\s+)?email(?:\s+draft)?)(?:\s+with\s+(?:the\s+)?subject)?`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?sent(?:\s+(?:from|via|in)\s+gmail)?`,
    ownerVerb: 'send', pastVerb: 'sent',
    draft: 'email draft', missing: 'I couldn’t find that reviewed email in this chat',
    duplicate: 'I found more than one email draft with that subject',
    link: 'I’ll mark it done once Gmail confirms the send',
    verified: 'Done. Gmail confirms it was sent', sourceLabel: 'Sent email', service: 'Gmail',
  },
  'gmail-reply': {
    kind: 'email', provider: 'gmail', name: reviewedNames.subject, argument: 'emailReplySubject',
    role: String.raw`(?:gmail\s+(?:email|draft)|(?:gmail\s+)?email(?:\s+draft)?)(?:\s+with\s+(?:the\s+)?subject)?`,
    finish: String.raw`(?:gets|receives|has)\s+a\s+reply(?:\s+from\s+(?:the\s+)?recipient)?`,
    ownerVerb: '', pastVerb: '',
    observationVerb: String.raw`(?:(?:(?:the\s+)?recipient|they)\s+repl(?:y|ies)\s+to|(?:i|we)\s+(?:get|receive)\s+a\s+reply\s+to)`,
    observation: 'gmail-thread-reply',
    watchingFor: 'a reply',
    draft: 'email draft', missing: 'I couldn’t find that reviewed email in this chat',
    duplicate: 'I found more than one email draft with that subject',
    link: 'I’ll mark it done once Gmail shows a reply from the recipient',
    awaiting: 'Still open. I haven’t verified a reply from the recipient yet',
    verified: 'Done. Gmail shows a reply from the recipient', sourceLabel: 'Gmail reply', service: 'Gmail',
  },
  'notion-append': {
    ...notionAppend,
    name: reviewedNames.pageTitle, argument: 'notionPageTitle',
    role: String.raw`(?:notion\s+note\s+(?:on|to)\s+(?:the\s+)?page|note\s+(?:on|to)\s+(?:the\s+)?notion\s+page)`,
    missing: 'I couldn’t find a reviewed note for that Notion page in this chat',
    duplicate: 'I found multiple reviews for that page. Quote the exact start of the note you mean',
  },
  'notion-append-by-text': {
    ...notionAppend,
    name: reviewedNames.noteStart, argument: 'notionNoteStart',
    role: String.raw`notion\s+note\s+(?:starting|beginning)\s+with`,
    missing: 'I couldn’t find a reviewed Notion note starting with that text',
    duplicate: 'More than one reviewed note starts like that. Quote a little more of the opening text',
  },
  'google-task-complete': {
    kind: 'task', provider: 'tasks', name: reviewedNames.title, argument: 'taskCompletionTitle',
    role: String.raw`(?:(?:google(?:\s+tasks)?\s+)?task)`,
    finish: String.raw`(?:(?:is|was|gets|has\s+been)\s+(?:marked\s+(?:as\s+)?)?|shows\s+as\s+)(?:complete(?:d)?|done)`,
    ownerVerb: '', pastVerb: '',
    observationVerb: String.raw`(?:i|we)\s+(?:complete|finish)`,
    observation: 'google-task-complete',
    watchingFor: 'task completion',
    draft: 'Google Task', missing: 'I couldn’t find that reviewed Google Task in this chat',
    duplicate: 'I found more than one reviewed Google Task with that title',
    link: 'I’ll mark it done once Google Tasks shows that task is complete',
    awaiting: 'Still open. Google Tasks hasn’t confirmed completion yet',
    verified: 'Done. I verified the task was completed in Google Tasks', sourceLabel: 'Completed Google Task', service: 'Google Tasks',
  },
} as const satisfies Record<string, DirectActionContract>;

export type DirectActionTarget = keyof typeof directActionCompletions;
export const directActionContract = (target: DirectActionTarget): DirectActionContract => directActionCompletions[target];
export const directActionTargets = Object.keys(directActionCompletions) as DirectActionTarget[];
export const directCompletionKinds: ReadonlySet<ActionPayload['kind']> = new Set(directActionTargets
  .map(directActionContract).filter(contract => !contract.observation).map(contract => contract.kind));

export function isDirectActionTarget(value: unknown): value is DirectActionTarget {
  return typeof value === 'string' && Object.hasOwn(directActionCompletions, value);
}
