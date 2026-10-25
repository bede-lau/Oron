export type ReplySummaryBlock=
  | {type:'paragraph';text:string}
  | {type:'unordered-list';items:string[]}
  | {type:'ordered-list';start:number;items:string[]};

type ListMarker={kind:'unordered'|'ordered';content:string;separator?:'.'|')';number?:number};
function marker(line:string):ListMarker|null{
 const match=/^[\t ]*(-[\t ]+|([0-9]+)([.)])[\t ]+)(.*)$/u.exec(line);
 if(!match)return null;
 if(match[2]===undefined)return {kind:'unordered',content:match[4]};
 const number=Number(match[2]);
 if(!Number.isSafeInteger(number)||number<1||number>1_000||String(number)!==match[2])return null;
 return {kind:'ordered',content:match[4],number,separator:match[3] as '.'|')'};
}

function listAt(lines:string[],start:number):{block:ReplySummaryBlock;end:number}|null{
 const first=marker(lines[start]);
 if(!first)return null;
 const items=[first.content];
 let entries=1,index=start+1,lastNumber=first.number;
 while(index<lines.length){
  const next=marker(lines[index]);
  if(next){
   const sameKind=next.kind===first.kind&&(first.kind==='unordered'||next.separator===first.separator&&next.number===lastNumber!+1);
   if(!sameKind)break;
   items.push(next.content);entries++;
   if(next.kind==='ordered')lastNumber=next.number;
   index++;
   continue;
  }
  if(/^[\t ]{2,}\S/u.test(lines[index])){
   items[items.length-1]+=`\n${lines[index]}`;
   index++;
   continue;
  }
  break;
 }
 if(entries<2)return null;
 return {block:first.kind==='unordered'?{type:'unordered-list',items}:{type:'ordered-list',start:first.number!,items},end:index};
}

/** Split plain reply prose into paragraphs and only clearly marked multi-item lists. */
export function parseReplySummaryBlocks(value:string):ReplySummaryBlock[]{
 const blocks:ReplySummaryBlock[]=[];
 for(const paragraph of value.split(/\n[\t ]*\n+/u)){
  const lines=paragraph.split('\n');
  let plain:string[]=[];
  const flush=()=>{
   const text=plain.join('\n').trim();
   if(text)blocks.push({type:'paragraph',text});
   plain=[];
  };
  for(let index=0;index<lines.length;){
   const list=listAt(lines,index);
   if(list){flush();blocks.push(list.block);index=list.end;}
   else {plain.push(lines[index]);index++;}
  }
  flush();
 }
 return blocks;
}
