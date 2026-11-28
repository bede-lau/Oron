import type {WebResearch} from './web-research';
import type {SearchWatchClaim} from './search-watch-extraction';
import type {StructuredSearchCandidate,StructuredWebSearchResult} from './structured-web-search';
import {buildSearchWatchSnapshot,canonicalPublicSearchUrl,type SearchWatchSnapshot} from './public-search-watch';

function structuredClaims(candidates:StructuredSearchCandidate[]):SearchWatchClaim[]{
  return candidates.flatMap(candidate=>{
    let sourceUrl:string;try{sourceUrl=canonicalPublicSearchUrl(candidate.sourceUrl);}catch{return [];}
    const field=<T,>(fact:{value:T;sourceUrl:string;evidenceText:string}|null)=>fact&&canonicalPublicSearchUrl(fact.sourceUrl)===sourceUrl?fact:null;
    const publishedAt=field(candidate.publishedAt),updatedAt=field(candidate.updatedAt),eventDate=field(candidate.eventDate),location=field(candidate.location),price=field(candidate.price),availability=field(candidate.availability),variant=field(candidate.variant);
    return [{sourceUrl,title:candidate.title,summary:candidate.summary,publishedAt:publishedAt?.value||null,publishedAtExcerpt:publishedAt?.evidenceText||null,updatedAt:updatedAt?.value||null,updatedAtExcerpt:updatedAt?.evidenceText||null,eventDate:eventDate?.value||null,eventDateExcerpt:eventDate?.evidenceText||null,location:location?.value||null,locationExcerpt:location?.evidenceText||null,priceAmount:price?.value.amount??null,priceCurrency:price?.value.currency||'unknown',priceUnit:price?.value.unit||'unknown',priceExcerpt:price?.evidenceText||null,availability:availability?.value.state||'unknown',availabilityExcerpt:availability?.evidenceText||null,variant:variant?.value||null,variantExcerpt:variant?.evidenceText||null,conflictingFacts:candidate.conflictingFacts} satisfies SearchWatchClaim];
  });
}

export function structuredSnapshot(result:StructuredWebSearchResult,query:string):SearchWatchSnapshot{
  const claims=structuredClaims(result.items);
  const sourceUrls=new Set<string>();
  for(const item of result.items){try{sourceUrls.add(canonicalPublicSearchUrl(item.sourceUrl));}catch{}}
  const citationByUrl=new Map<string,WebResearch['citations'][number]>();
  for(const item of result.items){try{const url=canonicalPublicSearchUrl(item.sourceUrl);if(!citationByUrl.has(url))citationByUrl.set(url,{url,title:item.title,modelClaimContext:item.summary,modelClaimContexts:[item.summary]});}catch{}}
  const citations=[...citationByUrl.values()];
  const researched:WebResearch={content:result.items.map(item=>item.summary).join('\n\n'),urls:[...new Set([...result.consultedURLs,...sourceUrls])],searchSourceUrls:result.consultedURLs,citations,retrievedAt:new Date(result.checkedAt).toISOString(),receipt:result.receipt,receipts:[result.receipt],evidenceMode:'citation_linked_provider_summary',...(result.status!=='completed'?{partialReason:result.limitation||'Structured search did not complete.'}:{})};
  return buildSearchWatchSnapshot(researched,query,claims);
}

