import type { ActionPayload, ActionProviderReceipt } from './action-types';
import type { commitmentObservers } from './commitment-action-observers';

type DirectActionContract = {
  kind: ActionPayload['kind'];
  provider: ActionProviderReceipt['provider'];
  nameField: 'title' | 'subject';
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
  'gmail-reply': {
    kind: 'email', provider: 'gmail', nameField: 'subject', argument: 'emailReplySubject',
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
  'google-task-complete': {
    kind: 'task', provider: 'tasks', nameField: 'title', argument: 'taskCompletionTitle',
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
