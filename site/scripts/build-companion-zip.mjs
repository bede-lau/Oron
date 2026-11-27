// Builds public/downloads/oron-browser-companion.zip from browser-companion/ with fixed order and timestamps,
// so the same source always gives the same bytes. `--check` fails when the served ZIP is not that build.
import {deflateRawSync,crc32} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const COMPANION_FILES=['manifest.json','background.js','protocol.mjs','protocol.d.mts','shopping.mjs','shopping.d.mts','popup.html','popup.js','popup.css','README.md'];
export const COMPANION_ZIP=path.join(root,'public/downloads/oron-browser-companion.zip');
const DOS_TIME=0,DOS_DATE=(2026-1980)<<9|1<<5|1;

export function buildCompanionZip(){
 const locals=[],central=[];let offset=0;
 for(const file of COMPANION_FILES){
  const name=Buffer.from(`oron-browser-companion/${file}`),data=readFileSync(path.join(root,'browser-companion',file)),packed=deflateRawSync(data,{level:9}),sum=crc32(data);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(8,8);local.writeUInt16LE(DOS_TIME,10);local.writeUInt16LE(DOS_DATE,12);local.writeUInt32LE(sum,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
  const entry=Buffer.alloc(46);entry.writeUInt32LE(0x02014b50,0);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(8,10);entry.writeUInt16LE(DOS_TIME,12);entry.writeUInt16LE(DOS_DATE,14);entry.writeUInt32LE(sum,16);entry.writeUInt32LE(packed.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(name.length,28);entry.writeUInt32LE(offset,42);
  locals.push(local,name,packed);central.push(entry,name);offset+=30+name.length+packed.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(COMPANION_FILES.length,8);end.writeUInt16LE(COMPANION_FILES.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,directory,end]);
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const built=buildCompanionZip();
 if(process.argv.includes('--check')){
  let served=null;try{served=readFileSync(COMPANION_ZIP);}catch{/* missing */}
  if(!served||!served.equals(built)){console.error('The served Browser Companion ZIP does not match browser-companion/. Run: node scripts/build-companion-zip.mjs');process.exit(1);}
  console.log(`Served ZIP matches source (${built.length} bytes).`);
 }else{writeFileSync(COMPANION_ZIP,built);console.log(`Wrote ${COMPANION_ZIP} (${built.length} bytes).`);}
}
