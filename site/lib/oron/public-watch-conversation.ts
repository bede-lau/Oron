import {parsePublicWatchRequest, type PublicWatchProposal} from './public-watch-store';
import {parseSpecialWatchRequest, type SpecialWatchRequest, type YouTubeVideoWatchRequest} from './special-watch-requests';

type WatchAdmission =
 | {kind:'confirm'}
 | {kind:'special'; request:SpecialWatchRequest|YouTubeVideoWatchRequest}
 | {kind:'page'; request:NonNullable<ReturnType<typeof parsePublicWatchRequest>>}
 | {kind:'needs_link'}
 | {kind:'unavailable'; summary:string};

/** Admission is local. Only the selected watch handler may read a baseline or save a watch. */
export function admitPublicWatchTurn(message:string, proposal?:PublicWatchProposal, waiting?:{request?:unknown}):WatchAdmission|null {
 const text=message.trim();
 if(/^(?:please\s+)?confirm watch[.!]?$/i.test(text)||(proposal&&/^(?:yes|yes please|confirm)[.!]?$/i.test(text))){
  return {kind:'confirm'};
 }
 try{
  const request=parseSpecialWatchRequest(text);
  if(request)return {kind:'special',request};
 }catch(error){
  return {kind:'unavailable',summary:error instanceof Error?error.message:'I could not prepare that watch.'};
 }
 const answersLink=typeof waiting?.request==='string'&&/^https:\/\/\S+$/i.test(text);
 try{
  const request=parsePublicWatchRequest(answersLink?`${waiting.request} ${text}`:text);
  if(request)return {kind:'page',request};
 }catch(error){
  return {kind:'unavailable',summary:error instanceof Error?error.message:'I could not use that page link.'};
 }
 if(/\b(?:don't|do not|never|not|hypothetically)\b/i.test(text))return null;
 const prefix=/^(?:(?:please|can you|could you|would you)\s+)*/i;
 const command=text.replace(prefix,'');
 if(/^(?:watch|monitor|track)\b/i.test(command)&&/\b(?:page|website|webpage|site)\b/i.test(text)&&!/https?:\/\//i.test(text)&&!/\b(?:price|deal|discount)\b/i.test(text)){
  return {kind:'needs_link'};
 }
 if(/^(?:watch|monitor|track|let me know|notify me|alert me)\b/i.test(command)&&/https:\/\//i.test(text)&&/\b(?:price|below|under|deal|discount)\b|[$£€]/i.test(text)){
  return {kind:'unavailable',summary:'I can currently watch supported page text for changes, but I cannot reliably monitor a price threshold yet.'};
 }
 return null;
}
