/** Resolve the first inline plain-text MIME part. Never traverse a forwarded message or fetch attachments. */
export function gmailInlineBody(payload:unknown):string|null {
  let count=0;
  function visit(value:unknown,depth:number):string|null {
    if (!value || typeof value!=='object' || Array.isArray(value) || depth>8 || ++count>100) throw new TypeError('Invalid Gmail MIME tree');
    const part=value as Record<string,unknown>;
    if (typeof part.filename==='string'&&part.filename) return null;
    if (Array.isArray(part.headers)&&part.headers.some((header:unknown)=>{
      if (!header || typeof header!=='object') return false;
      const entry=header as Record<string,unknown>;
      return typeof entry.name==='string'&&entry.name.toLowerCase()==='content-disposition'
        &&typeof entry.value==='string'&&/^\s*attachment(?:\s*;|\s*$)/i.test(entry.value);
    })) return null;
    if (part.mimeType==='text/plain') {
      const body=part.body as Record<string,unknown>|undefined;
      if (!body||body.attachmentId!==undefined||typeof body.data!=='string'||body.data.length>140000
        ||!/^[A-Za-z0-9_-]*={0,2}$/.test(body.data)) return null;
      const raw=atob(body.data.replace(/-/g,'+').replace(/_/g,'/'));
      if (raw.length>100000) throw new TypeError('Gmail body exceeds the selected read limit');
      return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
    }
    if (typeof part.mimeType!=='string'||!part.mimeType.startsWith('multipart/')) return null;
    if (!Array.isArray(part.parts)||part.parts.length>100) throw new TypeError('Invalid Gmail MIME children');
    for (const child of part.parts) {
      const text=visit(child,depth+1);
      if (text!==null) return text;
    }
    return null;
  }
  return visit(payload,0);
}
