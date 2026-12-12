import type { SourceRevisionRef } from './source-revision-proof';
import type {ContactCreateAction} from './contact-create';
export type EmailAction={kind:'email';to:string;subject:string;body:string};
/** A booking drafted from a checked free interval: its current interval is re-read right before the write. */
export type AvailabilityCheck={calendars:string[];start:number;end:number;checkedAt:number;allowOverlap?:{calendarId:string;timeZone:string}};
/** `colorId` is the Google Calendar event colour identifier ("1"–"11"; "9" is blue). */
export type CalendarAction={kind:'calendar';calendarId:string;title:string;start:string;end:string;timeZone:string;description:string;location:string;allDay?:boolean;colorId?:string;visibility?:'private';/** Ask Google Calendar to attach a new Google Meet conference. */meet?:boolean;/** The location is a venue whose name is also a no-location word (for example a bar called Blank). */literalLocation?:boolean};
/** A public venue candidate must be confirmed before it is applied to an event. */
export type CalendarLocationCandidate={name:string;address:string;url:string};
/** A researched venue awaiting confirmation for one existing, unapproved calendar update draft. */
export type PendingCalendarUpdateLocation={actionId:string;revision:number;candidate:CalendarLocationCandidate};
/** Validated event details retained while the user supplies a missing end time. */
export type PendingCalendarAction=Pick<CalendarAction,'calendarId'|'title'|'start'|'timeZone'|'description'|'location'>&{locationCandidate?:CalendarLocationCandidate;pendingEndTime?:string;pendingConfirmation?:'location'|'end_time';pendingLocationArea?:boolean;pendingLocationBranch?:boolean;locationSearchArea?:string;restaurantSearchTerm?:string};
/** A reviewed, conditional edit of one already-read timed Calendar event. */
export type CalendarUpdateAction={kind:'calendar-update';calendarId:string;eventId:string;title:string;timeZone:string;start:string;end:string;location:string;literalLocation?:boolean;previous:{start:string;end:string;location:string;etag:string;updated:string}};
/** A frozen snapshot of one personal event on the verified primary Calendar. */
export type CalendarCancellationAction={kind:'calendar-cancel';eventId:string;title:string;timeZone:string;start:string;end:string;allDay:boolean;etag:string};
export type TaskAction={kind:'task';taskListId:string;title:string;notes:string;due:string|null};
export type NotionAction={kind:'notion';pageId:string;text:string};
export type GmailLabelAction={kind:'gmail-label';name:string};
export type ActionPayload=ContactCreateAction|GmailLabelAction|EmailAction|CalendarAction|CalendarUpdateAction|CalendarCancellationAction|TaskAction|NotionAction;
export type ActionProviderReceipt={provider:'contacts'|'gmail'|'calendar'|'tasks'|'notion';externalId:string;url:string;verified:boolean;detail:string};
export type ActionReconcileOptions={receipt?:ActionProviderReceipt;notBefore?:number;manual?:boolean};
/** Owner-scoped canonical event identity. `key` is the payload tuple (one key for evidence, ordinary and legacy creates of the same event); `uid` is lookup evidence only; `separateFrom` lists calendar event ids the owner explicitly reviewed as different events. */
export type EventIdentity={key:string;source:'ics-uid'|'title-interval'|'payload';uid?:string;calendars:string[];separateFrom?:string[]};
export type EvidenceRef={kind:'gmail'|'calendar'|'attachment'|'public-page'|'saved-source';id:string;url:string;title:string};
export type InviteCommitmentBinding={id:string;event:{name:string;terms:string[];quoted:boolean};gmailId:string};
export type WhatsAppMeetingBinding={sourceId:string;revision:number;eventHash:string;payloadHash:string}&(
 {kind:'whatsapp';accountId:string;generation:string}|{kind:'owner_supplied'});
export type ActionRecord={commitmentTask?:{id:string;confirmationId:string;revision:number};workflowRunId?:string;inviteCommitment?:InviteCommitmentBinding;whatsAppMeeting?:WhatsAppMeetingBinding;executionStartedAt?:number;executionSurface?:'web';availabilityCheck?:AvailabilityCheck;eventIdentity?:EventIdentity;evidenceRefs?:EvidenceRef[];duplicateOf?:{id:string;url:string;title:string};unresolvedMatches?:{id:string;url:string;title:string}[];target?:{id:string;title:string;url:string;type:'page'|'account'};id:string;revision:number;payload:ActionPayload;status:'draft'|'approved'|'executing'|'succeeded'|'failed'|'unknown'|'cancelled';createdAt:number;updatedAt:number;approval?:{id:string;hash:string;expiresAt:number;connectionHash:string;accountId?:string;target?:{id:string;title:string;url:string;type:'page'|'account'}};receipt?:ActionProviderReceipt;error?:string;executionId?:string;conversationId?:string;sourceRevisions?:Array<SourceRevisionRef & { revision: string | number }>;memoryRevisions?:{id:string;updatedAt:number}[];wikiRevisions?:{id:string;updatedAt:number}[]};
/** Calendar updates use the same Google Calendar permission as calendar creation. */
export type ActionCapabilities=Record<'email'|'calendar'|'task'|'notion',{available:boolean;reason?:string}> & {contact?:{available:boolean;reason?:string};'gmail-label'?:{available:boolean;reason?:string}};
