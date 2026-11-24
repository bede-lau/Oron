import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {buildCompanionZip,COMPANION_FILES,COMPANION_ZIP} from '../scripts/build-companion-zip.mjs';

test('the served Browser Companion ZIP is exactly the current browser-companion source',()=>{
 const served=readFileSync(COMPANION_ZIP);
 assert.ok(served.equals(buildCompanionZip()),'run: node scripts/build-companion-zip.mjs');
 assert.deepEqual([...COMPANION_FILES].sort(),readdirSync(new URL('../browser-companion/',import.meta.url)).sort(),'every companion file is packaged');
 // Read the archive back independently of the builder: every entry inflates to the source file.
 let offset=0;const seen:string[]=[];
 while(served.readUInt32LE(offset)===0x04034b50){
  const size=served.readUInt32LE(offset+18),nameLength=served.readUInt16LE(offset+26),extra=served.readUInt16LE(offset+28);
  const name=served.subarray(offset+30,offset+30+nameLength).toString(),start=offset+30+nameLength+extra;
  const file=name.replace(/^oron-browser-companion\//,'');seen.push(file);
  assert.ok(inflateRawSync(served.subarray(start,start+size)).equals(readFileSync(new URL(`../browser-companion/${file}`,import.meta.url))),name);
  offset=start+size;
 }
 assert.deepEqual(seen,COMPANION_FILES);
 const manifest=JSON.parse(readFileSync(new URL('../browser-companion/manifest.json',import.meta.url),'utf8')) as {manifest_version:number};
 assert.equal(manifest.manifest_version,3);
});
