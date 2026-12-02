import { directCommitmentDocumentId } from './commitment-document-source';
import { redactCredentials } from './credential-guard';
import { directGmailMessageId } from './gmail-commitment-source';

type Provider = 'gmail'|'notion'|'drive';
type Target = {provider:Provider;id:string|null};

const hosts:ReadonlyMap<string,Provider>=new Map([
  ['mail.google.com','gmail'],['drive.google.com','drive'],['docs.google.com','drive'],
  ['www.notion.so','notion'],['notion.so','notion'],['www.notion.site','notion'],['notion.site','notion'],['app.notion.com','notion'],
]);
export const linkedCommitmentLabels:Record<Provider,string> = {gmail:'Gmail',notion:'Notion',drive:'Drive'};

const subject=/\b(?:commitments?|obligations?|tasks?|to[- ]?dos?|action items?|deadlines?|what (?:i|you)(?:['’](?:ve|d|m|re))? (?:still )?(?:owe|(?:said |agreed |promised )?(?:i['’]d )?do|(?:need|have|agreed|promised) to do|said i would do))\b/i;
const captureCue=/\b(?:remember|capture|keep track|write down|note down|remind me)\b/i;

/** Resolve only identity. Provider authorization and all network reads belong to the selected reader. */
export function linkedCommitmentIntake(message:string) {
  const targets:Target[]=[];
  const request=message.replace(/https?:\/\/[^\s<>()\[\]"“”\u0060]+/gi,raw=>{
    const link=raw.replace(/[.,!?;]+$/,'');
    let url:URL;
    try { url=new URL(link); } catch { return '[link]'; }
    const provider=hosts.get(url.hostname);
    if(!provider)return '[link]'+raw.slice(link.length);
    const id=provider==='gmail'?directGmailMessageId(link):directCommitmentDocumentId(provider,link);
    targets.push({provider,id});
    return '['+linkedCommitmentLabels[provider]+' link]'+raw.slice(link.length);
  });
  return targets.length&&(subject.test(request)||captureCue.test(request))?{request,targets}:null;
}

/** Consent for reading the body cannot come from the model, an embedded quote or a bare link. */
export function linkedCommitmentConsent(message:string,mode:unknown) {
  if(mode!=='extract'&&mode!=='stated'||redactCredentials(message)!==message)return false;
  const directive=message.replace(/[\u0060]{3}[\s\S]*?[\u0060]{3}|^[ \t]*>.*$|["“][^"”\r\n]*["”]|[\u0060][^\u0060\r\n]*[\u0060]/gm,' ').trim();
  const request=/\b(?:find|pull(?: out)?|pick(?: out)?|extract|identify|draft|review|capture|save|track|remember|log|flag|note down|write down|keep track of|add|record|show me|remind me)\b/i;
  const denied=/\b(?:don['’]t|do not|never|without|no need to|rather than|instead of|avoid)\b/i;
  if(!request.test(directive)||denied.test(directive)||/^(?:if|suppose|imagine|for example|sample|test whether)\b/i.test(directive))return false;
  if(mode==='stated')return true;
  return subject.test(directive)&&/\b(?:from|in|inside|based on|using)\b/i.test(directive);
}
