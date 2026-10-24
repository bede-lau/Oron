import { COMPOSITION_LIMITS, type CompositionAdapters, type CompositionChild, type CompositionEvidence, type CompositionParent, type CompositionPrivateSubstep } from './composition-contracts';
import { compositionChildren, compositionParent, finishComposition, reserveCompositionInvocation, reserveCompositionWrite, saveCompositionChild } from './composition-store';

const terminal = new Set(['succeeded', 'partial', 'failed', 'cancelled', 'stale', 'paused_unknown']);
const privateOperations = { calendar: 'calendar.read', gmail: 'gmail.read', drive: 'drive.read', notion: 'notion.read', github: 'github.read', vault: 'vault.read' } as const;
type AdapterResult = { evidence?: CompositionEvidence[]; documents?: NonNullable<CompositionChild['documents']>; sourceRevisions?: CompositionChild['sourceRevisions']; receipt?: { id: string; status: 'verified' | 'pending_review' }; receipts?: Array<{ id: string; status: 'verified' | 'pending_review' }>; actionReceipts?: Record<string, string>; actionFailures?:Record<string,string>;detail?:string;status?: 'awaiting_approval'|'partial'|'failed' };
function parentStatus(children: CompositionChild[]): CompositionParent['status'] { if (children.some(child => child.status === 'awaiting_approval')) return 'awaiting_approval'; if (children.every(child => child.status === 'succeeded')) return 'succeeded'; if (children.some(child => child.status === 'succeeded' || child.status === 'partial')) return 'partial'; return children.some(child => child.status === 'cancelled') ? 'cancelled' : 'failed'; }
function unique<T extends { id: string }>(items: T[], max: number) { return [...new Map(items.map(item => [item.id, item])).values()].slice(0, max); }
function privateSteps(child: CompositionChild): CompositionPrivateSubstep[] { return child.substeps?.length ? child.substeps : (Object.keys(privateOperations) as Array<keyof typeof privateOperations>).map(lane => ({ id: `${child.id}:${lane}`, lane, scope: child.scope, status: 'queued' as const, invocations: 0 })); }
function aggregatePrivate(child: CompositionChild, substeps: CompositionPrivateSubstep[]) { return { ...child, substeps, evidence: unique(substeps.flatMap(step => step.evidence || []), 48), documents: unique(substeps.flatMap(step => step.documents || []), 48).map(document => ({ ...document, content: document.content.slice(0, 8_000) })), sourceRevisions: unique(substeps.flatMap(step => step.sourceRevisions || []).map(ref => ({ ...ref, id: `${ref.id}\u0000${ref.revision}` })), 48).map(ref => ({ id: ref.id.split('\u0000')[0]!, revision: ref.revision })) }; }
function withStep(child: CompositionChild, step: CompositionPrivateSubstep) { return aggregatePrivate(child, privateSteps(child).map(candidate => candidate.id === step.id ? step : candidate)); }

/** Stop waiting at the deadline even if a provider ignores AbortSignal. Its
 * eventual result remains observed by the promise and can never join this run. */
async function withinDeadline<T>(operation:()=>Promise<T>, signal:AbortSignal):Promise<T>{
  if(signal.aborted)throw new Error('Composition deadline elapsed.');
  let abort:()=>void=()=>{};
  try{return await new Promise<T>((resolve,reject)=>{
    abort=()=>reject(new Error('Composition deadline elapsed.'));
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve().then(()=>signal.aborted?Promise.reject(new Error('Composition deadline elapsed.')):operation()).then(resolve,reject);
  });}finally{signal.removeEventListener('abort',abort);}
}

async function checkpointDeadline(owner:string,parentId:string,childId:string,fence:number){
  const stored=(await compositionChildren(owner,parentId)).find(child=>child.id===childId);
  const current=stored?{...stored,parentFence:fence}:null;
  if(!current||!['running','awaiting_approval','paused_unknown'].includes(current.status))return;
  if(current.lane==='private_reads'){
    const steps=privateSteps(current).map(step=>step.status==='running'||step.status==='queued'?{...step,status:'failed' as const,detail:`${step.lane} deadline elapsed.`}:step);
    const failed=steps.filter(step=>step.status==='failed'||step.status==='stale');
    await saveCompositionChild(owner,{...aggregatePrivate(current,steps),status:steps.some(step=>step.status==='succeeded')?'partial':'failed',detail:`Private reads incomplete: ${failed.map(step=>step.lane).join(', ')} (deadline elapsed).`},current.updatedAt);
  }else await saveCompositionChild(owner,{...current,status:current.writeOperations?'paused_unknown':'failed',detail:current.writeOperations?'The write deadline elapsed; its receipt is unknown. Review it before retrying.':`${current.lane.replaceAll('_',' ')} deadline elapsed.`},current.updatedAt);
}

/** Provider checkpoints make grouped private reads resumable without rereading prior sources. */
async function runPrivateReads(owner: string, claimed: CompositionChild, parentId: string, fence: number, adapters: CompositionAdapters, signal: AbortSignal, now: () => number) {
  let current = claimed;
  for (const prior of privateSteps(current)) {
    // A provider attempt is durable.  Never reread either a verified success
    // or a known failure while resuming the same composition.
    if (prior.status !== 'queued') continue;
    if (signal.aborted) return null;
    const adapter = adapters[prior.lane];
    if (!adapter) { const saved = await saveCompositionChild(owner, { ...withStep(current, { ...prior, status: 'failed', detail: `${prior.lane} is unavailable.` }), status: 'running', detail: `${prior.lane} is unavailable; other private reads continue.` }, current.updatedAt); if (!saved) return null; current = saved; continue; }
    if (!await reserveCompositionInvocation(owner, parentId, fence, 1, now())) { const saved = await saveCompositionChild(owner, { ...withStep(current, { ...prior, status: 'stale', detail: 'The composition invocation budget was exhausted or parent changed.' }), status: 'stale', detail: 'The composition invocation budget was exhausted or parent changed.' }, current.updatedAt); if (!saved) return null; current = saved; break; }
    const running = await saveCompositionChild(owner, { ...withStep(current, { ...prior, status: 'running', invocations: prior.invocations + 1 }), invocations: current.invocations + 1, status: 'running' }, current.updatedAt); if (!running) return null; current = running;
    try {
      const providerChild: CompositionChild = { ...current, lane: prior.lane, operation: privateOperations[prior.lane], scope: prior.scope, idempotencyKey: `${current.idempotencyKey}:${prior.lane}` };
      const result = await adapter(providerChild, signal) as AdapterResult; if (signal.aborted) return null;
      const saved = await saveCompositionChild(owner, { ...withStep(current, { ...prior, status: 'succeeded', invocations: prior.invocations + 1, evidence: (result.evidence || []).slice(0, 12), documents: (result.documents || []).slice(0, 12), sourceRevisions: (result.sourceRevisions || []).slice(0, 24) }), status: 'running' }, current.updatedAt); if (!saved) return null; current = saved;
    } catch { if (signal.aborted) return null; const saved = await saveCompositionChild(owner, { ...withStep(current, { ...prior, status: 'failed', detail: `${prior.lane} did not complete.` }), status: 'running', detail: `${prior.lane} did not complete; other private reads continue.` }, current.updatedAt); if (!saved) return null; current = saved; }
  }
  const steps = privateSteps(current), succeeded = steps.filter(step => step.status === 'succeeded'), failed = steps.filter(step => step.status === 'failed' || step.status === 'stale');
  const status = failed.length ? (succeeded.length ? 'partial' : 'failed') : 'succeeded';
  return saveCompositionChild(owner, { ...current, status, detail: failed.length ? `Private reads incomplete: ${failed.map(step => step.lane).join(', ')}.` : undefined, receiptRefs: succeeded.length && !current.receiptRefs.length ? [`private-reads:${current.id}`] : current.receiptRefs }, current.updatedAt);
}

function dependencyState(child: CompositionChild, byId: Map<string, CompositionChild>) {
  for (const id of child.dependsOn) {
    const dependency = byId.get(id); if (!dependency) return 'blocked';
    // Grouped action children wait for the relevant reads to become terminal
    // so they do not draft before evidence arrives.  A partial/failed reader
    // still reaches the batch: each typed member then fences only itself,
    // letting a literal or healthy-provider sibling keep its own receipt.
    if (child.lane.startsWith('action_')) {
      if (dependency.status === 'queued' || dependency.status === 'running') return 'waiting';
      continue;
    }
    if (dependency.lane === 'private_reads' && child.evidenceProviders?.length) {
      const required = child.evidenceProviders.filter(provider => provider !== 'public_research');
      const steps = dependency.substeps || [];
      if (required.some(provider => steps.find(step => step.lane === provider)?.status === 'failed' || steps.find(step => step.lane === provider)?.status === 'stale')) return 'blocked';
      if (!required.every(provider => steps.find(step => step.lane === provider)?.status === 'succeeded')) return 'waiting';
      continue;
    }
    if (dependency.status === 'succeeded') continue;
    if (dependency.status === 'failed' || dependency.status === 'cancelled' || dependency.status === 'stale' || dependency.status === 'paused_unknown') return 'blocked';
    return 'waiting';
  }
  return 'ready';
}

/** Executes at most two independently scoped children. Provider calls are never retried after an unknown receipt. */
export async function runComposition(owner: string, parentId: string, adapters: CompositionAdapters, fence: number) {
  const now = adapters.now ?? Date.now, parent = await compositionParent(owner, parentId); if (!parent || parent.lease.fence !== fence || parent.cancelled || parent.lease.until <= now()) return null;
  const children = await compositionChildren(owner, parentId), byId = new Map(children.map(child => [child.id, child]));
  const blocked = children.filter(child => child.status === 'queued' && dependencyState(child, byId) === 'blocked');
  await Promise.all(blocked.map(child => saveCompositionChild(owner, { ...child, parentFence: fence, status: 'stale', detail: 'A required private-evidence child did not complete.' }, child.updatedAt)));
  // Draft/review polling is deliberately lower priority than fresh ready work.
  // Otherwise two early action reviews can consume every bounded batch while
  // a form, vault export, or inbox review is never even prepared.
  const isPoll=(child:CompositionChild)=>child.status==='awaiting_approval'||child.status==='paused_unknown'&&child.receiptRefs.length>0;
  const ready = children.filter(child => child.status === 'queued' || isPoll(child)).filter(child => isPoll(child) || child.parentFence === 0 || child.parentFence === fence).filter(child => isPoll(child) || dependencyState(child, byId) === 'ready').sort((left, right) => {
    const rank = (child: CompositionChild) => isPoll(child) ? 3 : child.lane === 'private_reads' || child.lane === 'public_research' ? 0 : child.dependsOn.length ? 1 : 2;
    return rank(left) - rank(right);
  }).slice(0, COMPOSITION_LIMITS.concurrency);
  let polledApproval = false;
  await Promise.all(ready.map(async original => {
    const receiptPoll = isPoll(original) && original.receiptRefs.length > 0;
    if (receiptPoll) polledApproval = true;
    if (original.status === 'queued' && original.deadlineAt <= now()) { await saveCompositionChild(owner, { ...original, parentFence: fence, status: 'stale', detail: 'The composed child deadline elapsed.' }, original.updatedAt); return; }
    const dispatchCost = original.lane === 'private_reads' || receiptPoll ? 0 : (original.invocationCost || 1);
    if (dispatchCost && !await reserveCompositionInvocation(owner, parentId, fence, dispatchCost, now())) { await saveCompositionChild(owner, { ...original, parentFence: fence, status: 'stale', detail: 'The composition invocation budget was exhausted or parent changed.' }, original.updatedAt); return; }
    if (original.writeOperations && !original.receiptRefs.length && !await reserveCompositionWrite(owner, parentId, fence, original.writeOperations, now())) { await saveCompositionChild(owner, { ...original, parentFence: fence, status: 'stale', detail: 'The composition write budget was exhausted or parent changed.' }, original.updatedAt); return; }
    const running: CompositionChild = { ...original, parentFence: fence, deadlineAt: isPoll(original) ? now() + COMPOSITION_LIMITS.defaultDeadlineMs : original.deadlineAt, status: 'running', invocations: original.invocations + dispatchCost };
    // Receipt checks never claim a second external operation. Keep the durable
    // reviewed child unchanged until a new result actually needs to be saved.
    const claimed = receiptPoll?{...running,status:original.status}:await saveCompositionChild(owner, running, original.updatedAt); if (!claimed) return;
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort('deadline'), Math.max(1, claimed.deadlineAt - now()));
    try {
      if (claimed.lane === 'private_reads') { await withinDeadline(()=>runPrivateReads(owner, claimed, parentId, fence, adapters, controller.signal, now),controller.signal); return; }
      const handler = claimed.lane === 'browser_form' && adapters.browserForm ? (receiptPoll && adapters.browserForm.resumeApproved ? ((child: CompositionChild, signal?: AbortSignal) => adapters.browserForm!.resumeApproved!({ owner, parentId, childId: child.id, approvalId: child.receiptRefs[0]!, signal })) : ((child: CompositionChild, signal?: AbortSignal) => adapters.browserForm!.prepare({ owner, parentId, childId: child.id, scope: child.scope, idempotencyKey: child.idempotencyKey, signal }))) : adapters[claimed.lane];
      if (!handler) throw new Error('This integration is unavailable.');
      const result = await withinDeadline<AdapterResult>(()=>handler(claimed, controller.signal),controller.signal); if (controller.signal.aborted) { await checkpointDeadline(owner,parentId,claimed.id,fence); return; }
      const pending = result.status === 'awaiting_approval' || result.receipt?.status === 'pending_review' || result.receipts?.some(receipt => receipt.status === 'pending_review');
      const receiptRefs = result.receipts?.map(receipt => receipt.id) || (result.receipt ? [result.receipt.id] : claimed.receiptRefs);
      if(receiptPoll&&pending&&JSON.stringify(receiptRefs)===JSON.stringify(original.receiptRefs)&&JSON.stringify(result.actionFailures||{})===JSON.stringify(original.actionFailures||{}))return;
      await saveCompositionChild(owner, { ...claimed, deadlineAt: pending ? Number.MAX_SAFE_INTEGER : claimed.deadlineAt, status: pending ? 'awaiting_approval' : result.status==='partial'||result.status==='failed'?result.status:'succeeded', ...(result.detail?{detail:result.detail}:{}),...(result.actionFailures?{actionFailures:result.actionFailures}:{}), evidence: (result.evidence || []).slice(0, 12), ...(result.documents ? { documents: result.documents.slice(0, 12).map(document => ({ ...document, content: document.content.slice(0, 8_000) })) } : {}), ...(result.sourceRevisions ? { sourceRevisions: result.sourceRevisions.slice(0, 24) } : {}), ...(result.actionReceipts ? { actionReceipts: result.actionReceipts } : {}), receiptRefs }, claimed.updatedAt);
    } catch (error) { if(controller.signal.aborted)await checkpointDeadline(owner,parentId,claimed.id,fence);else { const prewriteFailure = error instanceof Error && /^Required (?:evidence|details):/.test(error.message); await saveCompositionChild(owner, { ...claimed, status: prewriteFailure ? 'failed' : claimed.writeOperations ? 'paused_unknown' : 'failed', detail: prewriteFailure ? error.message.slice(0,1000) : claimed.writeOperations ? 'The write receipt is unknown; review it before retrying.' : `${claimed.lane.replaceAll('_',' ')} was unavailable.` }, claimed.updatedAt); } } finally { clearTimeout(timeout); }
  }));
  const after = await compositionChildren(owner, parentId);
  // One API advance performs at most one receipt-poll round. If no reviewed
  // item completed, release the lease for the next owner-triggered advance;
  // the bounded outer loop must never spin on the same pending approvals.
  if (polledApproval && after.some(child => child.status === 'awaiting_approval')) return finishComposition(owner, parentId, fence, 'awaiting_approval');
  if (after.every(child => terminal.has(child.status) || child.status === 'awaiting_approval')) return finishComposition(owner, parentId, fence, parentStatus(after)); return compositionParent(owner, parentId);
}
