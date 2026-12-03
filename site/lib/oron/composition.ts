/** Product adapters for the composition parent.  They reuse the same guarded
 * provider readers as ordinary chat; no registry-only façade is introduced. */
import { db, list, runtime, settings, unseal } from './store';
import { isSourceEligible } from './knowledge';
import { searchGmailHistory } from './gmail-history';
import { searchLiveDrive } from './live-drive';
import { readLiveNotionPage, requestedNotionSectionTitle } from './live-notion';
import { notionPageIdFromUrl } from './notion-page-reference';
import { readCalendarAgenda } from './calendar-agenda';
import { parseCalendarAgendaRequest } from './calendar-agenda-intent';
import { validTimeZone } from './schedule-time';
import { researchWeb } from './web-research';
import { loadSourceDocuments } from './source-documents';
import { linkedVaultSection, rankLinkedVault } from './linked-vault';
import { sourceCitationUrl } from './source-links';
import { createResearchChild, joinResearchChild, runResearchChild } from './research-subtask';
import type { CompositionAdapters, CompositionEvidence } from './composition-contracts';
import { admitComposedIntent, compositionEvidenceProviders } from './integration-admission';
import { requestedActionKinds } from './workflow-contracts';
import { cancelComposition, claimComposition, compositionChildren, compositionLiveGuard, compositionParent, reserveComposition } from './composition-store';
import { runComposition } from './composition-runner';
import { actionCapabilities, ownerActions } from './actions';
import { prepareActionProposal } from './action-preparation';
import { browserForms } from './browser-forms';
import { ownerInbox } from './inbox';
import { readSelectedSource,normalizeSourceSelection } from './sources';
import {prepareCompositionVault} from './composition-vault';
import { currentPrivacyRevision } from './workflow-store';
import { compareLabelledEvidence, conflictingActionFields } from './evidence-conflicts';

const evidence = (id: string, title: string, url?: string, fieldPaths?: string[]): CompositionEvidence => ({ id, title: title.slice(0, 200), ...(url ? { url } : {}), ...(fieldPaths?.length ? { fieldPaths } : {}) });
function quotedAfter(message: string, marker: RegExp) {
  const tail = message.slice(Math.max(0, message.search(marker)));
  const found = /["“']([^"”']{1,100})["”']/.exec(tail);
  return found?.[1]?.trim() || null;
}

/**
 * Each private adapter receives exactly its child scope.  The public adapter
 * receives only the explicit owner public-query slot (never the parent text).
 */
export function defaultCompositionAdapters(owner: string, selectedSourceIds: string[] | null = null): CompositionAdapters {
  const scopedSources = async (provider: string, origin?: string) => {const found=(await list(owner, 'source', 200)).filter(source => source.provider === provider && (!origin || source.origin === origin) && isSourceEligible(source) && (selectedSourceIds===null || selectedSourceIds.includes(source.id)));if(selectedSourceIds!==null&&!found.length)throw new Error('This provider is outside the selected source scope.');return found;};
  const refsFor = (sources: Array<{ id: string; revision?: unknown; syncedAt?: unknown; updatedAt?: unknown }>, ids: Array<string | null | undefined>) => [...new Map(ids.filter((id): id is string => !!id).flatMap(id => { const source = sources.find(item => item.id === id); return source ? [[id, { id, revision: (source.revision ?? source.syncedAt ?? source.updatedAt) as string | number }]] : []; })).values()];
  const actionDraft = async (child: Parameters<NonNullable<CompositionAdapters['gmail']>>[0]) => {
    const parent = await compositionParent(owner, child.parentId); if (!parent) throw new Error('The composition parent is unavailable.');
    const actions = ownerActions(), existingId = child.receiptRefs[0];
    if (existingId) {
      const action = await actions.get(owner, existingId);
      if (action.status === 'succeeded' && action.receipt?.verified) return { receipt: { id: action.id, provider: action.receipt.provider, status: 'verified' as const, url: action.receipt.url } };
      if (action.status === 'unknown') throw new Error('The approved action receipt is unknown; reconcile it before retrying.');
      return { status: 'awaiting_approval' as const, receipt: { id: action.id, provider: 'action', status: 'pending_review' as const } };
    }
    // A grouped private read may be partial.  Only durable, successful
    // provider substeps contribute documents; no failed sibling is joined.
    const siblings = await compositionChildren(owner, parent.id);
    const knownProviders=[...new Set(siblings.flatMap(sibling => sibling.lane === 'private_reads' ? (sibling.substeps || []).map(step => step.lane) : ['calendar','gmail','drive','notion','github','vault','public_research'].includes(sibling.lane)?[sibling.lane]:(sibling.documents || []).map(doc => doc.provider)))];
    const selected=compositionEvidenceProviders(child.scope,knownProviders);
    const failedSelected = siblings.some(sibling => sibling.lane === 'private_reads' && selected.some(provider => sibling.substeps?.some(step => step.lane === provider && (step.status === 'failed' || step.status === 'stale'))));
    if (failedSelected) throw new Error('Required evidence: a selected private provider did not complete.');
    const joinedChildren = siblings.filter(sibling => (sibling.status === 'succeeded' || sibling.status === 'partial') && (sibling.documents || []).some(doc => selected.includes(doc.provider)));
    const available=joinedChildren.flatMap(sibling=>(sibling.documents||[]).map(doc=>doc.provider));
    if (selected.some(provider => !available.includes(provider))) throw new Error('Required evidence: a selected provider is not available.');
    const joined = joinedChildren.flatMap(sibling => (sibling.documents || []).filter(doc=>selected.includes(doc.provider)).map(doc=>{
      const citation=sibling.evidence.find(item=>item.id===doc.id);
      return {...doc,...(citation?{title:citation.title,...(citation.url?{url:citation.url}:{})}:{})};
    })).slice(0, 12);
    const selectedIds=new Set(joined.map(doc=>doc.sourceId).filter(Boolean));
    const sourceRevisions = [...new Map(joinedChildren.flatMap(sibling => sibling.sourceRevisions).filter(ref=>selectedIds.has(ref.id)).map(ref => [ref.id, ref])).values()];
    // A write which names a disputed date or budget must not turn that
    // ambiguity into an action proposal.  Literal actions remain independent.
    const disputed = conflictingActionFields(child.scope, compareLabelledEvidence(joined), joined.length > 0);
    if (disputed.length) throw new Error(`Required evidence: selected sources disagree on ${disputed.join(' and ')}.`);
    const prepared = await prepareActionProposal(child.scope, { protectedDocuments: joined }, [], { explicitRequest: true, capabilities: await actionCapabilities(owner), recentActions: [] });
    if (!prepared.payload) throw new Error('Required details: '+(prepared.clarification || 'The exact action details are still needed.'));
    if(prepared.payload.kind!==child.lane.slice('action_'.length))throw new Error('Required details: The prepared action differs from the requested task step. Review its exact details.');
    const action = await actions.create(owner, prepared.payload, { conversationId: parent.conversationId, sourceRevisions: sourceRevisions.map(ref => ({ id: ref.id, revision: Number(ref.revision) })).filter(ref => Number.isFinite(ref.revision)), memoryRevisions: [], wikiRevisions: [], idempotencyKey: child.idempotencyKey, extraGuard: compositionLiveGuard(owner, parent.id, child.parentFence) });
    return { status: 'awaiting_approval' as const, receipt: { id: action.id, provider: 'action', status: 'pending_review' as const } };
  };
  const adapters: CompositionAdapters = {
    gmail: async child => {
      const sources = await scopedSources('gmail');
      const found = await searchGmailHistory(owner, child.scope, sources, {});
      if (found.status !== 'searched') throw new Error('Gmail is unavailable.');
      return { evidence: found.documents.slice(0, 8).map(doc => evidence(doc.id, doc.title, doc.url, ['gmail.message.id', 'gmail.message.threadId'])), documents: found.documents.slice(0, 8).map(doc => ({ id: doc.id, sourceId: doc.sourceId, content: doc.content, provider: 'gmail' })), sourceRevisions: refsFor(sources, found.documents.map(doc => doc.sourceId)) };
    },
    drive: async child => {
      const sources = await scopedSources('drive');
      const name = quotedAfter(child.scope, /(?:google )?drive/i);
      if (!name) throw new Error('Name the Drive file in quotes to read it in a composed request.');
      const found = await searchLiveDrive(owner, name, sources);
      if (found.status !== 'resolved') throw new Error('Drive file is unavailable or ambiguous.');
      return { evidence: found.documents.map(doc => evidence(doc.id, doc.title, doc.url, ['drive.fileId', 'drive.revision'])), documents: found.documents.map(doc => ({ id: doc.id, sourceId: doc.sourceId, content: doc.content, provider: 'drive' })), sourceRevisions: refsFor(sources, found.documents.map(doc => doc.sourceId)) };
    },
    notion: async child => {
      const sources = await scopedSources('notion');
      // Match the ordinary live reader: one validated Notion URL is an exact
      // page reference, while ambiguous URLs never fall back to a guessed title.
      const urls = [...new Set((child.scope.match(/https:\/\/[^\s<>"']+/g) || []).map(url => url.replace(/[.,;]+$/, '')).filter(url => notionPageIdFromUrl(url)))];
      const name = urls.length === 1 ? urls[0] : urls.length ? null : quotedAfter(child.scope, /notion/i);
      if (!name) throw new Error('Choose one Notion page URL or name the page in quotes.');
      const found = await readLiveNotionPage(owner, { artifactName: name, sectionTitle: requestedNotionSectionTitle(child.scope) }, sources);
      if (found.status !== 'resolved') throw new Error('Notion page is unavailable or ambiguous.');
      return { evidence: found.documents.map(doc => evidence(doc.id, doc.title, doc.url, ['notion.pageId', 'notion.parentRevision'])), documents: found.documents.map(doc => ({ id: doc.id, sourceId: doc.sourceId, content: doc.content, provider: 'notion' })), sourceRevisions: refsFor(sources, found.documents.map(doc => doc.sourceId)) };
    },
    github: async child => {
      const sources = await scopedSources('github');
      const matches=sources.filter(source=>typeof source.repo==='string'&&child.scope.toLowerCase().includes(source.repo.toLowerCase()));
      const selected=matches.length?matches:sources.length===1?sources:[];
      if(selected.length!==1)throw new Error('Choose one connected GitHub repository for this read.');
      const source=selected[0],config=await settings(owner);if(!config.githubToken)throw new Error('Connect GitHub before reading the current repository.');
      const token=await unseal(config.githubToken,owner);
      const found=await readSelectedSource('github',normalizeSourceSelection('github',source.selection||{}),token,String(source.repo));
      if((await settings(owner)).githubToken!==config.githubToken)throw new Error('The GitHub connection changed during this read.');
      const docs=found.documents.slice(0,8);
      return { evidence: docs.map(doc => evidence(doc.id, doc.title, doc.url, ['github.sourceId','github.commit'])), documents: docs.map(doc => ({ id: doc.id, sourceId:source.id, content:doc.content, provider: 'github' })), sourceRevisions: refsFor(sources,[source.id]) };
    },
    vault: async child => {
      const sources = await scopedSources('note', 'vault');
      const indexed = await loadSourceDocuments(owner, sources, child.scope);
      const indexedIds = new Set(indexed.map(doc => doc.sourceId));
      const saved = sources.filter(source => !source.docSyncToken && !indexedIds.has(source.id) && typeof source.content === 'string')
        .map(source => ({ id: source.id, sourceId: source.id, title: String(source.title || 'Vault note'),
          content: String(source.content), url: sourceCitationUrl(source, runtime().SITE_ORIGIN) ?? undefined }));
      const linked = rankLinkedVault([...indexed, ...saved], sources, child.scope, 8, selectedSourceIds !== null);
      const selected = new Set(linked.ranked.map(doc => doc.sourceId));
      // An action joining this lane persists the revisions of the returned documents.
      // Avoid passing a summary if that join cannot also bind its originals.
      const complete = linked.evidenceIds.every(id => selected.has(id));
      const docs = linked.ranked.filter(doc => complete || linked.kinds.get(doc.id) !== 'wiki');
      if (!docs.length) throw new Error('No eligible vault evidence matched this request.');
      return {
        evidence: docs.map(doc => evidence(doc.id, doc.title || 'Vault note', doc.url, ['vault.sourceId'])),
        documents: docs.map(doc => {
          const heading = linked.headings.get(doc.id);
          const content = doc.content || '';
          return { id: doc.id, sourceId: doc.sourceId, content: (heading ? linkedVaultSection(content, heading) : content).slice(0, 6000), provider: 'vault' };
        }),
        sourceRevisions: refsFor(sources, docs.map(doc => doc.sourceId)),
      };
    },
    calendar: async child => {
      const ownerSettings = await settings(owner), timeZone = validTimeZone(ownerSettings.timeZone) ? String(ownerSettings.timeZone) : 'Europe/London';
      const parsed = parseCalendarAgendaRequest(child.scope, { now: Date.now(), timeZone });
      if (!parsed || 'clarification' in parsed) throw new Error('A specific calendar date is needed.');
      const sources = await scopedSources('calendar');
      const calendarIds = parsed.calendarIds?.length ? parsed.calendarIds : ['primary', ...sources.map(source => typeof source.selection?.calendarId === 'string' ? source.selection.calendarId : 'primary')];
      const found = await readCalendarAgenda(owner, [...new Set(calendarIds)], parsed.date, parsed.timeZone, parsed.endDate ? { endDate: parsed.endDate } : {});
      if (found.status !== 'complete') throw new Error(found.reason);
      const format=(value:number|null)=>value===null?'':new Date(value).toLocaleString('en-GB',{timeZone:parsed.timeZone,dateStyle:'medium',timeStyle:'short'});
      const documents=found.events.slice(0,30).map(event=>({id:`calendar:${event.calendarId}:${event.id}`,sourceId:sources.find(source=>source.selection?.calendarId===event.calendarId)?.id||null,provider:'calendar',content:`${event.title}\n${event.allDay?`${event.day} · all day`:`${format(event.start)} – ${format(event.end)} (${parsed.timeZone})`}${event.location?`\nLocation: ${event.location}`:''}`}));
      return { evidence: found.events.slice(0, 30).map(event => evidence(`calendar:${event.calendarId}:${event.id}`, event.title, event.url, ['calendar.event.id', 'calendar.event.etag'])),documents,sourceRevisions:refsFor(sources,documents.map(doc=>doc.sourceId)) };
    },
    public_research: async (child, signal) => {
      // `scope` is installed only from explicitPublicQuery during admission;
      // the durable public child never sees protected sibling documents.
      const parent = await compositionParent(owner, child.parentId); if (!parent) throw new Error('The composition parent is unavailable.');
      const probe = async (parentId: string) => { const current = await compositionParent(owner, parentId); return current ? { fence: current.lease.fence, status: current.status, leaseUntil: current.lease.until, privacyRevision: await currentPrivacyRevision(owner) } : null; };
      const durable = await createResearchChild(owner, { parentRunId: child.parentId, parentFence: child.parentFence, parentPrivacyRevision: parent.privacyRevision, stepId: child.id, publicQuery: child.scope, requestText: parent.request, budgetMs: Math.min(20_000, Math.max(1_000, child.deadlineAt - Date.now())) });
      const done = await runResearchChild(owner, durable.id, async (query, abort) => {
        const found = await researchWeb(query, abort);
        return found.citations.map(citation => ({ title: citation.title, url: citation.url, content: citation.modelClaimContext || 'Limited public research result.', binding: citation.modelClaimContext ? 'model_claim_context' as const : 'limited_summary' as const }));
      }, probe, { signal });
      const joined = await joinResearchChild(owner, done.id, probe, { parentRunId: child.parentId, stepId: child.id, parentFence: child.parentFence });
      if (joined.status !== 'ok') throw new Error(joined.reason);
      return { evidence: joined.evidence.map((citation, index) => evidence(`public:${index + 1}`, citation.title, citation.url, ['public.url'])), documents: joined.evidence.map((citation, index) => ({ id: `public:${index + 1}`, sourceId: null, content: citation.snippet, provider: 'public_research' })),receipt:{id:done.id,provider:'public_research',status:'verified' as const} };
    },
    browserForm: {
      // Propose binds only a current companion inspection. It creates no grant,
      // performs no DOM operation and never treats owner text as a field value.
      prepare: async input => {
        const forms = browserForms(db(), { siteOrigin: runtime().SITE_ORIGIN || 'https://oron.invalid' });
        const state = await forms.state(owner);
        const grants=state.grants.filter(item => item.compositionParentId === input.parentId && item.compositionChildId === input.childId);
        const requiresSubmit=/\bsubmit\b/i.test(input.scope);
        const filled=grants.find(item=>item.operation==='browser.form.fill'&&item.status==='filled');
        const submitted=grants.find(item=>item.operation==='browser.form.submit_owned'&&item.status==='submitted');
        const grant = requiresSubmit?submitted&&filled?submitted:grants.find(item=>item.status==='unknown'||item.status==='approved'||item.status==='claimed'):filled||grants[0];
        if (grant) {
          if (grant.status === 'unknown') throw new Error('The browser receipt is unknown; inspect the existing grant before any retry.');
          if (grant.status === 'filled' || grant.status === 'submitted') {
            const receipt = await forms.compositionReceipt(owner, { parentId: input.parentId, childId: input.childId, grantId: grant.id });
            return { receipt: { id: receipt.receiptId || grant.id, provider: 'browser', status: 'verified' as const },sourceRevisions:receipt.sourceRevisions };
          }
          return { status: 'awaiting_approval' as const, receipt: { id: grant.id, provider: 'browser', status: 'pending_review' as const } };
        }
        try {
          const siblings = (await compositionChildren(owner, input.parentId)).filter(child => (child.status === 'succeeded' || child.status === 'partial') && child.documents?.length);
          // Evidence is purpose-bound to this child. The browser store validates
          // its child row, parent fence/privacy and source refs before exposing a
          // Public research can only join the separate message/description path.
          const available=siblings.flatMap(child=>(child.documents||[]).map(doc=>doc.provider));
          const selectors=compositionEvidenceProviders(input.scope,available);
          const scopedEvidence = siblings.filter(child => child.lane !== 'public_research'&&child.documents?.some(doc=>selectors.includes(doc.provider))).map(child => ({ childId: child.id,providers:selectors }));
          const publicEvidence = siblings.filter(child => child.lane === 'public_research'&&selectors.includes('public_research')).map(child => ({ childId: child.id }));
          const proposal = await forms.propose(owner, { compositionParentId: input.parentId, childId: input.childId, scope: input.scope, idempotencyKey: input.idempotencyKey, scopedEvidence, publicEvidence });
          return { status: 'awaiting_approval' as const, receipt: { id: proposal.reviewId, provider: 'browser', status: 'pending_review' as const } };
        } catch (error) {
          if (error instanceof Error && /Inspect the requested form/i.test(error.message)) return { status: 'awaiting_approval' as const, receipt: { id: `browser-inspection-needed:${input.childId}`, provider: 'browser', status: 'pending_review' as const } };
          throw error;
        }
      },
    },
    action_email: actionDraft,
    action_calendar: actionDraft,
    action_task: actionDraft,
    action_notion: actionDraft,
  };
  // Selecting saved sources is a capture-only boundary. Never silently broaden
  // those captures into an account-wide live search, including Gmail history.
  if(selectedSourceIds!==null)for(const lane of ['calendar','gmail','drive','notion','github'] as const){
    adapters[lane]=async child=>{
      const sources=await scopedSources(lane);
      const docs=(await loadSourceDocuments(owner,sources,child.scope)).slice(0,12);
      if(!docs.length)throw new Error('No evidence matched within the selected saved captures.');
      return {evidence:docs.map(doc=>evidence(doc.id,doc.title,doc.url,['selected_source.capture'])),documents:docs.map(doc=>({id:doc.id,sourceId:doc.sourceId,content:doc.content,provider:lane})),sourceRevisions:refsFor(sources,docs.map(doc=>doc.sourceId))};
    };
  }
  // The full capability graph stays bounded by grouping only independent reads.
  // The individual provider adapters above are still the real guarded readers;
  // this wrapper merely joins their independently proven outputs in one child.
  adapters.private_reads = async (child, signal) => {
    const steps = child.substeps?.length ? child.substeps : (['calendar', 'gmail', 'drive', 'notion', 'github', 'vault'] as const).map(lane => ({ id: `${child.id}:${lane}`, lane, scope: child.scope, status: 'queued' as const }));
    const results: Array<Awaited<ReturnType<NonNullable<CompositionAdapters['gmail']>>>> = [];
    for (const step of steps) {
      const lane = step.lane;
      const adapter = adapters[lane];
      if (!adapter) throw new Error(`${lane} is unavailable.`);
      // Deliberately serial within this bounded child: six internal providers
      // may never escape the parent’s two active calls. The provider sees only
      // its persisted clause, never the concatenated C21 request.
      results.push(await adapter({ ...child, lane, scope: step.scope, operation: ({ calendar: 'calendar.read', gmail: 'gmail.read', drive: 'drive.read', notion: 'notion.read', github: 'github.read', vault: 'vault.read' } as const)[lane] }, signal));
    }
    return {
      evidence: results.flatMap(result => result.evidence || []).slice(0, 48),
      documents: results.flatMap(result => result.documents || []).slice(0, 48),
      sourceRevisions: results.flatMap(result => result.sourceRevisions || []).slice(0, 48),
      receipt: { id: `private-reads:${child.id}`, provider: 'composition', status: 'verified' },
    };
  };
  // Inbox children never infer contacts or call a transport themselves. They
  // observe the provider-owned draft/review/delivery state, so the bridge (or
  // Telegram Business executor) remains the sole delivery claim boundary.
  const inboxLane = async (child: Parameters<NonNullable<CompositionAdapters['inbox_whatsapp']>>[0], provider: 'whatsapp' | 'telegram') => {
    const requestedId = /\b(?:inbox\s+)?draft\s+((?:inbox-)?[a-f0-9-]{16,128})\b/i.exec(child.scope)?.[1];
    if (!requestedId) throw new Error(`${provider === 'whatsapp' ? 'WhatsApp' : 'Telegram Business'} requires the exact linked inbound draft ID; a composition never selects the newest private message.`);
    const draft = (await ownerInbox().list(owner)).find(item => item.id === requestedId && item.event.provider === provider);
    if (!draft) throw new Error('The exact linked private inbox draft is unavailable or belongs to another provider.');
    const linkId=`composition-inbox-${draft.id}`;
    const oldLink=await db().prepare("SELECT data FROM records WHERE owner=? AND kind='composition-inbox-link' AND id=?").bind(owner,linkId).first<{data:string}>();
    if(!oldLink){
      if(!['draft','approved','sending'].includes(draft.status))throw new Error('Choose an unsent linked draft for this task; a prior delivery cannot satisfy a new reply.');
      const guard=compositionLiveGuard(owner,child.parentId,child.parentFence),at=Date.now();
      await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,'composition-inbox-link',?,?,? WHERE 1=1 ${guard.sql} ON CONFLICT(id) DO NOTHING`).bind(linkId,owner,JSON.stringify({parentId:child.parentId,childId:child.id,draftId:draft.id,eventHash:draft.eventHash,provider,accountGeneration:draft.accountGeneration}),at,at,...guard.bindings).run();
    }
    const linked=await db().prepare("SELECT data FROM records WHERE owner=? AND kind='composition-inbox-link' AND id=?").bind(owner,linkId).first<{data:string}>();
    const binding=linked?JSON.parse(linked.data):null;
    if(!binding||binding.parentId!==child.parentId||binding.childId!==child.id||binding.provider!==provider||binding.eventHash!==draft.eventHash||binding.accountGeneration!==draft.accountGeneration)throw new Error('This private inbox draft is bound to a different task or incoming message.');
    if (draft.status === 'unknown') throw new Error('The inbox delivery receipt is unknown; inspect the original private chat before retrying.');
    if (draft.status === 'sent' && draft.delivery?.providerMessageId) return { receipt: { id: draft.delivery.providerMessageId, provider, status: 'verified' as const } };
    if (!['draft', 'approved', 'sending'].includes(draft.status)) throw new Error(`The linked ${provider} reply is ${draft.status}; create a fresh inbound reply draft.`);
    return { status: 'awaiting_approval' as const, receipt: { id: draft.id, provider, status: 'pending_review' as const } };
  };
  adapters.inbox_whatsapp = async child => inboxLane(child, 'whatsapp');
  adapters.inbox_telegram_business = async child => inboxLane(child, 'telegram');
  adapters.vault_export = async child => {
    const review=await prepareCompositionVault(owner,child);
    return review.status==='verified'?{receipt:{id:review.reviewId,provider:'github',status:'verified' as const},evidence:[evidence(review.reviewId,review.receipt.path,undefined,['vault.path','github.blobSha'])]}:{status:'awaiting_approval' as const,receipt:{id:review.reviewId,provider:'vault',status:'pending_review' as const}};
  };
  const actionOperations = { action_email: 'action.email.draft', action_calendar: 'action.calendar.draft', action_task: 'action.task.draft', action_notion: 'action.notion.draft' } as const;
  const actionBatch = async (child: Parameters<NonNullable<CompositionAdapters['action_batch_a']>>[0], first: number) => {
    const parent=await compositionParent(owner,child.parentId);if(!parent)throw new Error('The parent task is unavailable.');
    const requested = requestedActionKinds(parent.request).map(kind => `action_${kind}` as keyof typeof actionOperations).slice(first, first + 2);
    // Grouping changes scheduling only.  Every member retains a unique
    // idempotency key and owner-review record, never a shared batch approval.
    const kinds = requested.length ? requested : (first ? ['action_task', 'action_notion'] : ['action_email', 'action_calendar']) as Array<keyof typeof actionOperations>;
    const results: Array<{ lane: keyof typeof actionOperations; result: Awaited<ReturnType<typeof actionDraft>> }> = [];
    const actionReceipts = { ...(child.actionReceipts || {}) };
    const actionFailures:Record<string,string>={};
    for (const lane of kinds) {
      try {
        const result = await actionDraft({ ...child, lane, scope:parent.intent.actionScopes?.[lane]||parent.intent.scopes[lane]||child.scope, operation: actionOperations[lane], idempotencyKey: `${child.idempotencyKey}:${lane}`, receiptRefs: actionReceipts[lane] ? [actionReceipts[lane]] : [] });
        if (result.receipt) actionReceipts[lane] = result.receipt.id;
        results.push({ lane, result });
      } catch (error) {
        // This is a pre-write eligibility failure, not an unknown write.  A
        // healthy sibling action keeps its own durable receipt and proceeds.
        if (!(error instanceof Error) || !/^Required (?:evidence|details):/.test(error.message)) throw error;
        actionFailures[lane]=error.message.slice(0,500);
      }
    }
    const receipts = results.map(({ result }) => result.receipt).filter((receipt): receipt is NonNullable<typeof receipt> => !!receipt);
    const pending=results.some(({ result })=>result.status==='awaiting_approval'),failed=Object.keys(actionFailures).length;
    return { receipts, actionReceipts, actionFailures,...(failed?{detail:Object.entries(actionFailures).map(([lane,reason])=>`${lane.replace('action_','')}: ${reason}`).join(' ').slice(0,1000)}:{}),status:pending?'awaiting_approval' as const:failed?(results.length?'partial' as const:'failed' as const):undefined };
  };
  adapters.action_batch_a = async child => actionBatch(child, 0);
  adapters.action_batch_b = async child => actionBatch(child, 2);
  return adapters;
}

/** Actual product entry point.  It returns null for all ordinary turns. */
export async function maybeRunComposedTurn(owner: string, input: { conversationId: string; message: string; head: string | null; /** Stable inbound turn/workflow key, if this call is a retryable request. */ requestId?: string | null; continuation?: boolean; selectedSourceIds?: string[] | null; attachments?: number }) {
  const intent = admitComposedIntent(input.message, input);
  if (!intent) return null;
  const reservation = await reserveComposition(owner, { conversationId: input.conversationId, intent, head: input.head, requestId: input.requestId, selectedSourceIds: input.selectedSourceIds ?? null });
  let parent = reservation.parent;
  if (['succeeded', 'partial', 'awaiting_approval', 'failed', 'cancelled', 'stale'].includes(parent.status)) return { parent, children: await compositionChildren(owner, parent.id), replay: !reservation.created };
  const claimed = await claimComposition(owner, parent.id);
  if (!claimed) return { parent, children: await compositionChildren(owner, parent.id), replay: !reservation.created };
  parent = claimed;
  // One bounded parent run may drain at most eight children, two at a time.
  for (let batches = 0; batches < Math.ceil(8 / 2); batches++) {
    const advanced = await runComposition(owner, parent.id, defaultCompositionAdapters(owner, input.selectedSourceIds ?? null), parent.lease.fence);
    if (!advanced || advanced.status !== 'running') { parent = advanced ?? parent; break; }
    parent = advanced;
  }
  return { parent, children: await compositionChildren(owner, parent.id), replay: !reservation.created };
}

/** API-safe public status: child scopes (which may contain private request text) stay server-side. */
export async function publicComposition(owner: string, id: string) {
  const parent = await compositionParent(owner, id); if (!parent) return null;
  const children = await compositionChildren(owner, id);
  return { id: parent.id, status: parent.status, budget: parent.budget, children: children.map(child => ({ id: child.id, lane: child.lane, operation: child.operation, status: child.status, receiptRefs: child.receiptRefs, evidence: child.evidence.map(item => ({ id: item.id, title: item.title, url: item.url, fieldPaths: item.fieldPaths || [] })), detail: child.detail })) };
}

export async function advanceComposition(owner: string, id: string) {
  const claimed = await claimComposition(owner, id); if (!claimed) return publicComposition(owner, id);
  let parent = claimed;
  for (let batch = 0; batch < Math.ceil(8 / 2); batch++) {
    const next = await runComposition(owner, id, defaultCompositionAdapters(owner, claimed.selectedSourceIds), claimed.lease.fence);
    if (!next || next.status !== 'running') break;
    parent = next;
  }
  return publicComposition(owner, parent.id);
}

export async function cancelComposedTurn(owner: string, id: string) { await cancelComposition(owner, id); return publicComposition(owner, id); }
