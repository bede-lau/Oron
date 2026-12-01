const RESERVED=new Set(['calendar','discover','event','join','signin','help','privacy','pricing','terms','ticket','user']);

/** Accept only an ordinary event page. Never strip secret invite, join, or ticket data. */
export function lumaSignupTarget(text:string) {
  const addresses=text.match(/https?:\/\/[^\s<>"“”]+/gi)??[];
  if(addresses.length!==1)return null;
  try{
    const url=new URL(addresses[0]!.replace(/[),.!?;]+$/,''));
    if (url.protocol!=='https:'||!['luma.com','lu.ma'].includes(url.hostname)||url.username||url.password||url.port||url.search||url.hash) return null;
    const slug=/^\/([a-z0-9-]{2,100})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase();
    return slug&&!RESERVED.has(slug)?{slug,url:'https://luma.com/'+slug}:null;
  }catch{return null;}
}
