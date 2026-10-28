import {isPrivateHost} from './mcp-remote';

export function safeVenueUrl(value:unknown):string|null{
 try{
  const url=new URL(String(value));
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hostname.endsWith('.')||isPrivateHost(url.hostname)||url.hostname.includes(':')||/^\d+(?:\.\d+){3}$/.test(url.hostname))return null;
  let components=url.pathname+url.search;
  for(let depth=0;depth<4;depth++){
   if(/[\u0000-\u0020\u007f]|(?:^|[/?&=._-])(?:token|sig|auth|oauth|api[_-]?key|password|login|unsubscribe|checkout|payment|session|credential|secret)(?:[/?&=._-]|$)/i.test(components))return null;
   const decoded=decodeURIComponent(components);
   if(decoded===components){url.hash='';return url.href;}
   components=decoded;
  }
  return null;
 }catch{return null;}
}
