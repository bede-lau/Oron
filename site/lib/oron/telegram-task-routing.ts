import { redactCredentials } from './credential-guard';
import { isDiningLookup, diningIntentOf } from './dining';
import { validTimeZone } from './schedule-time';
import { db, keyGet } from './store';
import { formBindingKey, isFormRequest } from './telegram-forms';
import { diningKey, diningWorkflowKey, recentDiningDetail } from './telegram-dining';
import { isWhatsAppAdvisoryLookupCandidate, isWhatsAppMeetingBookingCandidate, matchTelegramReviewCommand } from './telegram-natural-language';
import { routeUserTurn, type TelegramTaskTool } from './turn-router';

type OwnerText = { text: string; replyTo: number; chatId: string; userId: string; timeZone: unknown; forwarded: boolean; inboxEditAvailable?: boolean };
type Decision = { tool: TelegramTaskTool; diningPromptId?: number } | { notice: string } | { continueChat: true };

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

async function hasAdvisoryPrompt(owner: string, input: OwnerText): Promise<boolean> {
  const replyTo = Number.isSafeInteger(input.replyTo) && input.replyTo > 0 ? input.replyTo : null;
  const yesOrNo = /^(yes|no)[.! ]*$/i.test(input.text.trim());
  if (!replyTo && !yesOrNo) return false;
  const match = await db().prepare(`SELECT 1 FROM records WHERE owner=? AND kind='whatsapp-advisory'
    AND json_extract(data,'$.telegramChatId')=? AND json_extract(data,'$.telegramUserId')=?
    AND ((json_extract(data,'$.status')='await_time' AND json_extract(data,'$.timePromptMessageId')=?)
      OR (?=1 AND json_extract(data,'$.expiry')>? AND json_extract(data,'$.status')='offered'
        AND json_extract(data,'$.notification')='sent' AND (? IS NULL OR json_extract(data,'$.telegramMessageId')=?)))
    LIMIT 1`).bind(owner, input.chatId, input.userId, replyTo, Number(yesOrNo), Date.now(), replyTo, replyTo).first();
  return !!match;
}

export async function routeOwnerTelegramTask(owner: string, input: OwnerText): Promise<Decision | null> {
  const text = input.text.trim();
  if (!text) return null;
  let registered:TelegramTaskTool[];
  let dining:Awaited<ReturnType<typeof recentDiningDetail>>=null;
  let message=redactCredentials(text);
  if(text.startsWith('/')){
    if(input.forwarded)return null;
    if(matchTelegramReviewCommand(text)){
      registered=['reopen_action_review'];
      message='The owner used /review to reopen a draft in this linked Telegram chat.';
    }else if(text==='/start'){
      registered=['show_telegram_start'];
    }else if(/^\/form(?:@\w+)?(?:\s|[.!?]|$)/i.test(text)&&isFormRequest(text)){
      registered=['start_form_review'];
      message='The owner used /form to start a form review in this linked Telegram chat.';
    }else return null;
  }else{
    const [pending, advisory, recentDining] = await Promise.all([
      replyTools(owner, input),
      input.forwarded ? false : hasAdvisoryPrompt(owner, input),
      input.forwarded||Number.isSafeInteger(input.replyTo)&&input.replyTo>0 ? null
        : recentDiningDetail({keyGet},owner,input.chatId,input.userId,text),
    ]);
    dining=recentDining;
    registered = input.forwarded ? pending.filter(tool => tool === 'supply_whatsapp_source') : pending;
    if (!input.forwarded) {
      if (input.inboxEditAvailable) registered.push('edit_inbox_reply');
      if (advisory) registered.push('continue_whatsapp_advisory');
      if (isFormRequest(text)) registered.push('start_form_review');
      if (isDiningLookup(diningIntentOf(text))) registered.push('start_dining_lookup');
      if (dining) registered.push('continue_recent_dining_details');
      if (isWhatsAppMeetingBookingCandidate(text)) registered.push('prepare_whatsapp_meeting');
      if (isWhatsAppAdvisoryLookupCandidate(text)) registered.push('look_up_whatsapp_invitation');
    }
  }
  if (!registered.length) return null;
  if (!input.forwarded && !text.startsWith('/')) registered.push('continue_owner_conversation');
  try {
    const choice = await routeUserTurn({
      message, priorTurns: [], attachments: [], selectedSources: false,
      webAllowed: false, timeZone: validTimeZone(input.timeZone) ? input.timeZone : 'Europe/London',
      telegramTasks: [...new Set(registered)],
      ...(dining ? {recentDiningDetail:dining.field} : {}),
    });
    const {tool, arguments: args} = choice;
    if (tool === 'clarify_request' || tool === 'reply_directly') {
      const message = tool === 'clarify_request' ? args.question : args.reply;
      if (typeof message === 'string' && message.trim()) return { notice: message.trim().slice(0, 500) };
    }
    const selected = registered.find(candidate => candidate === tool);
    if (selected && Object.keys(args).length === 0) {
      if (selected === 'continue_owner_conversation') return {continueChat:true};
      if (selected === 'continue_recent_dining_details' && dining) return {tool:selected,diningPromptId:dining.messageId};
      return {tool:selected};
    }
  } catch { /* No task or claim on an invalid or failed model response. */ }
  return { notice: 'I couldn’t tell which step you want. Try again or tell me what to check' };
}
