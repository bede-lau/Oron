import {ZipReader,Uint8ArrayReader,type FileEntry} from '@zip.js/zip.js/index-native.js';
import {SaxesParser} from 'saxes';
import {HttpError} from './auth';

export const xlsxMime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const xlsxLimit=1024*1024;
export const unsupportedBook=()=>new HttpError(400,'Use a standard .xlsx workbook with visible rows and literal Title, Start and End columns.');
const tooLarge=()=>new HttpError(413,'Use a smaller workbook, up to 1 MiB compressed and 4 MiB expanded.');
export const sheetNS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const packageNS='http://schemas.openxmlformats.org/package/2006/';
export const officeRel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export type Xml={name:string;uri:string;attrs:Map<string,string>;children:Xml[];text:string};
const key=(name:string,uri:string)=>uri+'|'+name;
export const attr=(node:Xml,name:string,uri='')=>node.attrs.get(key(name,uri));
export const children=(n:Xml,name:string,uri=n.uri)=>n.children.filter(c=>c.name===name&&c.uri===uri);
export function single(n:Xml,name:string){
 const matches=children(n,name);if(matches.length!==1)throw unsupportedBook();return matches[0];
}
function xml(bytes:Uint8Array){
 const data=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 const parser=new SaxesParser({xmlns:true}),stack:Xml[]=[];let root:Xml|undefined,nodes=0;
 parser.on('doctype',()=>{throw unsupportedBook();});
 parser.on('opentag',tag=>{
  if(++nodes>16_000||stack.length>48||Object.keys(tag.attributes).length>40)throw tooLarge();
  const n:Xml={name:tag.local,uri:tag.uri,attrs:new Map(),children:[],text:''};
  for(const a of Object.values(tag.attributes))n.attrs.set(key(a.local,a.uri),a.value);
  if(stack.length)stack[stack.length-1].children.push(n);else root=n;stack.push(n);
 });
 const text=(s:string)=>{if(stack.length)stack[stack.length-1].text+=s;};
 parser.on('text',text);parser.on('cdata',text);parser.on('closetag',()=>{stack.pop();});parser.write(data).close();
 if(!root)throw unsupportedBook();return root;
}
export async function openEventWorkbook(bytes:Uint8Array){
 if(bytes.length>xlsxLimit)throw tooLarge();
 const archive=new ZipReader(new Uint8ArrayReader(bytes),{useWebWorkers:false,useCompressionStream:true,strictness:'strict',checkSignature:true,checkOverlappingEntry:true});
 const parts=new Map<string,FileEntry>(),names=new Set<string>();
 let declared=0,expanded=0;
 try{
  for await(const e of archive.getEntriesGenerator()){
   const path=e.filename.replace(/\/$/,'');
   if(names.size>=80)throw tooLarge();
   if(!path||path.length>180||path.split('/').some(s=>!s||s==='.'||s==='..')||/[\\:%?#\x00-\x1f]/.test(path)||e.encrypted||names.has(path.toLowerCase()))throw unsupportedBook();
   names.add(path.toLowerCase());if(e.directory)continue;
   if(![0,8].includes(e.compressionMethod)||/\.bin$|(?:^|\/)(?:externalLinks|embeddings|macrosheets|activeX)\//i.test(path))throw unsupportedBook();
   declared+=e.uncompressedSize;if(declared>4*xlsxLimit||e.uncompressedSize>xlsxLimit)throw tooLarge();
   parts.set(path,e);
  }
  async function read(path:string){
   const entry=parts.get(path);if(!entry)throw unsupportedBook();
   const chunks:Uint8Array[]=[];let used=0;
   const writer=new WritableStream<Uint8Array>({write(chunk){
    used+=chunk.length;expanded+=chunk.length;
    if(used>entry.uncompressedSize||used>xlsxLimit||expanded>4*xlsxLimit)throw tooLarge();
    chunks.push(chunk.slice());
   }});
   await entry.getData(writer);if(used!==entry.uncompressedSize)throw unsupportedBook();
   const buffer=new Uint8Array(used);let at=0;for(const c of chunks){buffer.set(c,at);at+=c.length;}
   return xml(buffer);
  }
  const types=await read('[Content_Types].xml'),links=await read('_rels/.rels');
  if(types.uri!==packageNS+'content-types'||types.name!=='Types'||links.uri!==packageNS+'relationships'||links.name!=='Relationships')throw unsupportedBook();
  const workbooks=children(types,'Override').filter(o=>attr(o,'PartName')==='/xl/workbook.xml');
  const roots=children(links,'Relationship').filter(r=>attr(r,'Type')===officeRel+'/officeDocument');
  if(workbooks.length!==1||attr(workbooks[0],'ContentType')!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'||
     roots.length!==1||!['xl/workbook.xml','/xl/workbook.xml'].includes(attr(roots[0],'Target')??'')||attr(roots[0],'TargetMode')==='External')throw unsupportedBook();
  const workbook=await read('xl/workbook.xml'),rels=await read('xl/_rels/workbook.xml.rels');
  if(workbook.uri!==sheetNS||workbook.name!=='workbook'||rels.uri!==links.uri||rels.name!=='Relationships')throw unsupportedBook();
  const relationships=new Map<string,{type:string;target:string}>();
  for(const r of children(rels,'Relationship')){
   const id=attr(r,'Id'),target=attr(r,'Target'),type=attr(r,'Type');
   if(!id||!target||!type||relationships.has(id)||attr(r,'TargetMode')==='External')throw unsupportedBook();
   const resolved=target.startsWith('/')?target.slice(1):'xl/'+target;
   if(!parts.has(resolved))throw unsupportedBook();
   relationships.set(id,{type,target:resolved});
  }
  const shared=[...relationships.values()].filter(r=>r.type===officeRel+'/sharedStrings');
  if(shared.length>1)throw unsupportedBook();
  return {workbook,relationships,strings:shared.length?await read(shared[0].target):null,read,close:()=>archive.close()};
 }catch(e){await archive.close();throw e;}
}
