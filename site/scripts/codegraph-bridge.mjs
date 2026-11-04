#!/usr/bin/env node
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpath,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {pathToFileURL} from 'node:url';
import {validateSiteOrigin} from './personal-inbox-bridge/core.mjs';

const run=promisify(execFile);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function queryCodegraph(project,question,execute=run){
 if(typeof question!=='string'||!question.trim()||question.length>500)throw new Error('Invalid code question');
 const {stdout:result}=await execute('codegraph',['explore','--path',project,'--max-files','3','--',question],{timeout:15_000,maxBuffer:512_000,env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:process.env.LANG,CODEGRAPH_TELEMETRY:'0'}});
 if(typeof result!=='string'||!result.trim())throw new Error('CodeGraph returned no evidence');
 return result.length>24_000?result.slice(0,23_950)+'\n[CodeGraph output truncated by the companion.]':result;
}

export async function serviceRequest(origin,token,operation,body,fetcher=fetch){
 const response=await fetcher(`${validateSiteOrigin(origin)}/api/service/codegraph/${operation}`,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','OAI-Sites-Authorization':`Bearer ${token}`},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
 if(!response.ok)throw new Error(`CodeGraph service returned ${response.status}`);
 return response.json();
}

async function tokenInput(){
 if(process.env.ORON_SERVICE_TOKEN?.trim())return process.env.ORON_SERVICE_TOKEN.trim();
 if(!stdin.isTTY||!stdout.isTTY)throw new Error('Set ORON_SERVICE_TOKEN or enter it in a terminal');
 stdout.write('Oron service token (input hidden): ');
 const rl=createInterface({input:stdin,output:stdout,terminal:true}),old=stdout.write;
 stdout.write=function(chunk,...args){if(String(chunk).includes('\n'))return old.call(this,'\n',...args);return true;};
 try{return (await rl.question('')).trim();}finally{stdout.write=old;rl.close();}
}

export async function runBridge({origin,token,project,fetcher=fetch,execute=run,signal}){
 const root=await realpath(project);
 if(!(await stat(join(root,'.codegraph','codegraph.db'))).isFile())throw new Error('The selected repository has no CodeGraph index');
 validateSiteOrigin(origin);
 if(!token||/[\r\n]/.test(token))throw new Error('A private Site service token is required');
 while(!signal?.aborted){
  try{
   const {job}=await serviceRequest(origin,token,'claim',{},fetcher);
   if(job){
    if(typeof job.id!=='string'||typeof job.lease!=='string'||typeof job.question!=='string')throw new Error('Invalid CodeGraph job');
    let result='',ok=false;
    try{result=await queryCodegraph(root,job.question,execute);ok=true;}catch{/* Report only failure, never process output. */}
    await serviceRequest(origin,token,'complete',{id:job.id,lease:job.lease,ok,...(ok?{result}:{})},fetcher);
   }else await delay(10_000);
  }catch(error){if(signal?.aborted)break;console.error('CodeGraph bridge: '+(error instanceof Error?error.message:'service unavailable'));await delay(60_000);}
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const project=process.env.ORON_CODEGRAPH_PROJECT;
  if(!project)throw new Error('Set ORON_CODEGRAPH_PROJECT to the indexed repository path');
  const token=await tokenInput(),origin=process.env.ORON_SITE_ORIGIN||'';
  console.log('CodeGraph companion started. Press Ctrl-C to stop.');
  await runBridge({origin,token,project});
 }catch(error){console.error(error instanceof Error?error.message:'CodeGraph companion failed');process.exitCode=1;}
}
