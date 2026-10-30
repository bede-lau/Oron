#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir, stat, writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {basename, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const args=process.argv.slice(2);
function option(name){const index=args.indexOf(name);return index<0?null:args[index+1]||null;}
const citiesInput=option('--cities'),namesInput=option('--alternate-names'),countryInfoInput=option('--country-info'),citiesArchive=option('--cities-archive'),namesArchive=option('--alternate-names-archive');
const minCityRows=Number(option('--min-city-rows')||1000),minAlternateRows=Number(option('--min-alternate-rows')||1000000),minCountryRows=Number(option('--min-country-rows')||100);
const asOf=option('--as-of')||new Date().toISOString().slice(0,10);
if(!/^\d{4}-\d{2}-\d{2}$/.test(asOf)||!Number.isSafeInteger(minCityRows)||minCityRows<1||!Number.isSafeInteger(minAlternateRows)||minAlternateRows<1||!Number.isSafeInteger(minCountryRows)||minCountryRows<1)throw new Error('Invalid --as-of or minimum row-count option');
if(!citiesInput||!namesInput||!countryInfoInput||!citiesArchive||!namesArchive){
 console.error('Usage: node scripts/generate-offline-native-place-names.mjs --cities cities15000.txt --alternate-names alternateNamesV2.txt --country-info countryInfo.txt --cities-archive cities15000.zip --alternate-names-archive alternateNamesV2.zip');
 process.exit(2);
}
const root=resolve(option('--output-directory')||resolve(dirname(fileURLToPath(import.meta.url)),'../lib/oron/place-data'));
const hashFile=async path=>{
 const hash=createHash('sha256');
 for await(const chunk of createReadStream(path))hash.update(chunk);
 return hash.digest('hex');
};
const sha256=await Promise.all([citiesArchive,namesArchive,citiesInput,namesInput,countryInfoInput].map(hashFile));
const [citiesArchiveSha256,alternateNamesArchiveSha256,citiesTsvSha256,alternateNamesTsvSha256,countryInfoSha256]=sha256;
const byteSizes=await Promise.all([citiesArchive,namesArchive,citiesInput,namesInput,countryInfoInput].map(async path=>(await stat(path)).size));
const countryLanguages=new Map();
let countryRows=0,invalidCountryRows=0;
for await(const line of createInterface({input:createReadStream(countryInfoInput,{encoding:'utf8'}),crlfDelay:Infinity})){
 if(!line||line.startsWith('#'))continue;
 const columns=line.split('\t');
 if(columns.length<16||! /^[A-Z]{2}$/.test(columns[0])){invalidCountryRows++;continue;}
 countryRows++;
 countryLanguages.set(columns[0],new Set(columns[15].split(',').filter(Boolean).map(value=>value.split('-')[0].toLowerCase())));
}
if(invalidCountryRows||countryRows<minCountryRows)throw new Error(`Invalid countryInfo input: rows=${countryRows}, invalid=${invalidCountryRows}`);
const cities=new Map();
let cityRows=0,invalidCityRows=0,newestCityModification='';
for await(const line of createInterface({input:createReadStream(citiesInput, {encoding:'utf8'}),crlfDelay:Infinity})){
 if(!line)continue;
 const columns=line.split('\t');
 if(columns.length<19||!/^\d+$/.test(columns[0])){invalidCityRows++;continue;}
 if(columns[6]!=='P')continue;
 cityRows++;
 cities.set(columns[0],columns[8]);
 if(/^\d{4}-\d{2}-\d{2}$/.test(columns[18])&&columns[18]>newestCityModification)newestCityModification=columns[18];
}
if(invalidCityRows||cityRows<minCityRows||!newestCityModification)throw new Error(`Invalid cities15000 input: rows=${cityRows}, invalid=${invalidCityRows}`);

const pseudoLanguages=new Set(['post','iata','icao','faac','abbr','link','wkdt','phon','piny','fr_1793']);
const languagePattern=/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const hasNativeScriptLetters=value=>{
 const letters=[...value].filter(character=>/\p{L}/u.test(character));
 return letters.length>0&&letters.every(character=>!/[\p{Script=Latin}]/u.test(character));
};
const normalize=value=>value.normalize('NFC').normalize('NFKC').toLocaleLowerCase('und').replace(/[_’‘]/g,character=>character==='_'?' ':'\'').replace(/\s+/gu,' ').trim();
const asOfParts=asOf.split('-').map(Number);
function parsePeriod(value){
	const text=value.trim();let parts,precision;
	if(/^\d{4}$/.test(text)){parts=[Number(text)];precision=1;}
	else if(/^\d{6}$/.test(text)){parts=[Number(text.slice(0,4)),Number(text.slice(4,6))];precision=2;}
	else if(/^\d{8}$/.test(text)){parts=[Number(text.slice(0,4)),Number(text.slice(4,6)),Number(text.slice(6,8))];precision=3;}
	else if(/^\d{4}[-./]\d{2}$/.test(text)){parts=text.split(/[-./]/).map(Number);precision=2;}
	else if(/^\d{4}[-./]\d{2}[-./]\d{2}$/.test(text)){parts=text.split(/[-./]/).map(Number);precision=3;}
	else if(/^\d{2}[./-]\d{2}[./-]\d{4}$/.test(text)){const [day,month,year]=text.split(/[./-]/).map(Number);parts=[year,month,day];precision=3;}
	else return null;
	if(parts[0]<1||parts[1]>12||parts[1]<1||parts[2]>31||parts[2]<1)return null;
	if(precision===3){const [year,month,day]=parts;const date=new Date(Date.UTC(year,month-1,day));if(date.getUTCFullYear()!==year||date.getUTCMonth()+1!==month||date.getUTCDate()!==day)return null;}
	return {parts,precision};
}
function comparePeriodToAsOf(period){
	for(let index=0;index<period.precision;index++){
		const current=asOfParts[index]??0;
		if(period.parts[index]<current)return -1;
		if(period.parts[index]>current)return 1;
	}
	return 0;
}
const aliases=new Map(),normalizedGeoIds=new Map(),aliasRows=[];
let alternateRows=0,invalidAlternateRows=0,cityJoinedRows=0,preferredRows=0,localLanguageRows=0,nativeScriptRows=0,shortNameRows=0,shortNameAcceptedRows=0,shortNameRejectedCountry=0,shortNameRejectedLetters=0,shortNameRejectedAmbiguous=0,excludedFlags=0,expiredRows=0,futureOrUnknownFromRows=0,unknownToRows=0,excludedLanguageRows=0,excludedLanguageMatchRows=0,excludedNonNativeRows=0,emptyNameRows=0;
for await(const line of createInterface({input:createReadStream(namesInput,{encoding:'utf8'}),crlfDelay:Infinity})){
 if(!line)continue;
 alternateRows++;
 const columns=line.split('\t');
 if(columns.length<10||!/^\d+$/.test(columns[1])){invalidAlternateRows++;continue;}
 const [id,geonameId,language,rawName,preferred,isShort,isColloquial,isHistoric,from='',to='']=columns;
 if(!cities.has(geonameId))continue;
 cityJoinedRows++;
 if(isColloquial==='1'||isHistoric==='1'){excludedFlags++;continue;}
 if(from){const period=parsePeriod(from);if(!period||comparePeriodToAsOf(period)>0){futureOrUnknownFromRows++;continue;}}
 if(to){const period=parsePeriod(to);if(!period){unknownToRows++;continue;}if(comparePeriodToAsOf(period)<0){expiredRows++;continue;}}
 if(!languagePattern.test(language)||pseudoLanguages.has(language.toLowerCase())||language.length>7){excludedLanguageRows++;continue;}
 if(!rawName.trim()){emptyNameRows++;continue;}
 const name=rawName.normalize('NFC').trim();
 if(!hasNativeScriptLetters(name)){excludedNonNativeRows++;continue;}
 const normalized=normalize(name),languageBase=language.split('-')[0].toLowerCase(),countryCode=cities.get(geonameId);
 const isLocalLanguage=countryLanguages.get(countryCode)?.has(languageBase)??false,isPreferred=preferred==='1',isShortName=isShort==='1';
 if(isPreferred)preferredRows++;
 if(isLocalLanguage)localLanguageRows++;
 if(isShortName){
  if(!isLocalLanguage){shortNameRejectedCountry++;continue;}
  if([...name].filter(character=>/\p{L}/u.test(character)).length<2){shortNameRejectedLetters++;continue;}
  shortNameRows++;
 }else if(!isPreferred&&!isLocalLanguage){excludedLanguageMatchRows++;continue;}
 const candidate={alternateNameId:id,geonameId,language:language.toLowerCase(),name,normalized,isShortName};
 aliasRows.push(candidate);
 const ids=normalizedGeoIds.get(normalized)??new Set();ids.add(geonameId);normalizedGeoIds.set(normalized,ids);
 nativeScriptRows++;
}
if(invalidAlternateRows||alternateRows<minAlternateRows||!aliasRows.length)throw new Error(`Invalid alternateNamesV2 input: rows=${alternateRows}, invalid=${invalidAlternateRows}, aliases=${aliasRows.length}`);
const acceptedRows=aliasRows.filter(alias=>{
 if(alias.isShortName&&normalizedGeoIds.get(alias.normalized)?.size!==1){shortNameRejectedAmbiguous++;return false;}
 if(alias.isShortName)shortNameAcceptedRows++;
 return true;
});
for(const alias of acceptedRows){
 const key=`${alias.language}\t${alias.normalized}`,prior=aliases.get(key);
 if(prior){prior.geonameIds.add(alias.geonameId);if(alias.alternateNameId<prior.alternateNameId)prior.alternateNameId=alias.alternateNameId;prior.shortName=prior.shortName&&alias.isShortName;}
 else aliases.set(key,{alternateNameId:alias.alternateNameId,geonameIds:new Set([alias.geonameId]),language:alias.language,name:alias.name,normalized:alias.normalized,shortName:alias.isShortName});
}
const sorted=[...aliases.values()].map(alias=>({alternateNameId:alias.alternateNameId,geonameIds:[...alias.geonameIds].sort((a,b)=>Number(a)-Number(b)),language:alias.language,name:alias.name,normalized:alias.normalized,shortName:alias.shortName})).sort((a,b)=>a.normalized<b.normalized?-1:a.normalized>b.normalized?1:a.language<b.language?-1:a.language>b.language?1:a.alternateNameId.localeCompare(b.alternateNameId));
const generated=`export type NativePlaceName={alternateNameId:string;geonameIds:string[];language:string;name:string;normalized:string;shortName:boolean};\nexport default ${JSON.stringify(sorted)} as NativePlaceName[];\n`;
const manifest={
 source:'GeoNames cities15000 + alternateNamesV2 + countryInfo extracts',
 sourceUrls:['https://download.geonames.org/export/dump/cities15000.zip','https://download.geonames.org/export/dump/alternateNamesV2.zip','https://download.geonames.org/export/dump/countryInfo.txt'],
 sourceReadmeUrl:'https://download.geonames.org/export/dump/readme.txt',
 sourceLicense:'Creative Commons Attribution 4.0 International (CC BY 4.0)',
 sourceLicenseUrl:'https://creativecommons.org/licenses/by/4.0/',
 attribution:'GeoNames (https://www.geonames.org/)',
 changes:'Filtered alternate names to preferred or countryInfo-declared-language native-script populated-place names with no Latin letters; excluded pseudo-language, colloquial, historic, ended, future-start and unparseable-period aliases. Short names are limited to countryInfo-declared languages, at least two Unicode letters, and spellings that map to one geonameId in the filtered city subset. Preserved Unicode spelling using NFC/NFKC normalization for lookup. Country/language values are used only during generation and are not included in output.',
 asOfDate:asOf,
 sourceArchives:[
  {name:basename(citiesArchive),sha256:citiesArchiveSha256,bytes:byteSizes[0]},
  {name:basename(namesArchive),sha256:alternateNamesArchiveSha256,bytes:byteSizes[1]}
 ],
 sourceTsvs:[
  {name:basename(citiesInput),sha256:citiesTsvSha256,bytes:byteSizes[2]},
  {name:basename(namesInput),sha256:alternateNamesTsvSha256,bytes:byteSizes[3]}
 ],
 countryInfo:{name:basename(countryInfoInput),sourceUrl:'https://download.geonames.org/export/dump/countryInfo.txt',sha256:countryInfoSha256,bytes:byteSizes[4],rows:countryRows,languageField:'GeoNames declared language codes, comma-separated; base code is matched to alternate-name language tags'},
 sourceLatestCityModificationDate:newestCityModification,
 counts:{cityRows,countryRows,alternateRows,cityJoinedRows,preferredRows,localLanguageRows,candidateNativeScriptRows:nativeScriptRows,shortNameRows,shortNameAcceptedRows,shortNameRejectedCountry,shortNameRejectedLetters,shortNameRejectedAmbiguous,uniqueAliases:sorted.length,uniqueShortAliases:sorted.filter(alias=>alias.shortName).length,invalidCityRows,invalidCountryRows,invalidAlternateRows,excludedFlags,expiredRows,futureOrUnknownFromRows,unknownToRows,excludedLanguageRows,excludedLanguageMatchRows,excludedNonNativeRows,emptyNameRows},
 includedColumns:['geonameid join','alternateNameId','isolanguage','alternateName','isPreferredName','countryInfo declared-language eligibility','short-name eligibility flag'],
 excludedColumns:['all coordinates','population','country and administrative fields','asciiname transliterations','nonpreferred names outside the declared language list','pseudo-language entries','colloquial/historic names','ended or unparseable periods','future or unparseable start periods','short names failing local-language, two-letter, or unique-feature requirements'],
 normalization:'NFC then NFKC, lowercase with locale und, underscores to spaces, apostrophe variants to ASCII apostrophe, collapse whitespace; combining marks are preserved',
 generatedData:'native-names.generated.ts',
 generatedDataBytes:Buffer.byteLength(generated)
};
await mkdir(root,{recursive:true});
await writeFile(resolve(root,'native-names.generated.ts'),generated);
await writeFile(resolve(root,'native-manifest.json'),`${JSON.stringify(manifest,null,2)}\n`);
console.log(JSON.stringify({rows:alternateRows,cityRows,countryRows,cityJoinedRows,preferredRows,localLanguageRows,nativeScriptRows,shortNameRows,shortNameAcceptedRows,shortNameRejectedCountry,shortNameRejectedLetters,shortNameRejectedAmbiguous,uniqueAliases:sorted.length,uniqueShortAliases:sorted.filter(alias=>alias.shortName).length,expiredRows,futureOrUnknownFromRows,unknownToRows,excludedLanguageMatchRows,generatedBytes:Buffer.byteLength(generated),manifestBytes:Buffer.byteLength(JSON.stringify(manifest,null,2)+'\n')}));
