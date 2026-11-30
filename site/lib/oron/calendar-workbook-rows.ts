import {attr,children,officeRel,openEventWorkbook,sheetNS,single,unsupportedBook,type Xml} from './calendar-workbook-package';
import {localDateTime,validTimeZone} from './schedule-time';
import type {CaptureFields} from './student-calendar-capture';
import {HttpError} from './auth';

export type EventRow={sheet:string;row:number;title:string;start:string;end:string;zone:string;location:string};
export type DeadlineRow={sheet:string;row:number;title:string;due:string;zone:string};
const limit=()=>new HttpError(413,'Use up to 8 sheets, 200 rows per event sheet and 32 selectable events.');
const clean=(s:string,max:number)=>s.length<=max&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
function hidden(v:string|undefined){return v!==undefined&&v!=='false'&&v!=='0';}
function rich(n:Xml){
 const parts=n.children.filter(c=>c.uri===sheetNS&&(c.name==='t'||c.name==='r'));
 return parts.map(c=>c.name==='t'?c.text:single(c,'t').text).join('');
}
function cell(n:Xml,strings:string[]):string|null{
 if(children(n,'f').length||attr(n,'cm')||attr(n,'vm'))return null;
 const type=attr(n,'t'),v=children(n,'v');
 if(type==='inlineStr')return rich(single(n,'is'));
 if(type==='s'&&v.length===1&&/^(?:0|[1-9]\d*)$/.test(v[0].text))return strings[Number(v[0].text)]??null;
 if(type==='d'&&v.length===1)return v[0].text;
 return !v.length&&!children(n,'is').length?'':null;
}
function position(ref:string){
 const m=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref.replaceAll('$',''));
 if(!m)throw unsupportedBook();
 const col=Array.from(m[1]).reduce((v,c)=>v*26+c.charCodeAt(0)-64,0);
 return {col,row:Number(m[2])};
}
function range(ref:string){
 const [a,b,...rest]=ref.split(':');if(rest.length)throw unsupportedBook();
 const lo=position(a),hi=b?position(b):lo;
 if(lo.col>hi.col||lo.row>hi.row)throw unsupportedBook();
 return {lo,hi};
}
function sheetRows(root:Xml,name:string,strings:string[],purpose:'event'|'deadline'){
 if(root.uri!==sheetNS||root.name!=='worksheet')throw unsupportedBook();
 if(children(root,'tableParts').length||children(root,'extLst').length||hidden(attr(children(root,'sheetFormatPr')[0]??root,'zeroHeight')))return [];
 const sheetData=single(root,'sheetData'),rows=children(sheetData,'row');
 if(rows.length>200)throw limit();
 // A formula range can cover cells whose cached result appears to be literal.
 const areas=[...children(root,'mergeCells').flatMap(m=>children(m,'mergeCell').map(r=>range(attr(r,'ref')??'')))];
 for(const r of rows)for(const c of children(r,'c'))for(const f of children(c,'f')){
  const ref=attr(f,'ref');if(ref)areas.push(range(ref));else if(['array','dataTable'].includes(attr(f,'t')??''))return [];
 }
 const cols=children(root,'cols').flatMap(c=>children(c,'col')).filter(c=>hidden(attr(c,'hidden'))||Number(attr(c,'width'))===0);
 if(areas.length>256||cols.length>256)throw limit();
 const blocked=(col:number,row:number)=>cols.some(c=>col>=Number(attr(c,'min'))&&col<=Number(attr(c,'max')))||
  areas.some(r=>col>=r.lo.col&&col<=r.hi.col&&row>=r.lo.row&&row<=r.hi.row);
 const headers=new Map<string,number>(),result:(EventRow|DeadlineRow)[]=[];let previous=0;
 for(const r of rows){
  const row=Number(attr(r,'r'));if(!Number.isSafeInteger(row)||row<=previous||row>1048576)throw unsupportedBook();previous=row;
  if(hidden(attr(r,'hidden'))||Number(attr(r,'ht')??1)===0)continue;
  const cells=new Map<number,Xml>();
  for(const c of children(r,'c')){
   const p=position(attr(c,'r')??'');if(p.row!==row||cells.has(p.col))throw unsupportedBook();cells.set(p.col,c);
  }
  if(row===1){
   for(const [col,c] of cells){
    if(blocked(col,1))continue;const h=cell(c,strings)?.trim().toLowerCase().replace(/\s+/g,'');
    if(!h)continue;const key=purpose==='deadline'&&h==='deadline'?'due':h;
    if(!(purpose==='event'?['title','start','end','timezone','location']:['title','due','timezone']).includes(key))continue;
    if(headers.has(key))return [];headers.set(key,col);
   }
   continue;
  }
  if(!(purpose==='event'?['title','start','end']:['title','due']).every(k=>headers.has(k)))return [];
  const values=new Map<string,string>();let usable=true;
  for(const [key,col] of headers){
   const c=cells.get(col),v=c?cell(c,strings):'';
   if(blocked(col,row)||v===null||!clean(v,key==='location'?500:key==='title'?200:100)){usable=false;break;}
   values.set(key,v.trim());
  }
  const title=values.get('title');if(usable&&title){if(purpose==='event')result.push({sheet:name,row,title,start:values.get('start')!,end:values.get('end')!,zone:values.get('timezone')??'',location:values.get('location')??''});else result.push({sheet:name,row,title,due:values.get('due')!,zone:values.get('timezone')??''});}
 }
 return result;
}
export function workbookRows(bytes:Uint8Array):Promise<EventRow[]>;
export function workbookRows(bytes:Uint8Array,purpose:'deadline'):Promise<DeadlineRow[]>;
export async function workbookRows(bytes:Uint8Array,purpose:'event'|'deadline'='event'){
 try{
  const book=await openEventWorkbook(bytes);
  try{
   if(book.strings&&(book.strings.uri!==sheetNS||book.strings.name!=='sst'))throw unsupportedBook();
   const strings=book.strings?children(book.strings,'si').map(rich):[],result:(EventRow|DeadlineRow)[]=[];
   const sheets=children(single(book.workbook,'sheets'),'sheet'),names=new Set<string>(),targets=new Set<string>();
   if(!sheets.length||sheets.length>8)throw limit();
   for(const s of sheets){
    const name=attr(s,'name'),rel=book.relationships.get(attr(s,'id',officeRel)??'');
    if(!name||!clean(name,31)||names.has(name.toLowerCase())||!rel||targets.has(rel.target))throw unsupportedBook();
    names.add(name.toLowerCase());targets.add(rel.target);
    if((attr(s,'state')??'visible')!=='visible'||rel.type!==officeRel+'/worksheet')continue;
    result.push(...sheetRows(await book.read(rel.target),name,strings,purpose));if(result.length>32)throw limit();
   }
   return result;
  }finally{await book.close();}
 }catch(e){throw e instanceof HttpError?e:unsupportedBook();}
}
const dateOnly=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00Z'))&&new Date(s+'T00:00Z').toISOString().slice(0,10)===s;
function instant(value:string,zone:string){
 const m=/^(\d{4}-\d\d-\d\d)T((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/.exec(value);
 if(!m||!dateOnly(m[1]))return null;
 const wall=Date.parse(m[1]+'T'+m[2]+':00Z'),seconds=Number(m[3]??0)*1000;
 const matches=(n:number)=>{const p=localDateTime(n,zone);return p.date===m[1]&&p.time===m[2];};
 if(m[4]){
  const n=Date.parse(value);if(!Number.isFinite(n)||zone&&!matches(n))return null;
  return new Date(n).toISOString();
 }
 if(!zone)return null;
 const options=new Set<number>();
 for(const dt of [-36,0,36]){
  const sample=wall+dt*3600000,p=localDateTime(sample,zone);
  const offset=Date.parse(p.date+'T'+p.time+'Z')-sample,guess=wall-offset+seconds;
  if(matches(guess))options.add(guess);
 }
 return options.size===1?new Date([...options][0]).toISOString():null;
}
export function eventRowFields(row:EventRow){
 const {title,start,end,location,zone}=row,draft:Partial<CaptureFields>={title,location};
 const allDay=dateOnly(start)&&dateOnly(end);
 if(zone&&!(zone==='UTC'||zone.includes('/'))||zone&&!validTimeZone(zone))return {draft,fields:null};
 if(allDay)return {draft,fields:{title,start,end,location,timeZone:'UTC',allDay:true}};
 if(zone)draft.timeZone=zone;
 const a=instant(start,zone),b=instant(end,zone);
 if(a)draft.start=a;if(b)draft.end=b;
 return {draft,fields:a&&b?{title,start:a,end:b,location,timeZone:zone||'UTC',allDay:false}:null};
}
