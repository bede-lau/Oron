import type {BrowserEvidence, BrowserReviewedField} from './browser-forms';

type Row={id:string;kind:string;data:string;created_at:number;updated_at:number};
type InspectionField={id:string;label:string;name:string};
type DraftField={label:string;value:string};
type DraftResult={fields?:DraftField[];notes?:unknown};
type DraftForm=(owner:string,url:string,labels:string[])=>Promise<DraftResult>;

export type BrowserSuggestion={id:string;label:string;value:string;evidence?:BrowserEvidence;status:'sourced'|'needs_input';reason?:string;sourceLabel?:string;quote?:string};
export type BrowserSuggestionResult={fields:BrowserSuggestion[];notes:string[];mode:'personal-sources'|'proposal-evidence'};

export type Fact={kind:Exclude<BrowserEvidence['kind'],'owner'>;id:string;revision:number;content:string;title:string;sourceId?:string;sourceRevision?:number};
const readable=(value:unknown)=>typeof value==='string'?value:'';
const eligible=(data:Record<string,unknown>)=>!['revoked','denied','disconnected','forgotten'].includes(String(data.accessStatus||''))&&(!data.expiresAt||Number(data.expiresAt)>Date.now());
const sourceAvailable=(data:Record<string,unknown>)=>eligible(data)&&['ready','stale'].includes(String(data.status||''));
const revision=(data:Record<string,unknown>,row:Row)=>Number(data.revision??data.parentRevision??data.version??data.syncedAt??row.updated_at);

function quoteFor(content:string,value:string){
 const offset=content.indexOf(value);if(offset<0)return null;
 const before=Math.max(content.lastIndexOf('\n',offset),content.lastIndexOf('.',offset),content.lastIndexOf(';',offset),content.lastIndexOf('!',offset),content.lastIndexOf('?',offset));
 const after=[content.indexOf('\n',offset+value.length),content.indexOf('.',offset+value.length),content.indexOf(';',offset+value.length),content.indexOf('!',offset+value.length),content.indexOf('?',offset+value.length)].filter(index=>index>=0).sort((a,b)=>a-b)[0]??content.length;
 const quote=content.slice(before+1,Math.min(after+1,before+1+800)).trim();return quote&&quote.includes(value)?quote:null;
}
function sameLabel(a:string,b:string){return a.trim().toLocaleLowerCase()===b.trim().toLocaleLowerCase();}
function asNotes(value:unknown){return Array.isArray(value)?value.filter((item):item is string=>typeof item==='string').slice(0,8):[];}
function unresolved(field:InspectionField,reason:string):BrowserSuggestion{return{id:field.id,label:field.label||field.name,value:'',status:'needs_input',reason};}

/** Current, authorized owner records (memories, connected sources such as GitHub and Drive, their documents, wiki pages) with the revision each citation is later re-checked against. */
export async function facts(database:D1Database,owner:string):Promise<Fact[]>{
 const result=await database.prepare("SELECT * FROM records WHERE owner=? AND kind IN ('source','memory','source-document','document','wiki-page') ORDER BY updated_at DESC LIMIT 500").bind(owner).all<Row>();
 const rows=result.results||[],sources=new Map<string,{revision:number;data:Record<string,unknown>}>();
 for(const row of rows)if(row.id&&row.data){const data=JSON.parse(row.data) as Record<string,unknown>;if(row.kind==='source')sources.set(row.id,{revision:revision(data,row),data});}
 return rows.flatMap<Fact>(row=>{
  const data=JSON.parse(row.data) as Record<string,unknown>,storageKind=row.kind;
  const text=[data.content,data.text,data.value,data.summary].map(readable).filter(Boolean).join('\n');
  if(!text||!eligible(data))return [];
  if(storageKind==='source'){if(!sourceAvailable(data))return [];return [{kind:'source' as const,id:row.id,revision:revision(data,row),content:text,title:readable(data.title)||'Connected source'}];}
  if(storageKind==='memory')return [{kind:'memory' as const,id:row.id,revision:revision(data,row),content:text,title:readable(data.title)||'Saved memory'}];
  if(storageKind==='wiki-page')return [{kind:'wiki-page' as const,id:row.id,revision:revision(data,row),content:text,title:readable(data.title)||'Wiki page'}];
  if(storageKind==='source-document'||storageKind==='document'){
   const sourceId=readable(data.sourceId),parent=sources.get(sourceId);if(!sourceId||!parent||!sourceAvailable(parent.data))return [];
   return [{kind:storageKind,id:row.id,revision:revision(data,row),content:text,title:readable(data.title)||'Source document',sourceId,sourceRevision:parent.revision}];
  }
  return [];
 });
}

/**
 * Resolves only values that occur verbatim in a current, authorized record.
 * Model output may choose labels and prose, but it is never treated as evidence.
 */
export async function suggestBrowserFields(database:D1Database,owner:string,input:{url:string;fields:InspectionField[];draft?:DraftForm;proposalFields?:BrowserReviewedField[]}):Promise<BrowserSuggestionResult>{
 if(input.proposalFields){
  const byId=new Map(input.proposalFields.map(field=>[field.id,field]));
  return {mode:'proposal-evidence',notes:['Suggestions are restricted to the composition proposal’s verified fields.'],fields:input.fields.map(field=>{
   const proposal=byId.get(field.id);if(!proposal)return unresolved(field,'No verified proposal value is available for this field.');
   return {id:field.id,label:field.label||field.name,value:proposal.value,evidence:proposal.evidence,status:proposal.evidence.kind==='owner'?'needs_input':'sourced',...(proposal.evidence.kind==='owner'?{reason:'Confirm this proposed value yourself before filling.'}:{quote:proposal.evidence.quote})};
  })};
 }
 if(!input.draft)return {mode:'personal-sources',notes:['Suggestions need a manual value because no scoped evidence was supplied.'],fields:input.fields.map(field=>unresolved(field,'No source-grounded suggestion is available.'))};
 const draft=await input.draft(owner,input.url,input.fields.map(field=>field.label||field.name));
 const available=await facts(database,owner);
 return {mode:'personal-sources',notes:asNotes(draft.notes),fields:input.fields.map(field=>{
  const candidate=(draft.fields||[]).find(item=>sameLabel(item.label,field.label||field.name));
  if(!candidate?.value)return unresolved(field,'No verified value was suggested.');
  const fact=available.find(item=>{
   const quote=quoteFor(item.content,candidate.value);return !!quote;
  });
  if(!fact)return unresolved(field,'The suggestion is not quoted verbatim in an available source. Enter and confirm it yourself.');
  const quote=quoteFor(fact.content,candidate.value)!;
  const evidence:BrowserEvidence={kind:fact.kind,id:fact.id,revision:fact.revision,quote,...(fact.sourceId?{sourceId:fact.sourceId,sourceRevision:fact.sourceRevision}:{})};
  return {id:field.id,label:field.label||field.name,value:candidate.value,evidence,status:'sourced',sourceLabel:fact.title,quote};
 })};
}
