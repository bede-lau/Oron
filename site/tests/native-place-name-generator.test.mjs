import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const generator=fileURLToPath(new URL('../scripts/generate-offline-native-place-names.mjs',import.meta.url));
const cityRow=(id,name,country)=>[id,name,name,'','','','P','PPL',country,'','','','','','0','','','','2026-10-28'].join('\t');
const countryRow=(code,languages)=>{
 const columns=Array(16).fill('');columns[0]=code;columns[4]=code;columns[15]=languages;return columns.join('\t');
};
const altRow=(id,geonameId,language,name,{preferred=0,short=0,colloquial=0,historic=0,from='',to=''}={})=>[id,geonameId,language,name,preferred,short,colloquial,historic,from,to].join('\t');

test('native place generator admits local aliases, fences short names and dates, preserves marks, and is deterministic',async t=>{
 const root=await mkdtemp(join(tmpdir(),'native-place-generator-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const citiesFile=join(root,'cities15000.txt'),alternatesFile=join(root,'alternateNamesV2.txt'),countryFile=join(root,'countryInfo.txt');
 const cityRows=[cityRow('1','Tokyo','JP'),cityRow('2','Hong Kong','HK'),cityRow('3','Seoul','KR'),cityRow('4','Cairo','EG'),cityRow('5','Mumbai','IN'),cityRow('6','Shanghai','CN'),cityRow('7','Osaka','JP')];
 const countryRows=[countryRow('JP','ja'),countryRow('HK','zh-HK,yue,zh,en'),countryRow('KR','ko-KR,en'),countryRow('EG','ar-EG,en,fr'),countryRow('IN','en-IN,hi,mr'),countryRow('CN','zh-CN,yue,wuu,ug,za')];
 const alternates=[
  altRow('1','1','ja','東京',{short:1}),
  altRow('2','1','zh-TW','東京',{preferred:1,short:1}),
  altRow('3','2','zh','香港'),altRow('4','2','yue','香港'),
  altRow('5','3','ko','서울'),altRow('6','4','ar','القاهرة'),
  altRow('7','5','hi','मुंबई'),altRow('8','5','mr','मुंबई'),
  altRow('9','6','zh','上海',{preferred:1}),altRow('10','6','wuu','上海'),
  altRow('11','4','ar','مَكّة'),
  altRow('12','1','ja','新城',{short:1}),altRow('13','7','ja','新城',{short:1}),
  altRow('14','1','ja','京',{short:1}),
  altRow('15','1','wkdt','東京',{preferred:1}),
  altRow('16','1','ja','古名',{preferred:1,historic:1}),
  altRow('17','1','ja','俗名',{preferred:1,colloquial:1}),
  altRow('18','1','ja','過去名',{preferred:1,to:'2025'}),
  altRow('19','1','ja','不明な終了',{preferred:1,to:'not-a-date'}),
  altRow('20','1','ja','未来名',{preferred:1,from:'2030'}),
  altRow('21','1','ja','不明な開始',{preferred:1,from:'unknown'}),
  altRow('22','1','ja','今月開始',{from:'2026-10'}),
  altRow('23','1','ja','今月終了',{to:'2026-10'}),
  altRow('24','1','ja','日付終了',{to:'2026.06.21'}),
  altRow('25','1','ja','日付開始',{from:'2026.11.01'}),
  altRow('31','1','ja','斜線月開始',{from:'2026/10'}),
  altRow('32','1','ja','斜線未来開始',{from:'2026/11'}),
  altRow('33','1','ja','斜線終了',{to:'2026/06'}),
  altRow('26','1','ja','Moscow Москва',{preferred:1}),
  altRow('27','1','ja','Moscow',{preferred:1}),
  altRow('28','1','el','Μόσχα'),
  altRow('29','1','el','Λονδίνο',{preferred:1}),
  altRow('30','1','ja','東京',{short:1,to:'2026-10-30'})
 ];
 await writeFile(citiesFile,cityRows.join('\n')+'\n','utf8');
 await writeFile(countryFile,'# GeoNames countryInfo fixture\n'+countryRows.join('\n')+'\n','utf8');
 await writeFile(alternatesFile,alternates.join('\n')+'\n','utf8');
 const citiesArchive=join(root,'cities15000.zip'),alternatesArchive=join(root,'alternateNamesV2.zip');
 await writeFile(citiesArchive,'synthetic cities archive');await writeFile(alternatesArchive,'synthetic alternate names archive');
 async function generate(output){
  const result=spawnSync(process.execPath,[generator,'--cities',citiesFile,'--alternate-names',alternatesFile,'--country-info',countryFile,'--cities-archive',citiesArchive,'--alternate-names-archive',alternatesArchive,'--min-city-rows','1','--min-alternate-rows','1','--min-country-rows','1','--as-of','2026-10-30','--output-directory',output],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr||result.stdout);
  const source=await readFile(join(output,'native-names.generated.ts'),'utf8');
  const json=source.slice(source.indexOf('export default ')+15,source.indexOf(' as NativePlaceName[];'));
  return {source,entries:JSON.parse(json),manifest:JSON.parse(await readFile(join(output,'native-manifest.json'),'utf8')),summary:JSON.parse(result.stdout)};
 }
 const first=await generate(join(root,'first')),second=await generate(join(root,'second'));
 assert.equal(first.source,second.source,'same inputs and as-of date produce byte-identical data');
 assert.equal(JSON.stringify(first.manifest),JSON.stringify(second.manifest),'same inputs produce byte-identical provenance');
 const alias=(name,language)=>first.entries.find(entry=>entry.name===name&&entry.language===language);
 for(const [name,language] of [['東京','ja'],['香港','zh'],['香港','yue'],['서울','ko'],['القاهرة','ar'],['मुंबई','hi'],['मुंबई','mr']])assert.ok(alias(name,language),`${language} ${name} should be retained`);
 assert.equal(alias('東京','ja').shortName,true,'the unique local Japanese short form is retained');
 assert.equal(alias('東京','zh-tw'),undefined,'the nonlocal short variant is excluded');
 assert.equal(alias('新城','ja'),undefined,'a short spelling shared by two feature IDs is excluded');
 assert.equal(alias('京','ja'),undefined,'a short spelling with fewer than two Unicode letters is excluded');
 for(const name of ['古名','俗名','過去名','不明な終了','未来名','不明な開始','日付終了','日付開始','斜線未来開始','斜線終了','Moscow Москва','Moscow','Μόσχα'])assert.equal(first.entries.some(entry=>entry.name===name),false,`${name} should be excluded`);
 assert.ok(alias('今月開始','ja'),'a start in the as-of month remains eligible');
 assert.ok(alias('今月終了','ja'),'an end in the as-of month is treated as active through that period');
 assert.ok(alias('斜線月開始','ja'),'a start in the as-of month is accepted in slash format');
 assert.equal(alias('Λονδίνο','el')?.shortName,false,'a preferred nonlocal language alias remains eligible');
 assert.ok(alias('مَكّة','ar')?.normalized.includes('\u064e'),'combining marks survive generated lookup normalization');
 assert.equal(first.entries.some(entry=>entry.normalized==='مكة'),false,'the unmarked spelling is not synthesized');
 assert.equal(first.manifest.countryInfo.sha256,createHash('sha256').update(await readFile(countryFile)).digest('hex'));
 assert.equal(first.manifest.countryInfo.languageField.includes('declared language codes'),true);
 assert.equal(first.manifest.counts.shortNameRejectedAmbiguous>0,true);
 assert.equal(first.manifest.counts.shortNameRejectedLetters>0,true);
 assert.equal(first.manifest.counts.expiredRows>0,true);
 assert.equal(first.manifest.counts.unknownToRows>0,true);
 assert.equal(first.manifest.counts.futureOrUnknownFromRows>0,true);
 assert.equal(first.entries.some(entry=>'countryCode' in entry||'country' in entry),false,'country data is not shipped');
});
