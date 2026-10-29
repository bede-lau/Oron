#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFile, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const args=process.argv.slice(2);
function option(name){const index=args.indexOf(name);return index<0?null:args[index+1]||null;}
const input=option('--input');
const archive=option('--archive');
if(!input||!archive){
 console.error('Usage: node site/scripts/generate-offline-place-names.mjs --input cities15000.txt --archive cities15000.zip');
 process.exit(2);
}
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../lib/oron/place-data');
const [source,archiveBytes]=await Promise.all([readFile(input),readFile(archive)]);
const sha256=value=>createHash('sha256').update(value).digest('hex');
const normalize=value=>value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('en-US').replace(/[_’‘]/g,character=>character==='_'?' ':'\'').replace(/\s+/g,' ').trim();
const names=new Set();
let rows=0,placeRows=0,invalidRows=0;
let newestModification='';
for(const line of source.toString('utf8').split(/\r?\n/)){
 if(!line)continue;
 rows++;
 const columns=line.split('\t');
 if(columns.length<19){invalidRows++;continue;}
 if(columns[6]!=='P')continue;
 placeRows++;
 if(/^\d{4}-\d{2}-\d{2}$/.test(columns[18])&&columns[18]>newestModification)newestModification=columns[18];
 for(const candidate of [columns[1],columns[2]]){
  const key=normalize(candidate);
  if(key)names.add(key);
 }
}
if(invalidRows||rows<1000||!placeRows||!newestModification)throw new Error(`Input validation failed: rows=${rows}, invalid=${invalidRows}, populated-place rows=${placeRows}`);
const sorted=[...names].sort((left,right)=>left<right?-1:left>right?1:0);
const manifest={
 source:'GeoNames cities15000 extract',
 sourceUrl:'https://download.geonames.org/export/dump/cities15000.zip',
 sourceReadmeUrl:'https://download.geonames.org/export/dump/readme.txt',
 sourceLicense:'Creative Commons Attribution 4.0 International (CC BY 4.0)',
 sourceLicenseUrl:'https://creativecommons.org/licenses/by/4.0/',
 attribution:'GeoNames (https://www.geonames.org/)',
 sourceArchiveSha256:sha256(archiveBytes),
 sourceTsvSha256:sha256(source),
 sourceLatestRecordModificationDate:newestModification,
 rows,
 populatedPlaceRows:placeRows,
 uniqueNormalizedNames:sorted.length,
 includedColumns:['name','asciiname'],
 excludedColumns:['alternatenames','coordinates','population','timezone','administrative codes'],
 normalization:'NFKC, remove combining marks after NFD, lowercase, underscores to spaces, apostrophe variants to ASCII apostrophe, collapse whitespace',
 generatedData:'names.generated.ts'
};
await writeFile(resolve(root,'names.generated.ts'),`export default ${JSON.stringify(sorted)} as string[];\n`);
await rm(resolve(root,'names.json'),{force:true});
await writeFile(resolve(root,'manifest.json'),`${JSON.stringify(manifest,null,2)}\n`);
console.log(JSON.stringify({sourceArchive:basename(archive),sourceArchiveBytes:archiveBytes.length,sourceTsvBytes:source.length,rows,placeRows,uniqueNormalizedNames:sorted.length,generatedNamesBytes:Buffer.byteLength(`export default ${JSON.stringify(sorted)} as string[];\n`),manifestBytes:Buffer.byteLength(JSON.stringify(manifest,null,2)+'\n')}));
