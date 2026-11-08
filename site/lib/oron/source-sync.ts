import {settings,type Data} from './store';

export const REVOKED_SOURCE_RETRY_MS=6*60*60_000;

export function sourceConnectionGenerationField(provider:string):string|null{
 if(['gmail','drive','calendar'].includes(provider))return 'googleConnectionId';
 if(['github','notion'].includes(provider))return `${provider}ConnectionId`;
 return null;
}

export function sourceConnectionGeneration(config:Data,provider:string):string|null{
 const key=sourceConnectionGenerationField(provider);if(!key)return null;
 const generation=config[key];return typeof generation==='string'&&generation?generation:null;
}

export function sourceConnectionSqlGuard(owner:string,provider:string,generation:string|null){
 const field=sourceConnectionGenerationField(provider);if(!field)return null;
 return {sql:" AND (SELECT json_extract(value,?) FROM keys WHERE key=?) IS ?",bindings:[`$.${field}`,`settings:${owner}`,generation] as const};
}

/** Automatic sync retries a revoked source after access can reasonably have changed. */
export function isRevokedSourceCoolingDown(source:Data,generation:string|null,now=Date.now()):boolean{
 if(source.status==='revoking')return false;
 if(source.status!=='revoked'&&source.accessStatus!=='revoked')return false;
 const attempt=Number(source.syncAttemptAt);
 if(!Number.isFinite(attempt)||attempt<=0||now-attempt>=REVOKED_SOURCE_RETRY_MS)return false;
 const revokedGeneration=typeof source.revokedConnectionId==='string'&&source.revokedConnectionId?source.revokedConnectionId:null;
 // Legacy sources have no recorded generation. Give the current connection one chance to restore them,
 // then the failed attempt records its generation and the cooldown prevents a hot retry loop.
 return !generation||generation===revokedGeneration;
}

export async function currentSourceConnectionGeneration(owner:string,provider:string){
 return sourceConnectionGeneration(await settings(owner),provider);
}
