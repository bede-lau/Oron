import nativeNames,{type NativePlaceName} from './native-names.generated';

function normalizeNativePlaceName(value:string):string{
 return value.normalize('NFC').normalize('NFKC').toLocaleLowerCase('und').replace(/[_’‘]/gu,character=>character==='_'?' ':'\'').replace(/\s+/gu,' ').trim();
}

/** Return exact language-tagged GeoNames matches, preserving their original script and provenance. */
export function findOfflineNativePlaceNames(value:string):NativePlaceName[]{
 if(typeof value!=='string'||!value.trim()||value.length>200)return [];
 const wanted=normalizeNativePlaceName(value);
 let low=0,high=nativeNames.length;
 while(low<high){
  const middle=(low+high)>>>1;
  if(nativeNames[middle].normalized<wanted)low=middle+1;
  else high=middle;
 }
 const matches:NativePlaceName[]=[];
 for(let index=low;index<nativeNames.length&&nativeNames[index].normalized===wanted;index++)matches.push(nativeNames[index]);
 return matches;
}

/** True when an exact native-script name appears in the bundled GeoNames city subset. */
export function hasOfflineNativePlaceName(value:string):boolean{
 return findOfflineNativePlaceNames(value).length>0;
}
