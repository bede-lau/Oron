// Owner sign-in hand-off: the deterministic authority for the time a person, not a model, has the sandbox.
// It knows no provider SDK and no OpenAI wire detail, and it never takes a screenshot or sends an action.
// The orchestrator calls `hold` once model work has stopped for good; the owner drives the rest through the four marks.
import {
  ComputerError, TERMINAL,
  type ComputerJob, type HandoffExposure, type HandoffLimits, type HandoffPhase, type HandoffState, type HumanHandoff, type JobInput, type JobStore, type Projection,
} from './contracts.ts';
import { cleanUrl, locationProblem } from './policy.ts';

export type HandoffOutcome = { phase: 'released' | 'expired' | 'failed'; projection: Projection | null; note: string };
export type HandoffDeps = { store: JobStore; limits: HandoffLimits; stepMs: number; now?: () => number; emit?: (type: string, jobId: string, detail?: string) => void };

const IDENTIFIER = /[^\s@]{1,64}@[^\s@]+\.[a-z]{2,}|\b(?:\d[ -]?){13,19}\b/;
// Stock and delivery lines sit next to account text on a signed-in page: a greeting, a named recipient or an address drops the field.
const PERSONAL = /\b(?:hi|hello|welcome|account|address|postcode|deliver(?:y|ing|ed)? to|ship(?:ping|ped|s)? to)\b|\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/i;
const MONEY = /^(?:[£$€]|GBP|USD|EUR)\s?\d{1,6}(?:[.,]\d{2})?$/;
const line = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
/** A field that could carry something personal is dropped whole rather than trimmed. */
const safe = (value: unknown, max: number, strict = false) => { const text = line(value, max); return IDENTIFIER.test(text) || (strict && PERSONAL.test(text)) ? '' : text; };
const money = (value: unknown) => { const text = line(value, 20); return MONEY.test(text) ? text : ''; };

/** Strict reading of a provider's projection. Null unless it is a public product page on the job's own site with a title and a payable price. */
export function readProjection(raw: unknown, job: JobInput): Projection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const address = line(input.url, 2_000);
  if (!address || locationProblem(address, job)) return null;
  const title = safe(input.title, 300), priceText = money(input.priceText);
  if (!title || !priceText) return null;
  const variant = (Array.isArray(input.variant) ? input.variant.slice(0, 6) : []).map(item => ({ name: safe((item as Record<string, unknown> | null)?.name, 40), value: safe((item as Record<string, unknown> | null)?.value, 80) })).filter(item => item.name && item.value);
  return { url: cleanUrl(address), title, variant, priceText, listPriceText: money(input.listPriceText), stockText: safe(input.stockText, 80, true), deliveryText: safe(input.deliveryText, 160, true), basketTotalText: money(input.basketTotalText), minimumText: money(input.minimumText) };
}

type Session = { job: ComputerJob; handoff: HumanHandoff; signal: AbortSignal; state: HandoffState; projection: Projection | null; windowOpen: boolean; timer: ReturnType<typeof setTimeout> | null; queue: Promise<unknown>; finish: (outcome: HandoffOutcome) => void; ended: boolean };

export function createHandoff(deps: HandoffDeps) {
  const { store, limits } = deps, now = deps.now ?? Date.now;
  const sessions = new Map<string, Session>();
  /** A fixed word for why a step ended; never the error's text. */
  const why = (error: unknown, requester?: AbortSignal) => requester?.aborted ? 'requester_gone' : error instanceof ComputerError && error.code === 'timeout' ? 'timeout' : error instanceof ComputerError && error.code === 'cancelled' ? 'cancelled' : 'error';
  const bounded = async <T>(session: Session, step: string, run: (signal: AbortSignal) => Promise<T>, requester?: AbortSignal): Promise<T> => {
    const controller = new AbortController(), abort = () => controller.abort(session.signal.reason), started = now();
    // Whoever asked has gone: the result (a window address) could not be delivered, so the step is abandoned.
    const gone = () => controller.abort(new ComputerError(499, 'The request ended before the hand-off step did.', 'requester_gone'));
    const timer = setTimeout(() => controller.abort(new ComputerError(504, 'The hand-off step timed out.', 'timeout')), deps.stepMs);
    session.signal.addEventListener('abort', abort, { once: true });
    requester?.addEventListener('abort', gone, { once: true });
    try {
      if (requester?.aborted) gone();
      const result = await Promise.race([run(controller.signal), new Promise<never>((_, reject) => { if (controller.signal.aborted) reject(controller.signal.reason); controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }); })]);
      deps.emit?.('handoff_step', session.job.id, `${step} ok ${now() - started}ms`);
      return result;
    } catch (error) { deps.emit?.('handoff_step', session.job.id, `${step} ${session.signal.aborted ? 'cancelled' : why(error, requester)} ${now() - started}ms`); throw error; }
    finally { clearTimeout(timer); session.signal.removeEventListener('abort', abort); requester?.removeEventListener('abort', gone); }
  };
  const save = async (session: Session, patch: Partial<HandoffState>) => {
    session.state = { ...session.state, ...patch };
    const latest = await store.getJob(session.job.id);
    // The reading is shown to the owner while the sandbox is still held, so they can decide about the checkout window.
    if (latest) await store.putJob({ ...latest, handoff: { ...session.state }, ...(session.projection ? { result: { summary: '', blocker: null, leads: [], observations: [], ...latest.result, projection: session.projection } } : {}) });
    deps.emit?.('handoff_' + session.state.phase, session.job.id);
  };
  /** Each step of a window has its own clock; the hand-off's hard deadline always wins. */
  const arm = (session: Session, ms: number, onExpiry: () => void) => {
    if (session.timer) clearTimeout(session.timer);
    session.timer = setTimeout(onExpiry, Math.max(0, Math.min(ms, session.state.deadline - now())));
    return now() + Math.max(0, Math.min(ms, session.state.deadline - now()));
  };
  async function end(session: Session, phase: HandoffOutcome['phase'], note: string) {
    if (session.ended) return;
    session.ended = true; if (session.timer) clearTimeout(session.timer);
    sessions.delete(session.job.id);
    // Best effort only: the sandbox is destroyed straight after, whatever happens here.
    if (session.windowOpen) { session.windowOpen = false; await bounded(session, 'close', signal => session.handoff.close(signal)).catch(() => undefined); }
    await save(session, { phase, windowExpiresAt: null, note }).catch(() => undefined);
    session.finish({ phase, projection: session.projection, note });
  }
  const serial = <T>(session: Session, work: () => Promise<T>): Promise<T> => { const next = session.queue.then(work, work); session.queue = next.catch(() => undefined); return next; };

  /** Holds the sandbox for its owner until it is released, expires or fails. Rejects only when the job is cancelled. */
  function hold(job: ComputerJob, handoff: HumanHandoff, signal: AbortSignal): Promise<HandoffOutcome> {
    return new Promise<HandoffOutcome>((resolve, reject) => {
      const session: Session = { job, handoff, signal, projection: null, windowOpen: false, timer: null, queue: Promise.resolve(), ended: false, finish: resolve, state: { phase: 'waiting', deadline: now() + limits.totalMs, windowExpiresAt: null, opens: 0, checkoutUsed: false, note: 'Waiting for you to open the sign-in window.' } };
      sessions.set(job.id, session);
      const cancelled = () => { void serial(session, async () => { if (session.ended) return; session.ended = true; if (session.timer) clearTimeout(session.timer); sessions.delete(job.id); await save(session, { phase: 'released', windowExpiresAt: null, note: 'Cancelled.' }).catch(() => undefined); reject(signal.reason); }); };
      if (signal.aborted) return cancelled();
      signal.addEventListener('abort', cancelled, { once: true });
      void serial(session, async () => {
        const windowExpiresAt = arm(session, limits.waitMs, () => void serial(session, () => end(session, 'expired', 'Nobody opened the sign-in window in time.')));
        await save(session, { windowExpiresAt });
      });
    });
  }

  async function sessionFor(owner: string, jobId: string): Promise<Session> {
    const job = await store.getJob(jobId);
    // Another owner's job is indistinguishable from a missing one.
    if (!job || job.owner !== owner) throw new ComputerError(404, 'That computer task was not found.', 'not_found');
    const session = sessions.get(jobId);
    if (!session || session.ended || job.status !== 'awaiting_owner') throw new ComputerError(409, TERMINAL.includes(job.status) ? 'That cloud computer has already been released.' : 'That task is not waiting for you.', 'not_waiting');
    return session;
  }
  const refuse = (phase: HandoffPhase, wanted: string): never => { throw new ComputerError(409, `${wanted} is not available now (the hand-off is ${phase.replace('_', ' ')}).`, 'wrong_phase'); };
  const openWindow = async (session: Session, window: 'sign_in' | 'checkout', ms: number, expired: string, requester?: AbortSignal): Promise<HandoffExposure> => {
    let exposure: HandoffExposure;
    const length = Math.max(0, Math.min(ms, session.state.deadline - now()));
    session.windowOpen = true;
    try { exposure = await bounded(session, `open_${window}`, signal => session.handoff.open(window, length, signal), requester); if (requester?.aborted) throw new ComputerError(499, 'The request ended before the hand-off step did.', 'requester_gone'); }
    catch { if (session.signal.aborted) throw session.signal.reason; await end(session, 'failed', requester?.aborted ? 'The request for the private window ended before the window could be returned, so the cloud computer was removed.' : 'The private window could not be opened, so the cloud computer was removed.'); throw new ComputerError(502, 'The private window could not be opened. The cloud computer was removed.', 'handoff_failed'); }
    const windowExpiresAt = arm(session, length, () => void serial(session, () => end(session, window === 'sign_in' ? 'expired' : 'released', expired)));
    await save(session, { phase: window, windowExpiresAt, opens: session.state.opens + 1, checkoutUsed: session.state.checkoutUsed || window === 'checkout', note: window === 'sign_in' ? 'The sign-in window is open. Nothing is captured while you have it.' : 'The checkout window is open. Paying is yours alone.' });
    return { url: exposure.url, expiresAt: Math.min(exposure.expiresAt, windowExpiresAt) };
  };

  /** Single use: the owner opens the sign-in window on the job's own sandbox. */
  const open = async (owner: string, jobId: string, requester?: AbortSignal) => { const session = await sessionFor(owner, jobId); return serial(session, async () => {
    if (session.ended) throw new ComputerError(409, 'That cloud computer has already been released.', 'not_waiting');
    if (session.state.phase !== 'waiting' || session.state.opens > 0) refuse(session.state.phase, 'A second sign-in window');
    return openWindow(session, 'sign_in', limits.signInMs, 'The sign-in window ran out before you finished.', requester);
  }); };
  /** The owner says they are done: the window closes, read-only rules come back, and only then is the page read. Repeating it returns the same reading. */
  const resume = async (owner: string, jobId: string) => { const session = await sessionFor(owner, jobId); return serial(session, async () => {
    if (session.ended) throw new ComputerError(409, 'That cloud computer has already been released.', 'not_waiting');
    if (session.state.phase === 'resumed') return { projection: session.projection };
    if (session.state.phase !== 'sign_in') refuse(session.state.phase, 'Reading the page');
    try { await bounded(session, 'close', signal => session.handoff.close(signal)); session.windowOpen = false; }
    catch { if (session.signal.aborted) throw session.signal.reason; session.windowOpen = false; await end(session, 'failed', 'The read-only rules could not be restored, so nothing was read and the cloud computer was removed.'); throw new ComputerError(502, 'The read-only rules could not be restored. Nothing was read and the cloud computer was removed.', 'handoff_failed'); }
    let raw: unknown = null;
    try { raw = await bounded(session, 'project', signal => session.handoff.project(signal)); } catch { if (session.signal.aborted) throw session.signal.reason; raw = null; }
    session.projection = readProjection(raw, session.job.input);
    const windowExpiresAt = arm(session, limits.waitMs, () => void serial(session, () => end(session, 'released', 'Released after the wait ran out.')));
    await save(session, { phase: 'resumed', windowExpiresAt, note: session.projection ? 'The product page was read. It is unverified until Shopping checks it.' : 'No product page with a price could be read. Release the cloud computer.' });
    return { projection: session.projection };
  }); };
  /** Optional and single use: the owner goes back into the same sandbox to reach the store's checkout themselves. */
  const checkout = async (owner: string, jobId: string, requester?: AbortSignal) => { const session = await sessionFor(owner, jobId); return serial(session, async () => {
    if (session.ended) throw new ComputerError(409, 'That cloud computer has already been released.', 'not_waiting');
    if (session.state.phase !== 'resumed' || session.state.checkoutUsed || !session.projection) refuse(session.state.phase, 'The checkout window');
    return openWindow(session, 'checkout', limits.checkoutMs, 'The checkout window ran out.', requester);
  }); };
  /** Ends the hand-off; the orchestrator then destroys the sandbox. Safe to repeat. */
  async function release(owner: string, jobId: string): Promise<void> {
    const job = await store.getJob(jobId);
    if (!job || job.owner !== owner) throw new ComputerError(404, 'That computer task was not found.', 'not_found');
    const session = sessions.get(jobId);
    if (session) await serial(session, () => end(session, 'released', 'You released the cloud computer.'));
  }
  return { hold, open, resume, checkout, release, active: (jobId: string) => sessions.has(jobId) };
}
export type Handoff = ReturnType<typeof createHandoff>;
