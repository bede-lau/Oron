export type EmailAction={kind:'email';to:string;subject:string;body:string};
export type CalendarAction={kind:'calendar';calendarId:string;title:string;start:string;end:string;timeZone:string;description:string;location:string};
export type NotionAction={kind:'notion';pageId:string;text:string};
export type ActionPayload=EmailAction|CalendarAction|NotionAction;
export type ActionProviderReceipt={provider:'gmail'|'calendar'|'notion';externalId:string;url:string;verified:boolean;detail:string};
export type ActionReconcileOptions={receipt?:ActionProviderReceipt;notBefore?:number;manual?:boolean};
export type ActionRecord={executionStartedAt?:number;target?:{id:string;title:string;url:string;type:'page'|'account'};id:string;revision:number;payload:ActionPayload;status:'draft'|'approved'|'executing'|'succeeded'|'failed'|'unknown'|'cancelled';createdAt:number;updatedAt:number;approval?:{id:string;hash:string;expiresAt:number;connectionHash:string;target?:{id:string;title:string;url:string;type:'page'|'account'}};receipt?:ActionProviderReceipt;error?:string;executionId?:string;conversationId?:string;sourceRevisions?:{id:string;revision:number}[];memoryRevisions?:{id:string;updatedAt:number}[];wikiRevisions?:{id:string;updatedAt:number}[]};
export type ActionCapabilities=Record<ActionPayload['kind'],{available:boolean;reason?:string}>;
