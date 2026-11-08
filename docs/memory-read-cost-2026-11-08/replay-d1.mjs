// Replays a statement log from tests/memory-read-cost.test.ts against a real D1 database in workerd (Miniflare from site/node_modules):
// seeds the identical rows, runs every logged statement in order, and reports D1's own meta.rows_read / rows_written per scenario.
// Usage (from site/): node ../docs/memory-read-cost-2026-11-08/replay-d1.mjs <log.json> [report.txt]
import {Miniflare} from '/home/ubuntu/repos/Oron-diag/site/node_modules/miniflare/dist/src/index.js';
import {readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
const [,,logPath,outPath]=process.argv;const input=JSON.parse(readFileSync(logPath,'utf8'));
const migrations=readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync('drizzle/'+f,'utf8')).join('\n').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
mkdirSync('.d1replay',{recursive:true});
writeFileSync('.d1replay/worker.mjs',`export default{async fetch(req,env){const body=await req.json();const out=[];
 if(body.exec)for(const sql of body.exec)await env.DB.exec(sql.replace(/\\n/g,' '));
 if(body.seed){for(let i=0;i<body.seed.records.length;i+=40)await env.DB.batch(body.seed.records.slice(i,i+40).map(r=>env.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(r.id,r.owner,r.kind,r.data,r.created_at,r.updated_at)));
  await env.DB.batch(body.seed.keys.map(k=>env.DB.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(k.key,k.value,k.updated_at)));}
 if(body.statements)for(const s of body.statements){const stmt=env.DB.prepare(s.sql).bind(...s.values);let meta;try{meta=(/^\\s*(SELECT|WITH)/i.test(s.sql)?await stmt.all():await stmt.run()).meta;}catch(e){meta={error:String(e.message).slice(0,120)};}out.push({scenario:s.scenario,rows_read:meta.rows_read??null,rows_written:meta.rows_written??null,duration:meta.duration??null,error:meta.error});}
 return Response.json(out);}}`);
const mf=new Miniflare({scriptPath:'.d1replay/worker.mjs',modules:true,compatibilityDate:'2025-10-01',d1Databases:{DB:'memory-cost-replay'}});
const call=async body=>{const r=await mf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify(body)});if(!r.ok)throw new Error(await r.text());return r.json();};
await call({exec:migrations});await call({seed:input.seed});
const results=[];for(let i=0;i<input.log.length;i+=25)results.push(...await call({statements:input.log.slice(i,i+25).map(r=>({scenario:r.scenario,sql:r.sql,values:r.values}))}));
await mf.dispose();rmSync('.d1replay',{recursive:true,force:true});
const lines=[`Measured on real D1 (workerd via Miniflare, local database): rows_read/rows_written from D1 meta per statement. Fixture scale ${input.scale}: ${JSON.stringify(input.counts)}`];
for(const scenario of [...new Set(results.map(r=>r.scenario))]){
 const rows=results.map((r,i)=>({...r,sql:input.log[i].sql,estimate:input.log[i].estimate})).filter(r=>r.scenario===scenario);
 const sum=k=>rows.reduce((s,r)=>s+(r[k]||0),0);
 lines.push(`=== ${scenario}: ${rows.length} statements, rows_read ${sum('rows_read')}, rows_written ${sum('rows_written')}, D1 duration ${sum('duration').toFixed(1)} ms (plan estimate was ${sum('estimate')})`);
 for(const r of rows.sort((a,b)=>(b.rows_read||0)-(a.rows_read||0)).slice(0,6))lines.push(`  ${String(r.rows_read).padStart(8)} read ${String(r.rows_written).padStart(6)} written  ${r.sql.replace(/\s+/g,' ').slice(0,150)}${r.error?'  ERROR '+r.error:''}`);
}
const text=lines.join('\n');console.log(text);if(outPath)writeFileSync(outPath,text+'\n');
