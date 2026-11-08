# Real D1 in workerd: probe of the diagnostic wrapper (not a fake binding)

Re-run unchanged on the merged head 2505a77aa0e0c50414b5ee4e3fb25b0b90dae397 (v192 snapshot merged); the output below is from that run.

Run on this VM on 2026-11-08 with Miniflare/workerd from site/node_modules (wrangler 4.92.0 toolchain), compatibility date 2025-10-01, nodejs_compat, a local D1 database, no Cloudflare credentials. The worker bundles the branch's real `lib/oron/d1-diagnostic.ts` (esbuild, `cloudflare:workers` external) and exercises the wrapper against the actual D1 binding.

Observed with flag + valid deadline: the wrapper is a different object from the binding and stable; `instanceof` the binding's constructor passes; `run`/`all` carry `rows_read`/`rows_written`/`changes`/`duration`; `first` (column and row), `raw` and `raw({columnNames:true})` return D1's values; `batch` with wrapped statements and with a mix of raw and wrapped statements succeeds with per-statement meta; a failing statement rethrows D1's own `Error` (`D1_ERROR: no such table ...`); results equal the raw binding's; `dump`/`withSession` remain reachable; the tick line and snapshot classify into allowlisted families with 4 metaless first/raw calls and 1 unlisted raw batch statement. With the flag alone (no deadline): nothing recorded, no line.

Gaps that remain: this is workerd locally, not the production D1 service (network path, Insights, served-region fields, overload errors not exercised); `withSession` sessions were not exercised; the probe is a one-off script, not a committed test.

## worker.ts
```ts
import { wrapD1, snapshotD1Diagnostic, maybeLogD1Delta, d1DiagnosticActive } from '/home/ubuntu/repos/Oron-diag/site/lib/oron/d1-diagnostic.ts';
import { env as workerEnv } from 'cloudflare:workers';
export default {
 async fetch(_req:Request, env:{DB:D1Database}){
  const out:Record<string,unknown>={};
  const raw=env.DB;
  await raw.exec("CREATE TABLE IF NOT EXISTS keys (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER); CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, owner TEXT, kind TEXT, data TEXT, updated_at INTEGER);");
  await raw.prepare('DELETE FROM keys').run();await raw.prepare('DELETE FROM records').run();
  out.active=d1DiagnosticActive(workerEnv as never);
  const d=wrapD1(raw);
  out.proxyIsNotRaw=d!==raw;out.sameProxyTwice=wrapD1(raw)===d;
  out.brand=Object.prototype.toString.call(d);out.instanceofRawCtor=(()=>{try{return d instanceof (raw as object).constructor;}catch(e){return String(e);}})();
  const ins=await d.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('k1','v1',1).run();
  out.runMeta={changes:ins.meta.changes,rows_written:ins.meta.rows_written,rows_read:ins.meta.rows_read,hasDuration:typeof ins.meta.duration};
  const all=await d.prepare('SELECT * FROM keys WHERE key=?').bind('k1').all();
  out.all={count:all.results.length,rows_read:all.meta.rows_read,success:all.success};
  out.first=await d.prepare('SELECT value FROM keys WHERE key=?').bind('k1').first('value');
  out.firstRow=await d.prepare('SELECT * FROM keys WHERE key=?').bind('k1').first();
  out.raw=await d.prepare('SELECT key,value FROM keys').raw();
  out.rawCols=await d.prepare('SELECT key,value FROM keys').raw({columnNames:true});
  // batch with wrapped statements (branding check) and with raw statements mixed in
  try{const b=await d.batch([d.prepare('INSERT INTO records (id,owner,kind,data,updated_at) VALUES (?,?,?,?,?)').bind('r1','o','job','{}',1),d.prepare("SELECT * FROM records WHERE owner=? AND kind='job'").bind('o')]);out.batch={len:b.length,metas:b.map(r=>[r.meta.rows_read,r.meta.rows_written,r.meta.changes]),results:b[1].results.length};}catch(e){out.batchError=String(e);}
  try{const b2=await d.batch([raw.prepare('SELECT 1 AS one'),d.prepare('SELECT 2 AS two')]);out.batchMixed=b2.map(r=>r.results);}catch(e){out.batchMixedError=String(e);}
  // error passthrough
  try{await d.prepare('SELECT * FROM no_such_table').all();out.error='no error?';}catch(e){out.error={name:(e as Error).name,message:String((e as Error).message).slice(0,80),isError:e instanceof Error};}
  // raw vs wrapped result equality
  const rawAll=await raw.prepare('SELECT * FROM keys WHERE key=?').bind('k1').all();out.sameResults=JSON.stringify(rawAll.results)===JSON.stringify(all.results);
  out.dumpType=typeof (d as unknown as {dump?:unknown}).dump;out.withSession=typeof (d as unknown as {withSession?:unknown}).withSession;
  const lines:string[]=[];out.logged=maybeLogD1Delta('scheduler-tick',0,l=>{lines.push(l);});out.line=lines[0]?JSON.parse(lines[0]):null;
  out.snapshot=snapshotD1Diagnostic(true);
  return new Response(JSON.stringify(out,null,1));
 }
};
```
## run.mjs
```js
import { Miniflare } from '/home/ubuntu/repos/Oron-diag/site/node_modules/miniflare/dist/src/index.js';
const until=new Date(Date.now()+3600_000).toISOString();
for(const bindings of [{D1_QUERY_DIAGNOSTIC:'on',D1_QUERY_DIAGNOSTIC_UNTIL:until},{D1_QUERY_DIAGNOSTIC:'on'}]){
 const mf=new Miniflare({scriptPath:'.d1probe/worker.mjs',modules:true,compatibilityDate:'2025-10-01',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'probe-db'},bindings});
 const res=await mf.dispatchFetch('http://localhost/');console.log('BINDINGS',JSON.stringify(bindings),'\n'+await res.text());await mf.dispose();
}
```
## Output (re-run on merged head 2505a77aa0e0c50414b5ee4e3fb25b0b90dae397, node exit 0)
```
BINDINGS {"D1_QUERY_DIAGNOSTIC":"on","D1_QUERY_DIAGNOSTIC_UNTIL":"2026-11-08T14:48:33.588Z"} 
{
 "active": true,
 "proxyIsNotRaw": true,
 "sameProxyTwice": true,
 "brand": "[object Object]",
 "instanceofRawCtor": true,
 "runMeta": {
  "changes": 1,
  "rows_written": 2,
  "rows_read": 0,
  "hasDuration": "number"
 },
 "all": {
  "count": 1,
  "rows_read": 1,
  "success": true
 },
 "first": "v1",
 "firstRow": {
  "key": "k1",
  "value": "v1",
  "updated_at": 1
 },
 "raw": [
  [
   "k1",
   "v1"
  ]
 ],
 "rawCols": [
  [
   "key",
   "value"
  ],
  [
   "k1",
   "v1"
  ]
 ],
 "batch": {
  "len": 2,
  "metas": [
   [
    0,
    2,
    1
   ],
   [
    1,
    0,
    0
   ]
  ],
  "results": 1
 },
 "batchMixed": [
  [
   {
    "one": 1
   }
  ],
  [
   {
    "two": 2
   }
  ]
 ],
 "error": {
  "name": "Error",
  "message": "D1_ERROR: no such table: no_such_table: SQLITE_ERROR",
  "isError": true
 },
 "sameResults": true,
 "dumpType": "function",
 "withSession": "function",
 "logged": true,
 "line": {
  "source": "scheduler-tick",
  "isolateId": "d2v7glaa",
  "scope": "isolate-delta",
  "totals": {
   "calls": 11,
   "rowsRead": 2,
   "rowsWritten": 4,
   "durationMs": 5
  },
  "unmeasured": {
   "metalessCalls": 4,
   "unlistedBatchStatements": 1,
   "overflow": 0,
   "otherIsolates": "unknown",
   "otherConsumers": "unknown"
  },
  "top": [
   {
    "key": "SELECT:keys:key-eq:-",
    "verb": "SELECT",
    "table": "keys",
    "kind": null,
    "count": 3,
    "errors": 0,
    "metaless": 2,
    "rowsRead": 1,
    "rowsWritten": 0,
    "durationMs": 2
   },
   {
    "key": "SELECT:records:owner-kind:job",
    "verb": "SELECT",
    "table": "records",
    "kind": "job",
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 1,
    "rowsWritten": 0,
    "durationMs": 0
   },
   {
    "key": "SELECT:keys:unknown:-",
    "verb": "SELECT",
    "table": "keys",
    "kind": null,
    "count": 2,
    "errors": 0,
    "metaless": 2,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 2
   },
   {
    "key": "SELECT:unknown:unknown:-",
    "verb": "SELECT",
    "table": "unknown",
    "kind": null,
    "count": 2,
    "errors": 1,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 1
   },
   {
    "key": "INSERT:keys:unknown:-",
    "verb": "INSERT",
    "table": "keys",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 2,
    "durationMs": 0
   },
   {
    "key": "INSERT:records:unknown:-",
    "verb": "INSERT",
    "table": "records",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 2,
    "durationMs": 0
   },
   {
    "key": "unlisted-batch",
    "verb": "unknown",
    "table": "unknown",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 0
   }
  ],
  "windowMs": 14,
  "overlaps": {
   "otherSource": "possible",
   "ownerView": "possible",
   "concurrentRequests": "included"
  },
  "globalTotal": false
 },
 "snapshot": {
  "enabled": true,
  "scope": "this-isolate",
  "isolateId": "d2v7glaa",
  "since": 1794145713702,
  "overflow": 0,
  "totals": {
   "calls": 11,
   "rowsRead": 2,
   "rowsWritten": 4,
   "durationMs": 5
  },
  "unmeasured": {
   "metalessCalls": 4,
   "unlistedBatchStatements": 1,
   "otherIsolates": "unknown",
   "otherConsumers": "unknown"
  },
  "families": [
   {
    "key": "SELECT:keys:key-eq:-",
    "verb": "SELECT",
    "table": "keys",
    "structure": "key-eq",
    "kind": null,
    "count": 3,
    "errors": 0,
    "metaless": 2,
    "rowsRead": 1,
    "rowsWritten": 0,
    "durationMs": 2,
    "maxRowsRead": 1,
    "maxDurationMs": 1
   },
   {
    "key": "SELECT:records:owner-kind:job",
    "verb": "SELECT",
    "table": "records",
    "structure": "owner-kind",
    "kind": "job",
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 1,
    "rowsWritten": 0,
    "durationMs": 0,
    "maxRowsRead": 1,
    "maxDurationMs": 0
   },
   {
    "key": "SELECT:keys:unknown:-",
    "verb": "SELECT",
    "table": "keys",
    "structure": "unknown",
    "kind": null,
    "count": 2,
    "errors": 0,
    "metaless": 2,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 2,
    "maxRowsRead": 0,
    "maxDurationMs": 1
   },
   {
    "key": "SELECT:unknown:unknown:-",
    "verb": "SELECT",
    "table": "unknown",
    "structure": "unknown",
    "kind": null,
    "count": 2,
    "errors": 1,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 1,
    "maxRowsRead": 0,
    "maxDurationMs": 1
   },
   {
    "key": "INSERT:keys:unknown:-",
    "verb": "INSERT",
    "table": "keys",
    "structure": "unknown",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 2,
    "durationMs": 0,
    "maxRowsRead": 0,
    "maxDurationMs": 0
   },
   {
    "key": "INSERT:records:unknown:-",
    "verb": "INSERT",
    "table": "records",
    "structure": "unknown",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 2,
    "durationMs": 0,
    "maxRowsRead": 0,
    "maxDurationMs": 0
   },
   {
    "key": "unlisted-batch",
    "verb": "unknown",
    "table": "unknown",
    "structure": "unknown",
    "kind": null,
    "count": 1,
    "errors": 0,
    "metaless": 0,
    "rowsRead": 0,
    "rowsWritten": 0,
    "durationMs": 0,
    "maxRowsRead": 0,
    "maxDurationMs": 0
   }
  ]
 }
}
BINDINGS {"D1_QUERY_DIAGNOSTIC":"on"} 
{
 "active": false,
 "proxyIsNotRaw": true,
 "sameProxyTwice": true,
 "brand": "[object Object]",
 "instanceofRawCtor": true,
 "runMeta": {
  "changes": 1,
  "rows_written": 2,
  "rows_read": 0,
  "hasDuration": "number"
 },
 "all": {
  "count": 1,
  "rows_read": 1,
  "success": true
 },
 "first": "v1",
 "firstRow": {
  "key": "k1",
  "value": "v1",
  "updated_at": 1
 },
 "raw": [
  [
   "k1",
   "v1"
  ]
 ],
 "rawCols": [
  [
   "key",
   "value"
  ],
  [
   "k1",
   "v1"
  ]
 ],
 "batch": {
  "len": 2,
  "metas": [
   [
    0,
    2,
    1
   ],
   [
    1,
    0,
    0
   ]
  ],
  "results": 1
 },
 "batchMixed": [
  [
   {
    "one": 1
   }
  ],
  [
   {
    "two": 2
   }
  ]
 ],
 "error": {
  "name": "Error",
  "message": "D1_ERROR: no such table: no_such_table: SQLITE_ERROR",
  "isError": true
 },
 "sameResults": true,
 "dumpType": "function",
 "withSession": "function",
 "logged": false,
 "line": null,
 "snapshot": {
  "enabled": true,
  "scope": "this-isolate",
  "isolateId": "4lznaiuq",
  "since": null,
  "overflow": 0,
  "totals": {
   "calls": 0,
   "rowsRead": 0,
   "rowsWritten": 0,
   "durationMs": 0
  },
  "unmeasured": {
   "metalessCalls": 0,
   "unlistedBatchStatements": 0,
   "otherIsolates": "unknown",
   "otherConsumers": "unknown"
  },
  "families": []
 }
}
```
