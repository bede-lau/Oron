import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {browserApi,BROWSER_FIXTURE_HTML} from '../lib/oron/browser-api.ts';
import {BrowserFormError} from '../lib/oron/browser-forms.ts';

/** Disposable synthetic owner and D1 fixture. No production auth bypass is shipped. */
export async function createBrowserFixtureServer(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 const prepare=(sql,values=[])=>({bind:(...v)=>prepare(sql,v),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 const database={prepare,batch:async statements=>{sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const stats={submissions:0,requests:[]};let origin,api;
 const server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,origin);stats.requests.push({method:req.method,path:url.pathname});
   let response;
   if(url.pathname==='/browser-fixture'||url.pathname==='/external-form'){
    let html=BROWSER_FIXTURE_HTML;
    if(url.searchParams.has('autosubmit'))html=html.replace('</body>','<script>document.querySelector("input").addEventListener("input",()=>{window.fixtureAutoSubmitAttempts=(window.fixtureAutoSubmitAttempts||0)+1;document.querySelector("form").submit();});</script></body>');
    response=new Response(html,{headers:{'content-type':'text/html'}});
   }else if(url.pathname==='/browser')response=new Response('<!doctype html><title>Oron fixture relay</title><h1>Disposable Oron owner relay</h1>',{headers:{'content-type':'text/html'}});
   else{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const request=new Request(url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
    const [,prefix,kind,action]=url.pathname.split('/');
    if(prefix!=='api'||kind!=='browser')throw new BrowserFormError(404,'Not found');
    const segments=url.pathname.split('/').filter(Boolean);
    if(segments[2]==='fixture-submit'){response=await api.fixtureSubmit('owner',request);stats.submissions++;}
    else if(segments[2]==='device')response=Response.json(await api.deviceRequest('owner',request,segments[3]||''));
    else{if(req.headers['x-fixture-owner']!=='owner')throw new BrowserFormError(401,'Fixture owner authorization required');response=Response.json(await api.ownerRequest('owner',request,action||'state'));}
   }
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch(e){res.writeHead(e.status||500,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message}));}
 });
 server.on('upgrade',(request,socket)=>{stats.requests.push({method:request.method,path:new URL(request.url,origin).pathname});socket.destroy();});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;api=browserApi(database,origin);
 return {origin,api,database,sqlite,stats,server,close:async()=>{await new Promise(resolve=>server.close(resolve));sqlite.close();}};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const fixture=await createBrowserFixtureServer();process.stdout.write(JSON.stringify({origin:fixture.origin})+'\n');
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await fixture.close();process.exit(0);});
}
