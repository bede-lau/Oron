import names from './names.generated.ts';

function normalizePlaceName(value:string):string{
 return value.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('en-US').replace(/[_’‘]/g,character=>character==='_'?' ':'\'').replace(/\s+/g,' ').trim();
}

/** True when an exact normalized name appears in the bundled GeoNames city extract. */
export function hasOfflinePlaceName(value:string):boolean{
 if(typeof value!=='string'||!value.trim()||value.length>200)return false;
 const wanted=normalizePlaceName(value);
 let low=0,high=names.length-1;
 while(low<=high){
  const middle=(low+high)>>>1,candidate=names[middle];
  if(candidate===wanted)return true;
  if(candidate<wanted)low=middle+1;
  else high=middle-1;
 }
 return false;
}
