import {createServer} from 'node:http';
import assert from 'node:assert/strict';

// WebKit's intercepted requests can omit file bytes. Use one real loopback
// origin per student and fail on any request that leaves the fixture.
export async function openCapturePage(t,{browser,actor,fixture,errors,entry,script,handle,timeout,init}){
 const context=await browser.newContext({acceptDownloads:true});
 const page=await context.newPage();
 if(init)await page.addInitScript(init);
 if(timeout)page.setDefaultTimeout(timeout);
 page.on('pageerror',error=>errors.push(error.message));
 const server=createServer(async(req,res)=>{
  const {promise:settled,resolve:finish}=Promise.withResolvers();
  try{
   const url=new URL(req.url,origin);
   assert.equal(url.origin,origin);
   if(url.pathname==='/'){
    assert.equal((await fixture.landing(actor)).props.calendarCapture,true);
    res.writeHead(200,{'Content-Type':'text/html'});
    return res.end('<!doctype html><main></main><script type="module" src="'+entry+'"></script>');
   }
   if(url.pathname===entry){
    res.writeHead(200,{'Content-Type':'application/javascript'});
    return res.end(script);
   }
   assert.equal(url.pathname,'/api/student-workspace/calendar-capture');
   assert.equal(req.method,'POST');
   assert.equal(req.headers.origin,origin);
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   const payload=new Response(Buffer.concat(chunks),{headers:req.headers});
   const body=req.headers['content-type']?.startsWith('multipart/form-data')?await payload.formData():await payload.json();
   const result=handle?await handle(body,settled):await fixture.post(actor,body);
   if(result===null)return res.destroy(); // Deliberately lose this acknowledgement.
   res.writeHead(result.status,Object.fromEntries(result.headers));
   res.end(await result.text());
  }catch(error){
   errors.push(error.message);
   res.writeHead(500).end();
  }finally{finish();}
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 t.after(()=>{server.close();server.closeAllConnections();});
 await page.route(url=>url.origin!==origin,route=>{
  errors.push(route.request().url());
  return route.abort();
 });
 await page.goto(origin);
 return page;
}
