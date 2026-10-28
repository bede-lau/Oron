import type {ModelStageReceipt,WebResearch} from './web-research';

export type VenueAccounting={v:number;stages:ModelStageReceipt[];usageStatus:string;costStatus:string;costUsd:number|null;searchCount:number|null;limitation:string};
export type VenueResearchReceipt={query:string;usedWeb:boolean;evidence?:WebResearch;accounting:VenueAccounting};

export function venueReceiptRows(receipt:VenueResearchReceipt):{label:string;value:string}[]{
 const accounting=receipt.accounting;
 return [
  {label:'Public venue query',value:receipt.query||'Not established'},
  {label:'Public research',value:receipt.usedWeb?'Attempted':'Not requested'},
  {label:'Web searches',value:accounting.searchCount===null?'Unknown':String(accounting.searchCount)},
  {label:'Usage coverage',value:accounting.usageStatus},
  ...accounting.stages.map(stage=>({label:`${stage.stage}: ${stage.model}`,value:`${stage.status}; input tokens: ${stage.usage?.input_tokens??'unknown'}; output tokens: ${stage.usage?.output_tokens??'unknown'}; web searches: ${stage.searchCount??'unknown'}`})),
  {label:'Cost',value:accounting.costStatus==='not_used'?'No model or research request':accounting.costUsd===null?'Unknown, not zero':`$${accounting.costUsd}`},
  {label:'Accounting limitation',value:accounting.limitation},
  ...(receipt.evidence?[{label:'Evidence retrieved',value:receipt.evidence.retrievedAt},{label:'Cited public sources',value:receipt.evidence.citations.map(citation=>`${citation.title}: ${citation.url}`).join('\n')||'No verified citation'}]:[]),
  ...(receipt.evidence?.sourceVerification?[
   {label:'Public page verification',value:receipt.evidence.sourceVerification.status},
   {label:'Public page requests / body bytes',value:`${receipt.evidence.sourceVerification.requests} / ${receipt.evidence.sourceVerification.bytes}`},
   {label:'Public page cost',value:'No provider fee; transport cost unknown, not a measured zero total'},
   {label:'Public fetch boundary',value:receipt.evidence.sourceVerification.networkBoundary},
   ...receipt.evidence.sourceVerification.pages.map(page=>({label:`Retrieved page: ${page.url}`,value:`${page.status}; final URL: ${page.finalUrl||'not requested'}; requests: ${page.requests}; body bytes: ${page.bytes}; provenance: ${page.provenance}`})),
  ]:[]),
 ];
}
