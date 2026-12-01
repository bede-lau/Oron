import type { ActionPayload, ActionProviderReceipt } from './action-types';

type DirectActionContract = {
  kind: ActionPayload['kind'];
  provider: ActionProviderReceipt['provider'];
  nameField: 'title' | 'subject';
  argument: string;
  role: string;
  finish: string;
  ownerVerb: string;
  pastVerb: string;
  draft: string;
  missing: string;
  duplicate: string;
  link: string;
  verified: string;
  sourceLabel: string;
  service: string;
};

/** These conditions refer to the effect of the exact reviewed provider action. */
export const directActionCompletions = {
  'calendar-event': {
    kind: 'calendar', provider: 'calendar', nameField: 'title', argument: 'calendarEventTitle',
    role: String.raw`calendar\s+(?:event|draft)`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?(?:added|created)(?:\s+(?:to|on)\s+(?:my|the)\s+(?:Google\s+)?calendar)?`,
    ownerVerb: 'add|create', pastVerb: 'added|created',
    draft: 'Calendar draft', missing: 'I couldn’t find that reviewed Calendar event in this chat',
    duplicate: 'I found more than one Calendar draft with that title',
    link: 'I’ll mark it done once I’ve verified it was added to your calendar',
    verified: 'Done. I verified it was added to your calendar', sourceLabel: 'Calendar event', service: 'Calendar',
  },
  'gmail-send': {
    kind: 'email', provider: 'gmail', nameField: 'subject', argument: 'emailSubject',
    role: String.raw`(?:gmail\s+(?:email|draft)|(?:gmail\s+)?email(?:\s+draft)?)(?:\s+with\s+(?:the\s+)?subject)?`,
    finish: String.raw`(?:verified\s+as\s+|actually\s+)?sent(?:\s+(?:from|via|in)\s+gmail)?`,
    ownerVerb: 'send', pastVerb: 'sent',
    draft: 'email draft', missing: 'I couldn’t find that reviewed email in this chat',
    duplicate: 'I found more than one email draft with that subject',
    link: 'I’ll mark it done once Gmail confirms the send',
    verified: 'Done. Gmail confirms it was sent', sourceLabel: 'Sent email', service: 'Gmail',
  },
} as const satisfies Record<string, DirectActionContract>;

export type DirectActionTarget = keyof typeof directActionCompletions;
export const directActionTargets = Object.keys(directActionCompletions) as DirectActionTarget[];
export const directCompletionKinds: ReadonlySet<ActionPayload['kind']> = new Set(directActionTargets.map(target => directActionCompletions[target].kind));

export function isDirectActionTarget(value: unknown): value is DirectActionTarget {
  return typeof value === 'string' && Object.hasOwn(directActionCompletions, value);
}
