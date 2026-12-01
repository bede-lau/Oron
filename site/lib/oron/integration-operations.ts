import type {ActionKind} from './workflow-contracts';

/**
 * Code-owned registry of every integration operation Oron may perform. Direct
 * agent routes, workflow modules, action providers, inbox bridges, the research
 * child and the browser companion all resolve their capability here before
 * touching a provider, so scope, approval class and side-effect kind are one
 * shared typed contract rather than per-route conventions.
 *
 * The registry never executes anything: executors stay where they are and are
 * bound by `executor`; `assertOperation` is the fail-closed gate they call.
 */
export type OperationKind='read'|'write';
export type IntegrationProvider='contacts'|'gmail'|'drive'|'notion'|'github'|'vault'|'calendar'|'tasks'|'web'|'links'|'sources'|'telegram'|'whatsapp'|'browser'|'research'|'mcp';
export type ApprovalClass='none'|'owner_review'|'owner_review_owned_fixture';
export type OperationExecutor='agent.direct'|'workflow.module'|'action.provider'|'inbox.bridge'|'browser.companion'|'research.child'|'forms.pilot'|'mcp.client';
export type IntegrationOperation={
 id:string;
 provider:IntegrationProvider;
 kind:OperationKind;
 /** Human-readable scope statement; executors enforce the concrete bounds. */
 scope:string;
 approval:ApprovalClass;
 /** Replays of the same owner turn must not repeat the side effect. */
 idempotent:boolean;
 executor:OperationExecutor;
 /** Workflow modules that run under this operation. */
 modules?:readonly string[];
 actionKind?:ActionKind;
 /** Selected-source scoping may narrow (never widen) this operation. */
 selectedScopeAllowed:boolean;
};

const op=(value:IntegrationOperation)=>[value.id,value] as const;
export const INTEGRATION_OPERATIONS:Readonly<Record<string,IntegrationOperation>>=Object.freeze(Object.fromEntries([
 op({id:'gmail.read',provider:'gmail',kind:'read',scope:'Bounded Gmail history search over the owner’s connected mailbox; subject/body text only; no sends.',approval:'none',idempotent:true,executor:'workflow.module',modules:['gmail.search'],selectedScopeAllowed:false}),
 op({id:'drive.read',provider:'drive',kind:'read',scope:'Named-file lookup or saved-document search within selected Drive scopes; supported text types only.',approval:'none',idempotent:true,executor:'workflow.module',modules:['drive.lookup'],selectedScopeAllowed:false}),
 op({id:'notion.read',provider:'notion',kind:'read',scope:'Saved shared Notion page documents (bounded recursive text).',approval:'none',idempotent:true,executor:'agent.direct',selectedScopeAllowed:true}),
 op({id:'github.read',provider:'github',kind:'read',scope:'Saved documents of the selected repository and bounded linked public GitHub pages.',approval:'none',idempotent:true,executor:'agent.direct',selectedScopeAllowed:true}),
 op({id:'vault.read',provider:'vault',kind:'read',scope:'Manual/vault notes already imported as owner sources (provider note, origin vault).',approval:'none',idempotent:true,executor:'agent.direct',selectedScopeAllowed:true}),
 op({id:'sources.read',provider:'sources',kind:'read',scope:'Ranked search across saved owner sources.',approval:'none',idempotent:true,executor:'workflow.module',modules:['sources.search'],selectedScopeAllowed:true}),
 op({id:'calendar.agenda.read',provider:'calendar',kind:'read',scope:'Selected calendars + primary; one local day or ≤31-day range; ≤6 calendars; ≤8 pages each.',approval:'none',idempotent:true,executor:'agent.direct',selectedScopeAllowed:false}),
 op({id:'calendar.availability.read',provider:'calendar',kind:'read',scope:'Busy intervals of selected calendars for one bounded scope.',approval:'none',idempotent:true,executor:'agent.direct',selectedScopeAllowed:false}),
 op({id:'web.search',provider:'web',kind:'read',scope:'Validated public query only; never private data.',approval:'none',idempotent:true,executor:'workflow.module',modules:['web.research'],selectedScopeAllowed:false}),
 op({id:'links.read',provider:'links',kind:'read',scope:'Trusted-host public pages linked from evidence.',approval:'none',idempotent:true,executor:'workflow.module',modules:['links.read'],selectedScopeAllowed:false}),
 op({id:'mcp.remote.read',modules:['mcp.tool'],provider:'mcp',kind:'read',scope:'Remote HTTP MCP tool call on a connection the owner reviewed in Settings (approval lives on the connection, not the call): approved server identity and tool schema revision only, bounded timeout and output size, results are untrusted data; no writes, no credentials exposed.',approval:'none',idempotent:true,executor:'mcp.client',selectedScopeAllowed:false}),
 op({id:'research.subtask',provider:'research',kind:'read',scope:'Bounded read-only public research child: validated public_query, budget/deadline, cited evidence; no private sources, writes or forms.',approval:'none',idempotent:true,executor:'research.child',modules:['research.subtask'],selectedScopeAllowed:false}),
 op({id:'action.contacts.create',provider:'contacts',kind:'write',scope:'Create one contact with the reviewed name and email in the selected Google address book.',approval:'owner_review',idempotent:true,executor:'action.provider',selectedScopeAllowed:false}),
 op({id:'action.gmail.label.create',provider:'gmail',kind:'write',scope:'Create one reviewed user label by its exact name.',approval:'owner_review',idempotent:true,executor:'action.provider',selectedScopeAllowed:false}),
 op({id:'action.email.send',provider:'gmail',kind:'write',scope:'One reviewed email to the exact recipient in the owner request.',approval:'owner_review',idempotent:true,executor:'action.provider',modules:['action.email'],actionKind:'email',selectedScopeAllowed:false}),
 op({id:'action.calendar.create',provider:'calendar',kind:'write',scope:'One reviewed event on the inspected calendar.',approval:'owner_review',idempotent:true,executor:'action.provider',modules:['action.calendar'],actionKind:'calendar',selectedScopeAllowed:false}),
 op({id:'action.calendar.update',provider:'calendar',kind:'write',scope:'One reviewed update of an exact re-read event revision.',approval:'owner_review',idempotent:true,executor:'action.provider',actionKind:'calendar',selectedScopeAllowed:false}),
 op({id:'action.calendar.cancel',provider:'calendar',kind:'write',scope:'One reviewed cancellation of a standalone event organized by the primary Calendar, with no guests, at its inspected version.',approval:'owner_review',idempotent:true,executor:'action.provider',selectedScopeAllowed:false}),
 op({id:'action.task.create',provider:'tasks',kind:'write',scope:'One reviewed Google Task on the inspected list.',approval:'owner_review',idempotent:true,executor:'action.provider',modules:['action.task'],actionKind:'task',selectedScopeAllowed:false}),
 op({id:'action.notion.append',provider:'notion',kind:'write',scope:'One reviewed append to the inspected shared page.',approval:'owner_review',idempotent:true,executor:'action.provider',modules:['action.notion'],actionKind:'notion',selectedScopeAllowed:false}),
 op({id:'vault.export',provider:'vault',kind:'write',scope:'Export selected app-owned vault pages to the configured GitHub vault folder with base-SHA checks.',approval:'owner_review',idempotent:true,executor:'agent.direct',selectedScopeAllowed:true}),
 op({id:'telegram.reply',provider:'telegram',kind:'write',scope:'Reply only to the linked owner chat.',approval:'none',idempotent:true,executor:'inbox.bridge',selectedScopeAllowed:false}),
 op({id:'inbox.reply.send',provider:'whatsapp',kind:'write',scope:'One owner-approved reply to the exact original private message via the paired bridge.',approval:'owner_review',idempotent:true,executor:'inbox.bridge',selectedScopeAllowed:false}),
 op({id:'form.receipt.pilot',provider:'browser',kind:'write',scope:'Internal receipt pilot for the inspected pilot field set; no live page, no third-party submit.',approval:'owner_review',idempotent:true,executor:'forms.pilot',selectedScopeAllowed:false}),
 op({id:'inbox.reply.send.telegram',provider:'telegram',kind:'write',scope:'One owner-approved reply to the exact original private message via the connected Telegram Business account (never the owner bot chat).',approval:'owner_review',idempotent:true,executor:'inbox.bridge',selectedScopeAllowed:false}),
 op({id:'browser.form.fill',provider:'browser',kind:'write',scope:'Fill reviewed visible supported controls on the bound tab/origin; never submit or navigate.',approval:'owner_review',idempotent:true,executor:'browser.companion',selectedScopeAllowed:false}),
 op({id:'browser.form.submit_owned',provider:'browser',kind:'write',scope:'Submit only the temporary owner-owned fixture origin; distinct approval, idempotency and receipt.',approval:'owner_review_owned_fixture',idempotent:true,executor:'browser.companion',selectedScopeAllowed:false}),
]));

export class IntegrationOperationError extends Error{constructor(message:string){super(message);this.name='IntegrationOperationError';}}

export function operationFor(id:string):IntegrationOperation{
 const operation=INTEGRATION_OPERATIONS[id];
 if(!operation)throw new IntegrationOperationError(`Unregistered integration operation: ${id}`);
 return operation;
}
export function operationForModule(moduleId:string):IntegrationOperation|null{
 return Object.values(INTEGRATION_OPERATIONS).find(operation=>operation.modules?.includes(moduleId))??null;
}
export function operationForAction(kind:string):IntegrationOperation{
 const id=kind==='contact'?'action.contacts.create':kind==='gmail-label'?'action.gmail.label.create':kind==='email'?'action.email.send':kind==='calendar'?'action.calendar.create':kind==='calendar-update'?'action.calendar.update':kind==='calendar-cancel'?'action.calendar.cancel':kind==='task'?'action.task.create':kind==='notion'?'action.notion.append':null;
 if(!id)throw new IntegrationOperationError(`No registered operation for action kind: ${kind}`);
 return operationFor(id);
}
/** Fail closed when an executor is about to run outside its registered contract. */
export function assertOperation(id:string,expected:Partial<Pick<IntegrationOperation,'kind'|'provider'|'approval'|'executor'>>):IntegrationOperation{
 const operation=operationFor(id);
 for(const key of ['kind','provider','approval','executor'] as const){
  if(expected[key]!==undefined&&operation[key]!==expected[key])throw new IntegrationOperationError(`Operation ${id} is ${key}=${operation[key]}, not ${expected[key]}`);
 }
 return operation;
}
/** The saved-source provider that stores notes for an operation provider (vault notes are `note` sources with origin `vault`). */
export function sourceProviderFor(provider:string):string{return provider==='vault'?'note':provider;}
