import {accountabilityGoalInput, accountabilitySetupFromTurn, type AccountabilitySetupDraft} from './accountability-conversation';
import {confirmStudyGoal, reviewStudyGoal} from './student-study-goals';
import {studentDeliveryGuard, type StudentDeliveryBinding} from './student-telegram';
import type {StudentGrant} from './student-workspace';
import {db, keyGet, seal, unseal} from './store';

type Setup = {draft: AccountabilitySetupDraft; token: string | null; confirming: boolean};
type Cursor = {binding: string; update: number; expires: number; sealed: string | null};
const conflict = 'Another goal reply arrived first. Check the latest question before replying.';
const expired = 'That goal review has expired. Start a new setup if you still want the check-in.';

export async function studentGoalChat(grant: StudentGrant, binding: StudentDeliveryBinding,
  updateId: number, text: string): Promise<string | null> {
  if (!Number.isSafeInteger(updateId) || updateId < 0 || !text.trim() || text.length > 3000 || text.startsWith('/')) return null;
  const key = 'student-goal-chat:' + grant.scope;
  const context = JSON.stringify(['student-goal-chat',grant.scope,grant.generation,binding.version]);
  const raw = await keyGet(key);
  const previous: Cursor | null = raw ? JSON.parse(raw) : null;
  const sameChat = previous?.binding === binding.version;
  if (sameChat && previous.update >= updateId) return null;
  const now = Date.now();
  let setup: Setup | null = null;
  if (sameChat && previous.sealed && previous.expires > now) {
    setup = JSON.parse(await unseal(previous.sealed,context)) as Setup;
  }

  // Compare the exact saved cursor and the current private chat inside each database mutation.
  async function save(next: Setup | null, expected: string | null) {
    const guard = studentDeliveryGuard(grant,binding);
    const value = JSON.stringify({
      binding: binding.version, update: updateId, expires: next?.draft.expiresAt ?? now,
      sealed: next ? await seal(JSON.stringify(next),context) : null,
    } satisfies Cursor);
    const changed = await db().prepare(`INSERT INTO keys(key,value,updated_at)
      SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?${guard.sql}
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
      .bind(key,value,now,key,expected,...guard.bindings).run();
    return changed.meta.changes ? value : null;
  }

  const message = text.trim();
  if (!setup && /^(?:confirm|cancel) goal[.!]?$/i.test(message)) {
    if (sameChat && previous.sealed) await save(null,raw);
    return sameChat && previous.sealed ? expired : 'There is no pending goal to confirm or cancel.';
  }
  if (setup?.confirming && !/^confirm goal[.!]?$/i.test(message))
    return 'I’m checking the previous confirmation. Reply “confirm goal” to check its result.';
  const turn = accountabilitySetupFromTurn(message,setup ? {accountabilitySetup:setup.draft} : null,{delivery:'student-workspace'});
  if (!turn) {
    if (sameChat && previous.sealed && previous.expires <= now) await save(null,raw);
    return null;
  }

  if (turn.kind === 'confirm') {
    if (!setup?.token) return 'Finish the goal review first.';
    const claim = await save({...setup,confirming:true},raw);
    if (!claim) return conflict;
    const guard = studentDeliveryGuard(grant,binding);
    await confirmStudyGoal(grant,setup.token,Date.now(),{
      sql:guard.sql+' AND (SELECT value FROM keys WHERE key=?)=?',
      bindings:[...guard.bindings,key,claim],
    });
    await save(null,claim);
    return 'Saved your study goal. Its check-ins appear in your private workspace.';
  }
  const draft = turn.draft;
  let token: string | null = null;
  if (draft?.waitingFor === 'confirmation') {
    const review = await reviewStudyGoal(grant,accountabilityGoalInput(draft),now);
    token = review.token;
    draft.expiresAt = Math.min(draft.expiresAt,now+10*60_000);
  }
  const stored = await save(draft ? {draft,token,confirming:false} : null,raw);
  return stored ? turn.summary : conflict;
}

export async function purgeExpiredStudentGoalChats(now = Date.now()) {
  const result = await db().prepare("DELETE FROM keys WHERE (key GLOB 'student-goal-chat:*' OR key GLOB 'student-reminder-chat:*') AND json_extract(value,'$.expires')<=?").bind(now).run();
  return Number(result.meta.changes);
}
