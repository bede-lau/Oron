import {sameReplyText,type AssistantReply} from './format';

/**
 * Keeps a conversational final line natural without changing its meaning or markup.
 * Only a single, standalone sentence period at the very end is removed.
 */
export function withoutTerminalPeriod(value: string): string {
  if (!value.endsWith('.') || value.endsWith('..')) return value;
  return value.slice(0, -1);
}

/**
 * Keep the final conversational segment natural without changing earlier sentences
 * or source metadata. This follows the same ordering as the reply renderers.
 */
export function withoutRenderedTerminalPeriod(reply: AssistantReply): AssistantReply {
  if (reply.followUp && !sameReplyText(reply.summary, reply.followUp)) {
    return {...reply,followUp:withoutTerminalPeriod(reply.followUp)};
  }
  const lastSection=reply.sections.at(-1);
  if (lastSection?.items.length) {
    return {...reply,sections:[...reply.sections.slice(0,-1),{...lastSection,items:[...lastSection.items.slice(0,-1),withoutTerminalPeriod(lastSection.items.at(-1)!)]}]};
  }
  const summary=withoutTerminalPeriod(reply.summary);
  // Keep an already-duplicate follow-up hidden after trimming the summary.
  return {...reply,summary,...(reply.followUp&&summary!==reply.summary?{followUp:summary}:{})};
}
