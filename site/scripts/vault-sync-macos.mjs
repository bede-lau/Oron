import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MAX_SERVICE_TOKEN_BYTES, VAULT, collectVaultNotes, readHiddenVaultInput, syncVault, validServiceToken, vaultIdentity } from './vault-sync.mjs';

const home = homedir();
const label = 'com.oron.vault-sync';
const runtime = join(home, '.oron', 'vault-sync');
const configFile = join(runtime, 'enrollment.json');
const credentialFile = join(runtime, 'credential');
const serviceCredentialFile = join(runtime, 'sites-service-credential');
const statusFile = join(runtime, 'status.json');
const plist = join(home, 'Library', 'LaunchAgents', label + '.plist');
const domain = () => 'gui/' + process.getuid();
const job = () => domain() + '/' + label;
const launchctl = (args) => execFileSync('/bin/launchctl', args, { stdio: 'pipe', timeout: 20_000 });
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function launchAgent(node, script) {
 return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>Label</key><string>${label}</string>
 <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(script)}</string><string>--run</string></array>
 <key>RunAtLoad</key><true/>
 <key>StartInterval</key><integer>300</integer>
 <key>ProcessType</key><string>Background</string>
</dict></plist>
`;
}

async function writePrivate(path,value) {
 const temporary=path+'.'+crypto.randomUUID();
 try{
  await writeFile(temporary,value,{mode:0o600,flag:'wx'});
  await rename(temporary,path);
 }finally{
  await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});
 }
}

const writeState=(path,value)=>writePrivate(path,JSON.stringify(value)+'\n');

async function readCredential(path,maxBytes,valid) {
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try {
  const info=await file.stat();
  if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)!==0||info.size>maxBytes)throw new Error('Invalid credential file.');
  const token=await file.readFile('utf8');
  if(!valid(token))throw new Error('Invalid credential.');
  return token;
 }finally{await file.close();}
}

const credential=()=>readCredential(credentialFile,43,token=>/^[A-Za-z0-9_-]{43}$/.test(token));
class ServiceCredentialRequired extends Error {
 constructor(){super('Run --set-service-token and paste the raw private Sites service token at the hidden prompt.');}
}

async function privateRuntime(){
 await mkdir(runtime,{recursive:true,mode:0o700});
 const info=await lstat(runtime);
 if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid())throw new Error('Invalid private runtime.');
 await chmod(runtime,0o700);
}

async function serviceCredential(){
 try{
  const directory=await lstat(runtime);
  if(!directory.isDirectory()||directory.uid!==process.getuid()||(directory.mode&0o077)!==0)throw new Error('Invalid private runtime.');
  return await readCredential(serviceCredentialFile,MAX_SERVICE_TOKEN_BYTES,validServiceToken);
 }catch{throw new ServiceCredentialRequired();}
}

async function setServiceCredential(){
 const token=await readHiddenVaultInput('Paste the private Sites service token without the Bearer prefix. Input is hidden.');
 if(!validServiceToken(token))throw new ServiceCredentialRequired();
 await privateRuntime();
 await writePrivate(serviceCredentialFile,token);
 console.log('Private Sites service token saved for this Mac.');
}

async function prepare(){
 await privateRuntime();
 try{await writeFile(credentialFile,randomBytes(32).toString('base64url'),{mode:0o600,flag:'wx'});}
 catch(error){if(error.code!=='EEXIST')throw error;}
 console.log(createHash('sha256').update(await credential()).digest('hex'));
}

async function run() {
 let lastSuccessfulAt = null;
 try { lastSuccessfulAt = JSON.parse(await readFile(statusFile, 'utf8')).lastSuccessfulAt ?? null; } catch { /* first run */ }
 let phase='enrollment';
 try {
  const { identity } = JSON.parse(await readFile(configFile, 'utf8'));
  if(typeof identity!=='string'||!/^\d+:\d+$/.test(identity))throw new Error('invalid enrollment');
  phase='vault';
  if(await vaultIdentity(VAULT)!==identity)throw new Error('changed vault');
  phase='credential';
  const token = await credential();
  phase='sites-service-credential';
  const serviceToken=await serviceCredential();
  phase='sync';
  const result = await syncVault(token, fetch, VAULT, { expectedIdentity: identity, sourcesOnly: true, serviceToken });
  await writeState(statusFile, { status: 'current', sourceCount: result.sources, lastSuccessfulAt: new Date().toISOString() });
 } catch {
  await writeState(statusFile, { status: 'retrying', phase, lastAttemptAt: new Date().toISOString(), lastSuccessfulAt });
  process.exitCode = 1;
 }
}

async function install() {
 const identity = await vaultIdentity(VAULT);
 const marker = await lstat(join(VAULT,'.obsidian'));
 if(!marker.isDirectory()||marker.isSymbolicLink())throw new Error('The configured folder needs its Obsidian vault marker.');
 await credential();
 await serviceCredential();
 const notes = await collectVaultNotes(VAULT);
 let enrolled;
 try { enrolled=JSON.parse(await readFile(configFile,'utf8')); } catch (error) { if(error.code!=='ENOENT')throw error; }
 if(enrolled&&enrolled.identity!==identity)throw new Error('The enrolled vault directory was replaced.');
 if(!enrolled&&!notes.length)throw new Error('The first unattended enrollment needs a readable note.');
 // Stop the existing job before replacing its files. A successful print proves it was loaded.
 let loaded=false;
 try { launchctl(['print',job()]); loaded=true; } catch { /* fresh install */ }
 if(loaded)launchctl(['bootout',job()]);
 for(const name of ['vault-sync-macos.mjs','vault-sync.mjs'])
  await copyFile(new URL('./'+name,import.meta.url),join(runtime,name));
 await writeState(configFile,{identity});
 await mkdir(dirname(plist),{recursive:true,mode:0o700});
 await writeFile(plist,launchAgent(process.execPath,join(runtime,'vault-sync-macos.mjs')),{mode:0o600});
 launchctl(['enable',job()]);
 launchctl(['bootstrap',domain(),plist]);
 console.log('Oron vault sync is scheduled every five minutes.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try {
  if(process.platform!=='darwin')throw new Error('Vault scheduling requires macOS.');
  const operation=process.argv[2];
  if(operation==='--prepare')await prepare();
  else if(operation==='--set-service-token')await setServiceCredential();
  else if(operation==='--install')await install();
  else if(operation==='--run')await run();
  else if(operation==='--status')console.log(await readFile(statusFile,'utf8'));
  else if(operation==='--stop'){
   launchctl(['disable',job()]);
   launchctl(['bootout',job()]);
  }else throw new Error('Choose --prepare, --set-service-token, --install, --status or --stop.');
 }catch(error){
  console.error(error instanceof ServiceCredentialRequired?error.message:'Oron vault scheduling could not complete. Check Desktop access, vault enrollment, Mac pairing and the private Sites service token.');
  process.exitCode=1;
 }
}
