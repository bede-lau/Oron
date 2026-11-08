import {Miniflare} from '/home/ubuntu/repos/Oron-diag/site/node_modules/miniflare/dist/src/index.js';
import {readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
const input=JSON.parse(readFileSync(process.argv[2],'utf8'));
const migrations=[...readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort().map(f=>readFileSync('drizzle/'+f,'utf8')).join('\n').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean),...(process.env.NO_CONV_INDEX?['DROP INDEX records_owner_message_conversation_created']:[])];
mkdirSync('.d1bench',{recursive:true});
writeFileSync('.d1bench/worker.mjs',`export default{async fetch(req,env){const body=await req.json();const out=[];
 if(body.exec)for(const sql of body.exec)await env.DB.exec(sql.replace(/\\n/g,' '));
 if(body.seed){for(let i=0;i<body.seed.records.length;i+=40)await env.DB.batch(body.seed.records.slice(i,i+40).map(r=>env.DB.prepare('INSERT INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(r.id,r.owner,r.kind,r.data,r.created_at,r.updated_at)));await env.DB.batch(body.seed.keys.map(k=>env.DB.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(k.key,k.value,k.updated_at)));}
 if(body.statements)for(const s of body.statements){const stmt=env.DB.prepare(s.sql).bind(...s.values);try{const r=/^\\s*(SELECT|WITH)/i.test(s.sql)?await stmt.all():await stmt.run();out.push({name:s.name,rows_read:r.meta.rows_read,rows_written:r.meta.rows_written,duration:r.meta.duration,result:r.results?.[0]??null,changes:r.meta.changes});}catch(e){out.push({name:s.name,error:String(e.message).slice(0,160)});}}
 return Response.json(out);}}`);
const mf=new Miniflare({scriptPath:'.d1bench/worker.mjs',modules:true,compatibilityDate:'2025-10-01',d1Databases:{DB:'bench'}});
const call=async body=>{const r=await mf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify(body)});if(!r.ok)throw new Error(await r.text());return r.json();};
await call({exec:migrations});await call({seed:input.seed});
const SYN="COALESCE(json_extract(r.data,'$.syntheticQa'),0)<>1";
const msgCand=`r.kind='message' AND json_extract(r.data,'$.role')='user' AND COALESCE(json_extract(r.data,'$.generatedPrompt'),0)<>1 AND COALESCE(json_extract(r.data,'$.memoryPendingDelivery'),0)<>1 AND json_type(r.data,'$.content')='text' AND json_extract(r.data,'$.content') NOT LIKE '/%' AND json_extract(r.data,'$.content')<>'Give me my morning brief from my saved sources: priorities, useful updates and outstanding decisions.' AND ${SYN}`;
const docCand=`r.kind='source-document' AND ((json_extract(r.data,'$.ownerAuthored')=1 AND json_extract(r.data,'$.provider')='gmail') OR json_extract(r.data,'$.provider') IN ('notion','drive')) AND ${SYN} AND NOT EXISTS (SELECT 1 FROM records ps WHERE ps.owner=r.owner AND ps.kind='source' AND ps.id=json_extract(r.data,'$.sourceId') AND json_extract(ps.data,'$.syntheticQa')=1)`;
const notExists="NOT EXISTS (SELECT 1 FROM records j WHERE j.owner=r.owner AND j.kind='memory-learning-job' AND json_extract(j.data,'$.anchorId')=r.id AND json_extract(j.data,'$.anchorKind')=r.kind)";
const notIn=k=>`r.id NOT IN (SELECT json_extract(j.data,'$.anchorId') FROM records j WHERE j.owner=? AND j.kind='memory-learning-job' AND json_extract(j.data,'$.anchorKind')='${k}' AND json_extract(j.data,'$.anchorId') IS NOT NULL)`;
const recount=inner=>`UPDATE records SET data=json_set(data,'$.messageCount',(SELECT COUNT(*) FROM records m WHERE m.owner=records.owner AND m.kind='message' AND m.data ->> '$.conversationId'=${inner})) WHERE owner=? AND kind='conversation'`;
const grouped="UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT n FROM (SELECT m.data ->> '$.conversationId' AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid) g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'";
const cte="WITH g AS MATERIALIZED (SELECT m.data ->> '$.conversationId' AS cid,COUNT(*) AS n FROM records m WHERE m.owner=? AND m.kind='message' GROUP BY cid) UPDATE records SET data=json_set(data,'$.messageCount',COALESCE((SELECT n FROM g WHERE g.cid=records.id),0)) WHERE owner=? AND kind='conversation'";
const affected=JSON.stringify(['c1','c2','c3','c4','c5','c6','c7','c8']);
const statements=[
 {name:'setup: empty conversation cEmpty with stale count 7',sql:"INSERT INTO records VALUES('cEmpty','owner','conversation','{\"messageCount\":7}',1,1)",values:[]},
 {name:'setup: PRAGMA index_list(records)',sql:"SELECT name FROM pragma_index_list('records')",values:[]},
 {name:'pending count: current (correlated NOT EXISTS)',sql:`SELECT count(*) AS count FROM records r WHERE r.owner=? AND ((${msgCand}) OR (${docCand})) AND ${notExists}`,values:['owner']},
 {name:'pending count: per-kind NOT IN lists',sql:`SELECT count(*) AS count FROM records r WHERE r.owner=? AND ((${msgCand} AND ${notIn('message')}) OR (${docCand} AND ${notIn('source-document')}))`,values:['owner','owner','owner']},
 {name:'pending count: kind IN bound + per-kind NOT IN lists',sql:`SELECT count(*) AS count FROM records r WHERE r.owner=? AND r.kind IN ('message','source-document') AND ((${msgCand} AND ${notIn('message')}) OR (${docCand} AND ${notIn('source-document')}))`,values:['owner','owner','owner']},
 {name:'backfill select: current (NOT EXISTS, ORDER BY created_at DESC LIMIT 4)',sql:`SELECT r.id,r.kind FROM records r WHERE r.owner=? AND ((${msgCand}) OR (${docCand})) AND ${notExists} ORDER BY r.created_at DESC LIMIT ?`,values:['owner',4]},
 {name:'backfill select: per-kind NOT IN lists',sql:`SELECT r.id,r.kind FROM records r WHERE r.owner=? AND ((${msgCand} AND ${notIn('message')}) OR (${docCand} AND ${notIn('source-document')})) ORDER BY r.created_at DESC LIMIT ?`,values:['owner','owner','owner',4]},
 {name:'recount: current whole-owner (records.id)',sql:recount('records.id'),values:['owner']},
 {name:"recount: whole-owner, index-usable inner (records.id||'')",sql:recount("records.id||''"),values:['owner']},
 {name:'recount: bounded to 8 affected conversations, inner records.id',sql:recount('records.id')+' AND id IN (SELECT value FROM json_each(?))',values:['owner',affected]},
 {name:"recount: bounded to 8 affected, inner records.id||''",sql:recount("records.id||''")+' AND id IN (SELECT value FROM json_each(?))',values:['owner',affected]},
 {name:'recount: grouped derived table (index-independent)',sql:grouped,values:['owner','owner']},
 {name:'sanity: cEmpty after grouped',sql:"SELECT json_extract(data,'$.messageCount') AS c FROM records WHERE id='cEmpty'",values:[]},
 {name:'recount: CTE MATERIALIZED single pass (index-independent)',sql:cte,values:['owner','owner']},
 {name:'sanity: c1 after CTE',sql:"SELECT json_extract(data,'$.messageCount') AS c FROM records WHERE id='c1'",values:[]},
 {name:'sanity: cEmpty after CTE',sql:"SELECT json_extract(data,'$.messageCount') AS c FROM records WHERE id='cEmpty'",values:[]},
 {name:'sanity: counts equal? current recount result check',sql:"SELECT json_extract(data,'$.messageCount') AS c FROM records WHERE owner=? AND kind='conversation' AND id='c1'",values:['owner']},
 {name:"recount: whole-owner records.id||'' once more (after)",sql:recount("records.id||''"),values:['owner']},
 {name:'sanity: c1 count after index-usable recount',sql:"SELECT json_extract(data,'$.messageCount') AS c FROM records WHERE owner=? AND kind='conversation' AND id='c1'",values:['owner']},
 {name:'reference: true count c1',sql:"SELECT count(*) AS c FROM records WHERE owner=? AND kind='message' AND data ->> '$.conversationId'='c1'",values:['owner']},
];
const out=await call({statements:statements.filter(s=>!/^(pending|backfill)/.test(s.name))});await mf.dispose();rmSync('.d1bench',{recursive:true,force:true});
console.log(`Recount benchmark on real D1 (workerd), conversation index ${process.env.NO_CONV_INDEX?'DROPPED':'present'}, fixture scale ${input.scale}: ${JSON.stringify(input.counts)}`);
for(const r of out)console.log(`${String(r.rows_read??'-').padStart(10)} read ${String(r.rows_written??'-').padStart(6)} written ${String(r.duration??'-').padStart(8)} ms  ${r.name}${r.result?'  -> '+JSON.stringify(r.result):''}${r.error?'  ERROR '+r.error:''}`);
