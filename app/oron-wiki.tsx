'use client';
import {useEffect,useState} from 'react';
import {BookOpen,Check,Download,FolderOpen,RefreshCw,Trash2} from 'lucide-react';
type Page={id:string;title:string;content:string;sourceIds:string[];links:string[];reviewed:boolean};
async function api(path:string,method='GET',body?:unknown){const r=await fetch('/api/wiki'+path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json() as {error?:string;pages?:Page[];files?:{path:string;content:string}[]};if(!r.ok)throw new Error(d.error||'The wiki could not be updated.');return d;}
export default function Wiki(){
 const [pages,setPages]=useState<Page[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[selected,setSelected]=useState<Page|null>(null);
 useEffect(()=>{void api('').then(d=>setPages(d.pages||[])).catch(e=>setError(e.message));},[]);
 async function compile(){setBusy(true);setError('');try{const d=await api('/compile','POST',{});setPages(d.pages||[]);setNotice('New notes are ready for review.');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function review(){if(!selected)return;setBusy(true);try{const d=await api('/'+selected.id,'POST',{...selected,reviewed:true});setPages(d.pages||[]);setSelected(null);setNotice('Note accepted. Oron can now use it.');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function remove(id:string){try{const d=await api('/'+id,'DELETE');setPages(d.pages||[]);setSelected(null);}catch(e){setError((e as Error).message);}}
 async function exportFolder(){setError('');try{
  const picker=(window as unknown as {showDirectoryPicker?: (x:{mode:string})=>Promise<any>}).showDirectoryPicker;
  if(!picker){setError('Folder access needs Chrome or Edge. You can download Markdown below in this browser.');return;}
  const handle=await picker({mode:'readwrite'});const d=await api('/export');
  const folder=await handle.getDirectoryHandle('Oron-'+new Date().toISOString().replace(/[:.]/g,'-'),{create:true});
  for(const file of d.files||[]){const parts=file.path.split('/');let directory=folder;for(const part of parts.slice(0,-1))directory=await directory.getDirectoryHandle(part,{create:true});const entry=await directory.getFileHandle(parts[parts.length-1],{create:true});const writable=await entry.createWritable();await writable.write(file.content);await writable.close();}
  setNotice('Linked Markdown notes saved in a new Oron folder. Existing notes were preserved.');
 }catch(e){if((e as Error).name!=='AbortError')setError((e as Error).message);}}
 async function download(){try{const d=await api('/export');const md=(d.files||[]).map(f=>`<!-- ${f.path} -->\n${f.content}`).join('\n\n---\n\n');const href=URL.createObjectURL(new Blob([md],{type:'text/markdown'}));const a=document.createElement('a');a.href=href;a.download='Oron-wiki.md';a.click();URL.revokeObjectURL(href);}catch(e){setError((e as Error).message);}}
 return <section className="wiki-section"><div className="wiki-head"><div><h2><BookOpen size={20}/> Knowledge wiki</h2><p>Compile sources into linked notes. Review new notes before Oron uses them.</p></div><button className="primary-button" onClick={compile} disabled={busy}><RefreshCw size={16}/>{busy?'Working…':'Compile sources'}</button></div>
 {error&&<p className="error-banner" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 <div className="wiki-actions"><button className="secondary-button" onClick={exportFolder}><FolderOpen size={16}/>Save to Obsidian folder</button><button className="secondary-button" onClick={download}><Download size={16}/>Download Markdown</button></div>
 {!pages.length&&<p className="wiki-empty">Compiled notes will appear here.</p>}
 <div className="memory-list">{pages.map(p=><button className="wiki-row" key={p.id} onClick={()=>setSelected(p)}><span><strong>{p.title}</strong><small>{p.sourceIds.length} sources · {p.reviewed?'Reviewed':'Needs review'}</small></span><BookOpen size={18}/></button>)}</div>
 {selected&&<div className="inset-form"><label>Title<input value={selected.title} onChange={e=>setSelected({...selected,title:e.target.value,reviewed:false})}/></label><label>Note<textarea rows={10} value={selected.content} onChange={e=>setSelected({...selected,content:e.target.value,reviewed:false})}/></label><div className="wiki-actions"><button className="primary-button" onClick={review} disabled={busy}><Check size={16}/>Accept note</button><button className="secondary-button" onClick={()=>setSelected(null)}>Close</button><button className="icon-button destructive" aria-label="Delete wiki note" onClick={()=>remove(selected.id)}><Trash2 size={16}/></button></div></div>}
 </section>;
}
