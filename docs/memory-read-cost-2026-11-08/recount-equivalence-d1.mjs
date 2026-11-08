// Real-D1 (workerd) differential check of the messageCount recount forms against the original correlated COUNT, with JSON
// conversationId values of mixed type (number, boolean, string, null, missing, array) and conversation ids that collapse under
// TEXT affinity ('1' vs 1 vs true; '1.0' vs 1.0; '01'). Usage (from site/): node ../docs/memory-read-cost-2026-11-08/recount-equivalence-d1.mjs
import {Miniflare} from '/home/ubuntu/repos/Oron-diag/site/node_modules/miniflare/dist/src/index.js';
import {readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
const migrations=readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync('drizzle/'+f,'utf8')).join('\n').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
const OLD="UPDATE records SET data=json_set(data,'$.messageCount',(SELECT COUNT(*) FROM records m WHERE m.owner=records.owner AND m.kind='message' AND m.data ->> '$.conversationId'=records.id)) WHERE owner=? AND kind='conversation'";
const CTE_RAW="WITH g AS MATERIALIZED (SELECT m.data ->> '$.conversationId' AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid) UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT n FROM g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'";
const CTE_TEXT="WITH g AS MATERIALIZED (SELECT CAST(m.data ->> '$.conversationId' AS TEXT) AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid) UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT n FROM g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'";
const CTE_SUM="WITH g AS MATERIALIZED (SELECT m.data ->> '$.conversationId' AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid) UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT sum(n) FROM g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'";
const CONVERSATIONS=['1','01','1.0','1000.0','1e3','true','0','-0','abc','ABC','','null','[1]','9007199254740993','x y','ünï'];
const MESSAGES=[1,1,'1',true,1.0,'1.0',1000,1e3,'1e3','01',0,-0,false,'0','abc','ABC','',null,undefined,'null',[1],'[1]',{a:1},9007199254740993,'9007199254740993',' 1','1 ','x y','ünï','ÜNÏ',2,'2'];
mkdirSync('.d1rc',{recursive:true});
writeFileSync('.d1rc/worker.mjs',`export default{async fetch(req,env){const b=await req.json();
 if(b.exec)for(const sql of b.exec)await env.DB.exec(sql.replace(/\\n/g,' '));
 if(b.seed){await env.DB.exec('DELETE FROM records');let t=0;const rows=[];for(const c of b.conversations)rows.push([c,'owner','conversation',JSON.stringify({messageCount:99}),++t,t]);
  b.messages.forEach((cid,i)=>rows.push(['m'+i,'owner','message',JSON.stringify({role:'user',...(cid===undefined?{}:{conversationId:cid})}),++t,t]));
  for(let i=0;i<rows.length;i+=40)await env.DB.batch(rows.slice(i,i+40).map(r=>env.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(...r)));}
 if(b.update){const r=await env.DB.prepare(b.update).bind(...b.values).run();const rows=(await env.DB.prepare("SELECT id,json_extract(data,'$.messageCount') AS n FROM records WHERE owner='owner' AND kind='conversation' ORDER BY id").all()).results;return Response.json({rows,read:r.meta.rows_read});}
 return Response.json({ok:true});}}`);
const mf=new Miniflare({scriptPath:'.d1rc/worker.mjs',modules:true,compatibilityDate:'2025-10-01',d1Databases:{DB:'rc'}});
const call=async body=>{const r=await mf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify(body)});if(!r.ok)throw new Error(await r.text());return r.json();};
await call({exec:migrations});
const run=async(name,sql,values)=>{await call({seed:true,conversations:CONVERSATIONS,messages:MESSAGES});const r=await call({update:sql,values});return {name,counts:Object.fromEntries(r.rows.map(x=>[x.id,x.n])),read:r.read};};
const old=await run('original correlated COUNT',OLD,['owner']);
const variants=[await run('CTE grouped by raw value (branch before fix)',CTE_RAW,['owner','owner']),await run('CTE grouped by CAST(... AS TEXT)',CTE_TEXT,['owner','owner']),await run('CTE raw groups, sum of matching groups',CTE_SUM,['owner','owner'])];
await mf.dispose();rmSync('.d1rc',{recursive:true,force:true});
const lines=[`Original counts: ${JSON.stringify(old.counts)} (rows_read ${old.read})`];
for(const v of variants){const diff=Object.keys(old.counts).filter(k=>old.counts[k]!==v.counts[k]).map(k=>`${JSON.stringify(k)}: original ${old.counts[k]} vs ${v.counts[k]}`);lines.push(`${v.name}: ${diff.length?'DIFFERENT -> '+diff.join('; '):'identical to the original'} (rows_read ${v.read})`);}
const text=lines.join('\n');console.log(text);writeFileSync('../docs/memory-read-cost-2026-11-08/recount-equivalence-d1.txt',text+'\n');
