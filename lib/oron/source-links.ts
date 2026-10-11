/** Stable owner-protected citation URLs for captures without a public document link. */
export function sourceCitationUrl(source: {id:string;url?:string},origin?:string) {
 if(source.url){try{const url=new URL(source.url);if(url.protocol==='https:'&&!url.username&&!url.password)return url.href;}catch{}}
 if(!origin)return null;
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.username||url.password)return null;
 return new URL('/source/'+encodeURIComponent(source.id),url).href;
}
