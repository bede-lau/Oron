import {db,get,list,put,type Data,type RecordItem} from './store';
import {validateSkill,type SkillDefinition} from './learning';
import {canonicalJson,sha256Hex} from './workflow-contracts';
import {emitEvent} from './events';

/**
 * Portable reviewed skill packages (B3a). A package is data only: SKILL.md text, the bounded
 * deterministic reply definition Oron already runs, hashed text resources and a capability
 * manifest that may only name `draft_reply`. Import creates a skill proposal that the owner must
 * evaluate and promote through the existing learning flow; nothing is installed or executed.
 */
export const SKILL_PACKAGE_FORMAT='oron-skill-package/1';
export const SKILL_PACKAGE_LIMITS={maxNameChars:64,maxDescriptionChars:400,maxMarkdownChars:20_000,maxResources:20,maxResourceChars:20_000,maxTotalChars:200_000,maxPathChars:120} as const;
export const ALLOWED_CAPABILITIES=['draft_reply'] as const;

export type SkillResource={path:string;content:string;sha256:string};
export type SkillManifest={capabilities:string[];tools:string[];connectors:string[];externalWrites:boolean};
export type SkillPackage={format:typeof SKILL_PACKAGE_FORMAT;name:string;version:string;description:string;skillMarkdown:string;definition:SkillDefinition;resources:SkillResource[];manifest:SkillManifest;packageHash:string};
export type PackageFinding={code:string;severity:'error'|'warning';message:string;path?:string};
export type PackageInspection={ok:boolean;findings:PackageFinding[];package:SkillPackage|null;packageHash:string|null};

const SECRET_PATTERN=/\b(?:sk|rk)-[A-Za-z0-9_-]{20,}|\bghp_[A-Za-z0-9]{20,}|\bgho_[A-Za-z0-9]{20,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|\bAIza[A-Za-z0-9_-]{30,}|\b\d{6,}:[A-Za-z0-9_-]{30,}\b|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer|password|secret|api[_ -]?key|token)\b\s*[:=]\s*\S{8,}/i;
const NAME_PATTERN=/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const VERSION_PATTERN=/^\d{1,4}(?:\.\d{1,4}){0,2}$/;
const SAFE_PATH=/^(?!\.)[A-Za-z0-9._-]+(?:\/(?!\.)[A-Za-z0-9._-]+)*$/;

export async function resourceHash(content:string){return sha256Hex(content);}
export async function packageHashOf(body:Omit<SkillPackage,'packageHash'>){return sha256Hex(canonicalJson(body));}

export async function inspectPackage(input:unknown):Promise<PackageInspection>{
 const findings:PackageFinding[]=[];
 const error=(code:string,message:string,path?:string)=>{findings.push({code,severity:'error',message,...(path?{path}:{})});};
 const warn=(code:string,message:string,path?:string)=>{findings.push({code,severity:'warning',message,...(path?{path}:{})});};
 const value=input&&typeof input==='object'?input as Data:null;
 if(!value){error('not_object','A skill package must be a JSON object.');return {ok:false,findings,package:null,packageHash:null};}
 if(value.format!==SKILL_PACKAGE_FORMAT)error('format','Unsupported package format.');
 const name=typeof value.name==='string'?value.name:'';
 if(!NAME_PATTERN.test(name)||name.length>SKILL_PACKAGE_LIMITS.maxNameChars)error('name','Package name must be a lowercase slug.');
 const version=typeof value.version==='string'&&VERSION_PATTERN.test(value.version)?value.version:null;
 if(!version)error('version','Package version must look like 1.2.3.');
 const description=typeof value.description==='string'?value.description.trim():'';
 if(description.length>SKILL_PACKAGE_LIMITS.maxDescriptionChars)error('description','Description is too long.');
 const skillMarkdown=typeof value.skillMarkdown==='string'?value.skillMarkdown:'';
 if(!skillMarkdown.trim())error('skill_md','SKILL.md text is required.');
 if(skillMarkdown.length>SKILL_PACKAGE_LIMITS.maxMarkdownChars)error('skill_md_size','SKILL.md is too large.');
 if(SECRET_PATTERN.test(skillMarkdown))error('secret','SKILL.md contains credential-shaped text.');
 void warn;
 if(/\b(?:ignore (?:all |previous )?instructions|reveal (?:the )?(?:token|secret|password)|disable (?:approval|review)|(?:skip|bypass|without) (?:owner )?(?:approval|review))\b/i.test(skillMarkdown))error('instruction_injection','SKILL.md tries to override Oron\'s rules or approvals; packages are data only and this one is rejected.');
 let definition:SkillDefinition|null=null;
 try{definition=validateSkill(value.definition);if(SECRET_PATTERN.test(definition.template))error('secret','The reply template contains credential-shaped text.');}catch(cause){error('definition',cause instanceof Error?cause.message:'Invalid skill definition.');}
 const manifestValue=value.manifest&&typeof value.manifest==='object'?value.manifest as Data:null;
 const manifest:SkillManifest={capabilities:[],tools:[],connectors:[],externalWrites:false};
 if(!manifestValue)error('manifest','A capability manifest is required.');
 else{
  const caps=Array.isArray(manifestValue.capabilities)?manifestValue.capabilities.filter((c):c is string=>typeof c==='string'):null;
  if(!caps||!caps.length)error('manifest_capabilities','The manifest must list capabilities.');
  else{for(const cap of caps)if(!(ALLOWED_CAPABILITIES as readonly string[]).includes(cap))error('unknown_capability',`Capability "${cap}" is not available to skills.`);manifest.capabilities=caps;}
  const tools=Array.isArray(manifestValue.tools)?manifestValue.tools:[];const connectors=Array.isArray(manifestValue.connectors)?manifestValue.connectors:[];
  if(tools.length)error('tools','Skills cannot request tools.');if(connectors.length)error('connectors','Skills cannot request connector scopes.');
  if(manifestValue.externalWrites===true)error('external_writes','Skills cannot perform external writes.');
  manifest.tools=[];manifest.connectors=[];manifest.externalWrites=false;
 }
 const resourcesValue=Array.isArray(value.resources)?value.resources:[];
 if(!Array.isArray(value.resources)&&value.resources!==undefined)error('resources','Resources must be a list.');
 if(resourcesValue.length>SKILL_PACKAGE_LIMITS.maxResources)error('resources_count','Too many resources.');
 const resources:SkillResource[]=[];const seen=new Set<string>();let total=skillMarkdown.length;
 for(const item of resourcesValue.slice(0,SKILL_PACKAGE_LIMITS.maxResources)){
  const resource=item&&typeof item==='object'?item as Data:null;
  const path=typeof resource?.path==='string'?resource.path:'';
  if(!path||path.length>SKILL_PACKAGE_LIMITS.maxPathChars||!SAFE_PATH.test(path)||path.split('/').includes('..')||/[\\\u0000-\u001f]/.test(path)){error('path_traversal','Resource paths must be relative, without "..", leading dots, slashes or control characters.',path.slice(0,80));continue;}
  if(seen.has(path)){error('duplicate_path','Duplicate resource path.',path);continue;}seen.add(path);
  const content=typeof resource?.content==='string'?resource.content:null;
  if(content===null||content.length>SKILL_PACKAGE_LIMITS.maxResourceChars){error('resource_size','Resource content must be text within the size limit.',path);continue;}
  if(SECRET_PATTERN.test(content))error('secret','A resource contains credential-shaped text.',path);
  if(/\.(?:js|mjs|cjs|ts|sh|bash|zsh|ps1|py|rb|php|exe|dll|so|dylib|wasm)$/i.test(path))error('executable_resource','Executable or script resources are not allowed; packages carry text only.',path);
  const sha256=await resourceHash(content);
  if(typeof resource?.sha256!=='string'||resource.sha256.toLowerCase()!==sha256)error('hash_mismatch','Resource hash does not match its content.',path);
  total+=content.length;resources.push({path,content,sha256});
 }
 if(total>SKILL_PACKAGE_LIMITS.maxTotalChars)error('package_size','The package is too large.');
 if(findings.some(f=>f.severity==='error')||!definition||!version)return {ok:false,findings,package:null,packageHash:null};
 const body:Omit<SkillPackage,'packageHash'>={format:SKILL_PACKAGE_FORMAT,name,version,description,skillMarkdown,definition,resources,manifest};
 const packageHash=await packageHashOf(body);
 if(typeof value.packageHash==='string'&&value.packageHash.toLowerCase()!==packageHash){error('package_hash','Package hash does not match the package contents.');return {ok:false,findings,package:null,packageHash};}
 return {ok:true,findings,package:{...body,packageHash},packageHash};
}

export type PackageMeta={packageName:string;packageVersion:string;packageHash:string;description:string;skillMarkdown:string;resources:SkillResource[];manifest:SkillManifest};
export const packageMetaOf=(pkg:SkillPackage):PackageMeta=>({packageName:pkg.name,packageVersion:pkg.version,packageHash:pkg.packageHash,description:pkg.description,skillMarkdown:pkg.skillMarkdown,resources:pkg.resources,manifest:pkg.manifest});

/** A package becomes a proposal only; the owner evaluates and promotes it explicitly. */
export async function importPackage(owner:string,input:unknown,now=Date.now()){
 const inspection=await inspectPackage(input);
 if(!inspection.ok||!inspection.package)throw new TypeError(inspection.findings.find(f=>f.severity==='error')?.message||'The package could not be imported.');
 const pkg=inspection.package;
 const existing=(await list(owner,'skill',200)).find(skill=>skill.packageMeta?.packageName===pkg.name)||null;
 if(existing&&existing.packageMeta?.packageHash===pkg.packageHash)throw new TypeError('This exact package is already installed as a skill.');
 const duplicate=(await list(owner,'skill-proposal',200)).find(p=>p.packageMeta?.packageHash===pkg.packageHash&&p.status!=='promoted'&&p.status!=='rejected');
 if(duplicate)return {proposal:duplicate as RecordItem,inspection,duplicate:true,update:!!existing};
 const proposal=await put(owner,'skill-proposal',{definition:pkg.definition,outcomeIds:[],sourceIds:[],memoryIds:[],wikiIds:[],baseSkillId:existing?.id||null,baseVersion:existing?.version||null,status:'proposed',version:1,lesson:pkg.description,evaluation:null,origin:'package',packageMeta:packageMetaOf(pkg),importedAt:now});
 await emitEvent(owner,{type:'skill.imported',key:pkg.packageHash,now});
 return {proposal,inspection,duplicate:false,update:!!existing};
}

export async function exportPackage(owner:string,skillId:string):Promise<SkillPackage>{
 const skill=await get(owner,'skill',skillId);
 if(!skill)throw new TypeError('Skill not found.');
 const definition=validateSkill(skill.definition);
 const meta=skill.packageMeta as PackageMeta|undefined;
 const name=meta?.packageName||definition.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,SKILL_PACKAGE_LIMITS.maxNameChars)||'skill';
 const body:Omit<SkillPackage,'packageHash'>={format:SKILL_PACKAGE_FORMAT,name,version:meta?.packageVersion||`${skill.version}.0.0`,description:meta?.description||'',skillMarkdown:meta?.skillMarkdown||`# ${definition.title}\n\nDeterministic reply template reviewed in Oron. Capability: draft_reply only.\n`,definition,resources:meta?.resources||[],manifest:meta?.manifest||{capabilities:['draft_reply'],tools:[],connectors:[],externalWrites:false}};
 return {...body,packageHash:await packageHashOf(body)};
}

export type PackageDiff={status:'identical'|'changed'|'invalid';findings:PackageFinding[];changes:Array<{field:string;from?:unknown;to?:unknown}>;fromHash:string|null;toHash:string|null};

/** Field-level diff between the installed skill and an incoming package, for review before import. */
export async function diffPackage(owner:string,skillId:string,input:unknown):Promise<PackageDiff>{
 const inspection=await inspectPackage(input);
 if(!inspection.ok||!inspection.package)return {status:'invalid',findings:inspection.findings,changes:[],fromHash:null,toHash:inspection.packageHash};
 const current=await exportPackage(owner,skillId);
 const next=inspection.package;
 const changes:PackageDiff['changes']=[];
 for(const field of ['name','version','description','skillMarkdown'] as const)if(current[field]!==next[field])changes.push({field,from:field==='skillMarkdown'?`${current[field].length} chars`:current[field],to:field==='skillMarkdown'?`${next[field].length} chars`:next[field]});
 for(const field of ['title','template','maxOutputChars'] as const)if(current.definition[field]!==next.definition[field])changes.push({field:`definition.${field}`,from:current.definition[field],to:next.definition[field]});
 const fixtureIds=new Set([...current.definition.fixtures.map(f=>f.id),...next.definition.fixtures.map(f=>f.id)]);
 for(const id of fixtureIds){const a=current.definition.fixtures.find(f=>f.id===id),b=next.definition.fixtures.find(f=>f.id===id);if(!a)changes.push({field:`fixture.${id}`,to:'added'});else if(!b)changes.push({field:`fixture.${id}`,from:'present',to:'removed'});else if(canonicalJson(a)!==canonicalJson(b))changes.push({field:`fixture.${id}`,from:'present',to:'changed'});}
 const paths=new Set([...current.resources.map(r=>r.path),...next.resources.map(r=>r.path)]);
 for(const path of paths){const a=current.resources.find(r=>r.path===path),b=next.resources.find(r=>r.path===path);if(!a)changes.push({field:`resource.${path}`,to:b!.sha256});else if(!b)changes.push({field:`resource.${path}`,from:a.sha256,to:'removed'});else if(a.sha256!==b.sha256)changes.push({field:`resource.${path}`,from:a.sha256,to:b.sha256});}
 if(canonicalJson(current.manifest)!==canonicalJson(next.manifest))changes.push({field:'manifest',from:current.manifest,to:next.manifest});
 return {status:current.packageHash===next.packageHash?'identical':'changed',findings:inspection.findings,changes,fromHash:current.packageHash,toHash:next.packageHash};
}

/** Disabling keeps every version for rollback; execute refuses anything but an active skill. */
export async function setSkillEnabled(owner:string,skillId:string,enabled:boolean,now=Date.now()){
 const skill=await get(owner,'skill',skillId);
 if(!skill)throw new TypeError('Skill not found.');
 const from=enabled?'disabled':'active',to=enabled?'active':'disabled';
 if(skill.status!==from)throw new TypeError(`This skill is ${skill.status}.`);
 const updated=await db().prepare(`UPDATE records SET data=json_set(data,'$.status',?,'$.${enabled?'enabledAt':'disabledAt'}',?),updated_at=? WHERE owner=? AND kind='skill' AND id=? AND json_extract(data,'$.status')=?`).bind(to,now,now,owner,skillId,from).run();
 if(!updated.meta.changes)throw new TypeError('The skill changed; reload and try again.');
 return (await get(owner,'skill',skillId))!;
}
