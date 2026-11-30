import { redactCredentials } from './credential-guard';
import { isDiningLookup, diningIntentOf } from './dining';
import { validTimeZone } from './schedule-time';
import { db, keyGet } from './store';
import { formBindingKey, isFormRequest } from './telegram-forms';
import { diningKey, diningWorkflowKey } from './telegram-dining';
import { isWhatsAppAdvisoryLookupCandidate, isWhatsAppMeetingBookingCandidate } from './telegram-natural-language';
import { routeUserTurn, type TelegramTaskTool } from './turn-router';

type OwnerText = { text: string; replyTo: number; chatId: string; userId: string; timeZone: unknown; forwarded: boolean };
type Decision = { tool: TelegramTaskTool } | { notice: string };

function binding(raw: string | null): Record<string, unknown> | null {
  try {
    const value: unknown = raw && JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
const samePair = (value: Record<string, unknown> | null, input: OwnerText) =>
  value?.chatId === input.chatId && value.userId === input.userId;

/** Read only prompt metadata. The selected handler owns all claims and provider work. */
async function replyTools(owner: string, input: OwnerText): Promise<TelegramTaskTool[]> {
  if (!Number.isSafeInteger(input.replyTo) || input.replyTo <= 0) return [];
  const [form, dining, goal, whatsapp] = await Promise.all([
    keyGet(formBindingKey(owner, input.replyTo)),
    keyGet(diningKey(owner, input.replyTo)),
    keyGet(`goal-checkin:${owner}:${input.replyTo}`),
    db().prepare(`SELECT kind FROM records WHERE owner=?
      AND kind IN ('whatsapp-owner-source-followup','whatsapp-meeting-followup')
      AND json_extract(data,'$.chatId')=? AND json_extract(data,'$.userId')=?
      AND json_extract(data,'$.promptMessageId')=? AND json_extract(data,'$.expiresAt')>?
      AND json_extract(data,'$.status') IN ('pending','processing') LIMIT 2`)
      .bind(owner, input.chatId, input.userId, input.replyTo, Date.now()).all<{kind: string}>(),
  ]);
  const tools: TelegramTaskTool[] = [];
  if (samePair(binding(form), input)) tools.push('continue_form_review');
  if (samePair(binding(goal), input)) tools.push('record_goal_checkin');
  const diningRun = binding(dining)?.workflow;
  if (typeof diningRun === 'string' && samePair(binding(await keyGet(diningWorkflowKey(owner, diningRun))), input)) {
    tools.push('continue_dining_lookup');
  }
  for (const {kind} of whatsapp.results ?? []) {
    tools.push(kind === 'whatsapp-owner-source-followup' ? 'supply_whatsapp_source' : 'continue_whatsapp_meeting');
  }
  return tools;
}

export async function routeOwnerTelegramTask(owner: string, input: OwnerText): Promise<Decision | null> {
  const text = input.text.trim();
  if (!text || text.startsWith('/')) return null;
  const pending = await replyTools(owner, input);
  const registered = input.forwarded ? pending.filter(tool => tool === 'supply_whatsapp_source') : pending;
  if (!input.forwarded) {
    if (isFormRequest(text)) registered.push('start_form_review');
    if (isDiningLookup(diningIntentOf(text))) registered.push('start_dining_lookup');
    if (isWhatsAppMeetingBookingCandidate(text)) registered.push('prepare_whatsapp_meeting');
    if (isWhatsAppAdvisoryLookupCandidate(text)) registered.push('look_up_whatsapp_invitation');
  }
  if (!registered.length) return null;
  try {
    const choice = await routeUserTurn({
      message: redactCredentials(text), priorTurns: [], attachments: [], selectedSources: false,
      webAllowed: false, timeZone: validTimeZone(input.timeZone) ? input.timeZone : 'Europe/London',
      telegramTasks: [...new Set(registered)],
    });
    const {tool, arguments: args} = choice;
    if (tool === 'clarify_request' || tool === 'reply_directly') {
      const message = tool === 'clarify_request' ? args.question : args.reply;
      if (typeof message === 'string' && message.trim()) return { notice: message.trim().slice(0, 500) };
    }
    const selected = registered.find(candidate => candidate === tool);
    if (selected && Object.keys(args).length === 0) return { tool: selected };
  } catch { /* No task or claim on an invalid or failed model response. */ }
  return { notice: 'I couldn’t tell which step you want. Try again or tell me what to check' };
}
