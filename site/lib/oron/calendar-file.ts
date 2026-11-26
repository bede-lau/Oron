/** RFC 5545 TEXT and content lines. The continuation space counts toward the octet limit. */
export function calendarText(value:string){
 return value.replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/[,;]/g,c=>'\\'+c);
}
export function calendarTimestamp(value:number|string){
 return new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
}
export function calendarLines(lines:string[]){
 const encoder=new TextEncoder();
 return lines.map(line=>{
  let result='',bytes=0;
  for(const character of line){
   const size=encoder.encode(character).length;
   if(bytes+size>75){result+='\r\n ';bytes=1;}
   result+=character;bytes+=size;
  }
  return result;
 }).join('\r\n')+'\r\n';
}
