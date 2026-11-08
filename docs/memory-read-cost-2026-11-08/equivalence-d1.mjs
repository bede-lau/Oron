// Runs the adversarial NOT EXISTS vs per-kind NOT IN comparison on a real D1 (workerd via Miniflare) with the production fragments.
// Usage (from site/): node ../docs/memory-read-cost-2026-11-08/equivalence-d1.mjs
import {Miniflare} from '/home/ubuntu/repos/Oron-diag/site/node_modules/miniflare/dist/src/index.js';
import {readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
const src=readFileSync('lib/oron/auto-memory.ts','utf8');
const frag=name=>{const m=new RegExp(`export const ${name}="((?:[^"\\\\]|\\\\.)*)";`).exec(src);if(!m)throw new Error(name+' not found');return JSON.parse('"'+m[1]+'"');};
const NEW=frag('UNQUEUED_ANCHOR_SQL'),OLD=frag('QUEUED_ANCHOR_NOT_EXISTS_SQL');
const migrations=readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync('drizzle/'+f,'utf8')).join('\n').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
const IDS=['m1','m2','123','0123','1.0','1e3','true','null','','  spaced  ','Ünïcödé-ид','it\'s "quoted"','{"id":"m1"}','[1]','m1 ','M1','m-1','00','-0','9007199254740993'];
const jobs=[{anchorId:'m1',anchorKind:'message'},{anchorId:'m1',anchorKind:'message',status:'queued'},{anchorId:'m2'},{anchorKind:'message'},{},{anchorId:null,anchorKind:'message'},{anchorId:'123',anchorKind:null},{anchorId:123,anchorKind:'message'},{anchorId:0,anchorKind:'message'},{anchorId:1.0,anchorKind:'message'},{anchorId:true,anchorKind:'message'},{anchorId:1e3,anchorKind:'message'},{anchorId:'0123',anchorKind:'message'},{anchorId:'00',anchorKind:'message'},{anchorId:'-0',anchorKind:'message'},{anchorId:'9007199254740993',anchorKind:'message'},{anchorId:{id:'m1'},anchorKind:'message'},{anchorId:['m1'],anchorKind:'message'},{anchorId:'{"id":"m1"}',anchorKind:'message'},{anchorId:'doc:m2',anchorKind:'message'},{anchorId:'m2',anchorKind:'source-document'},{anchorId:'doc:123',anchorKind:'source-document'},{anchorId:'Ünïcödé-ид',anchorKind:'message'},{anchorId:'it\'s "quoted"',anchorKind:'message'},{anchorId:'  spaced  ',anchorKind:'message'},{anchorId:'m1 ',anchorKind:'message'},{anchorId:'M1',anchorKind:'message'},{anchorId:'',anchorKind:'message'},{anchorId:'null',anchorKind:'message'},{anchorId:'true',anchorKind:'message'},{anchorId:'m-1',anchorKind:'MESSAGE'},{anchorId:'m-1',anchorKind:'message '},{anchorId:'m-1',anchorKind:7},{anchorId:'m1',anchorKind:'message',status:'failed'},{anchorId:'[1]',anchorKind:'message'}];
let x=12345;const rnd=()=>(x=(x*1103515245+12345)&0x7fffffff)/0x7fffffff;
const values=[...IDS,...IDS.map(id=>'doc:'+id),null,undefined,0,1,123,true,false,'message','source-document','MESSAGE',{a:1},[]];
const rounds=[jobs,[]];for(let r=0;r<40;r++)rounds.push(Array.from({length:Math.floor(rnd()*30)},()=>({anchorId:values[Math.floor(rnd()*values.length)],anchorKind:values[Math.floor(rnd()*values.length)]})));
mkdirSync('.d1eq',{recursive:true});
writeFileSync('.d1eq/worker.mjs',`export default{async fetch(req,env){const b=await req.json();
 if(b.exec)for(const sql of b.exec)await env.DB.exec(sql.replace(/\\n/g,' '));
 if(b.seed){await env.DB.exec('DELETE FROM records');let t=0;const rows=[];for(const id of b.ids){rows.push([id,'owner','message',JSON.stringify({role:'user',content:'c',conversationId:'c1'}),++t,t]);rows.push(['doc:'+id,'owner','source-document',JSON.stringify({sourceId:'s1'}),++t,t]);}
  rows.push(['assistant-1','owner','message',JSON.stringify({role:'assistant'}),++t,t],['other-m2','other','message',JSON.stringify({role:'user'}),++t,t],['other-job','other','memory-learning-job',JSON.stringify({anchorId:'m2',anchorKind:'message'}),++t,t]);
  b.jobs.forEach((j,i)=>rows.push(['job'+i,'owner','memory-learning-job',JSON.stringify({...(j.anchorId===undefined?{}:{anchorId:j.anchorId}),...(j.anchorKind===undefined?{}:{anchorKind:j.anchorKind}),status:j.status??'done'}),++t,t]));
  for(let i=0;i<rows.length;i+=40)await env.DB.batch(rows.slice(i,i+40).map(r=>env.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(...r)));}
 if(b.old){const o=await env.DB.prepare(b.old).bind('owner').all();const n=await env.DB.prepare(b.new).bind('owner','owner','owner').all();return Response.json({old:o.results,new:n.results,oldRead:o.meta.rows_read,newRead:n.meta.rows_read});}
 return Response.json({ok:true});}}`);
const mf=new Miniflare({scriptPath:'.d1eq/worker.mjs',modules:true,compatibilityDate:'2025-10-01',d1Databases:{DB:'eq'}});
const call=async body=>{const r=await mf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify(body)});if(!r.ok)throw new Error(await r.text());return r.json();};
await call({exec:migrations});
const CAND=`r.owner=? AND ((r.kind='message' AND json_extract(r.data,'$.role')='user') OR r.kind='source-document')`;
const oldSql=`SELECT r.id,r.kind FROM records r WHERE ${CAND} AND ${OLD} ORDER BY r.created_at DESC,r.id`,newSql=`SELECT r.id,r.kind FROM records r WHERE ${CAND} AND ${NEW} ORDER BY r.created_at DESC,r.id`;
let ok=0,bad=0;const lines=[];
for(const [i,js] of rounds.entries()){await call({seed:true,ids:IDS,jobs:js});const r=await call({old:oldSql,new:newSql});const same=JSON.stringify(r.old)===JSON.stringify(r.new);same?ok++:bad++;lines.push(`round ${i} (${js.length} jobs): ${same?'identical':'DIFFERENT'} selection of ${r.old.length} rows; rows_read old ${r.oldRead} new ${r.newRead}`);if(!same)lines.push('  old '+JSON.stringify(r.old)+'\n  new '+JSON.stringify(r.new));}
await mf.dispose();rmSync('.d1eq',{recursive:true,force:true});
const text=`Real-D1 (workerd) differential check of UNQUEUED_ANCHOR_SQL vs QUEUED_ANCHOR_NOT_EXISTS_SQL: ${ok} identical, ${bad} different\n`+lines.join('\n');console.log(text);writeFileSync('../docs/memory-read-cost-2026-11-08/equivalence-d1.txt',text+'\n');if(bad)process.exit(1);
