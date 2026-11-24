/** Shared wire canonicalisation: used by the paired extension and the server. */
export const PROTOCOL_VERSION = 1;
export const MAX_FIELDS = 30;
// Terms, consent, waiver and marketing boxes. Oron never ticks these: the owner does it on the page.
export const CONSENT_CONTROL = /\b(?:terms|conditions|privacy\s+policy|consent|agree|accept|waiver|code\s+of\s+conduct|gdpr|marketing|newsletter|subscribe)\b/i;
export const SENSITIVE_CONTROL = /(?:pass(?:word|code)?|one.?time|\botp\b|credit.?card|card.?number|\bcvv\b|\bcvc\b|social.?security|\bssn\b|passport|bank.?account|routing.?number|api.?key|secret|auth.?token|verification.?code)/i;
// States a form inspection can report that Oron never works through. Any one of them keeps the review pending and unapprovable.
export const FORM_BLOCKERS = ['login','captcha','payment','otp','required_unsupported'];
const TYPES = new Set(['text','email','tel','url','search','number','date','textarea','select','checkbox']);
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).filter(k=>value[k]!==undefined).sort().map(k=>`${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export async function sha256(value) {
  const bytes = new TextEncoder().encode(typeof value==='string'?value:canonicalJson(value));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export function normalUrl(value) {
  if(typeof value!=='string'||value.length>2048)throw Error('A full page URL is required.');
  const url=new URL(value);
  if(url.username||url.password||!(url.protocol==='https:'||(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw Error('Use HTTPS, or the local owned fixture.');
  return url.href;
}
function str(value,max){if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw Error('Invalid form descriptor.');return value;}
export function normalizeSnapshot(raw) {
  if(!raw||typeof raw!=='object'||!raw.form||!Array.isArray(raw.fields)||raw.fields.length<1||raw.fields.length>MAX_FIELDS)throw Error('Choose one supported form with at most 30 fields.');
  const url=normalUrl(raw.url);
  if(!Number.isSafeInteger(raw.tabId)||raw.tabId<0)throw Error('The active tab is invalid.');
  const navigationId=str(raw.navigationId,120);if(!navigationId)throw Error('The page navigation is unknown.');
  const form={id:str(raw.form.id,120),action:normalUrl(raw.form.action||url),method:String(raw.form.method||'get').toLowerCase()};
  if(!form.id||!['get','post'].includes(form.method))throw Error('Unsupported form.');
  const ids=new Set();
  const fields=raw.fields.map(rawField=>{
    if(!rawField||typeof rawField!=='object')throw Error('Invalid field.');
    const field={id:str(rawField.id,120),name:str(rawField.name||'',120),label:str(rawField.label||'',160),type:str(rawField.type,30).toLowerCase(),autocomplete:str(rawField.autocomplete||'',120),disabled:rawField.disabled===true,readOnly:rawField.readOnly===true,visible:rawField.visible===true};
    if(!field.id||ids.has(field.id)||!TYPES.has(field.type)||!field.visible||field.disabled||field.readOnly||SENSITIVE_CONTROL.test(`${field.name} ${field.label} ${field.autocomplete}`))throw Error('Hidden, disabled, sensitive or unsupported controls cannot be filled.');
    ids.add(field.id);
    const options=field.type==='select'?(Array.isArray(rawField.options)?rawField.options.map(option=>({value:str(option.value,300),label:str(option.label||'',300)})):[]):[];
    if(options.length>200)throw Error('This select has too many options.');
    // `required` and `blockers` appear only when set, so a snapshot without them hashes as it always has.
    // `manual` marks a choice the owner makes on the page (a script-built menu). It is hashed, shown in the review and never filled.
    if(rawField.manual===true&&(field.type!=='select'||!options.length))throw Error('Invalid form descriptor.');
    return {...field,options,...(rawField.required===true?{required:true}:{}),...(rawField.manual===true?{manual:true}:{})};
  });
  if(raw.blockers!==undefined&&(!Array.isArray(raw.blockers)||raw.blockers.length>12))throw Error('Invalid form descriptor.');
  const blockers=(raw.blockers||[]).map(blocker=>{
    if(!blocker||typeof blocker!=='object'||!FORM_BLOCKERS.includes(blocker.kind))throw Error('Invalid form descriptor.');
    return {kind:blocker.kind,label:str(blocker.label||'',160)};
  });
  return {url,tabId:raw.tabId,navigationId,form,fields,...(blockers.length?{blockers}:{})};
}
export const schemaHash = snapshot => sha256(normalizeSnapshot(snapshot));
export function normalizeFieldMap(fields) {
  if(!Array.isArray(fields)||!fields.length||fields.length>MAX_FIELDS)throw Error('Review at least one supported field.');
  const ids=new Set();let length=0;
  return fields.map(field=>{const id=str(field.id,120),value=str(field.value,4000);length+=value.length;if(!id||ids.has(id)||length>16000)throw Error('Invalid reviewed field map.');ids.add(id);return{id,value};}).sort((a,b)=>a.id.localeCompare(b.id));
}
export const fieldHash = fields => sha256(normalizeFieldMap(fields));
