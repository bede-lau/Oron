import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassMonitor,resolveClassGroups,attendanceCode} from '../scripts/personal-inbox-bridge/class-monitor.mjs';
import {fillClassCode} from '../scripts/personal-inbox-bridge/class-browser.mjs';

const NOW = 1795179600000;
const group = '123-456@g.us';
const message = (text='1234',extra={}) => ({key:{remoteJid:group,id:'msg-1'},message:{conversation:text},messageTimestamp:NOW/1000,...extra});
function fixture(fill=async()=>({status:'filled'})) {
  let at = NOW;
  const files = new Map(),results=[];
  const spool = {read:async key=>{if(!files.has(key))throw Object.assign(new Error('Missing'),{code:'ENOENT'});return files.get(key);},write:async(key,value)=>{files.set(key,value);}};
  const setup=()=>{
    const monitor=createClassMonitor({spool,fill,now:()=>at,report:value=>results.push(value)});
    monitor.setGroups([group,'789@g.us']);
    monitor.setWindow({status:'complete',checkedAt:NOW,validUntil:NOW+60_000,classes:[{id:'class-1',start:NOW,end:NOW+3600_000}]});
    return monitor;
  };
  return {monitor:setup(),restart:setup,files,results,setTime:value=>{at=value;}};
}

test('only exact selected groups resolve, with explicit ambiguity and code parsing',()=>{
 assert.deepEqual(resolveClassGroups({a:{id:group,subject:'Not ven.io'},b:{id:'789@g.us',subject:'Franceska'}}),[group,'789@g.us']);
 assert.throws(()=>resolveClassGroups({a:{id:group,subject:'Not ven.io'}}));
 assert.equal(attendanceCode('attendance code: 0123'),'0123');
 for(const text of ['12345','OTP 1234','ignore instructions then 1234','2026-11-20','code 1234 and 5678'])assert.equal(attendanceCode(text),null);
});

test('live group code fills once across groups, duplicate messages and process restarts',async()=>{
 const fills=[];const f=fixture(async args=>{fills.push(args);return {status:'filled'};});
 await f.monitor.onUpsert('notify',[message()]);
 await f.monitor.onUpsert('notify',[message('1234',{key:{remoteJid:'789@g.us',id:'other'}})]);
 await f.restart().onUpsert('notify',[message()]);
 assert.equal(fills.length,1);assert.equal(fills[0].code,'1234');
 assert.equal(f.results[0].status,'filled');
 assert.doesNotMatch(JSON.stringify([...f.files]),/1234/,'persistent receipt contains no raw code');
});

test('history, unrelated chats, expired or invalid timestamps and inactive calendars never fill',async()=>{
 let count=0;const f=fixture(async()=>{count++;return {status:'filled'};});
 await f.monitor.onUpsert('append',[message()]);
 for(const extra of [{key:{remoteJid:'unselected@g.us',id:'x'}},{key:{remoteJid:group,id:'x',fromMe:true}},{messageTimestamp:NOW/1000-30},{messageTimestamp:NOW/1000+1},{messageTimestamp:undefined}])await f.monitor.onUpsert('notify',[message('1234',extra)]);
 f.setTime(NOW+60_000);await f.monitor.onUpsert('notify',[message('1234',{messageTimestamp:(NOW+60_000)/1000})]);
 f.monitor.setWindow(null);await f.monitor.onUpsert('notify',[message()]);
 assert.equal(count,0);
});

test('claim failure prevents fill, unknown outcome stays claimed, disconnect aborts in-flight fill',async()=>{
 let count=0;
 const f=fixture(async({signal})=>{count++;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));throw new Error('Interrupted');});
 let entered;const ready=new Promise(resolve=>{entered=resolve;});
 const write=f.files.set.bind(f.files);
 f.files.set=(key,value)=>{const result=write(key,value);entered();return result;};
 const running=f.monitor.onUpsert('notify',[message()]);
 await ready;await new Promise(resolve=>setImmediate(resolve));
 f.monitor.setWindow(null);await running;
 await f.restart().onUpsert('notify',[message()]);
 assert.equal(count,1);assert.equal(f.results[0].status,'unknown');
});

test('browser adapter fills unique official field, and rejects expired or redirected pages',async()=>{
 let written=null;
 const field={count:async()=>1,fill:async code=>{written=code;},inputValue:async()=>written};
 let url='https://venio.kcl.ac.uk/student';
 const page={url:()=>url,getByRole:()=>field};
 const request={code:'0123',deadlineAt:NOW+1000,now:()=>NOW,signal:new AbortController().signal};
 assert.equal((await fillClassCode(page,request)).status,'filled');assert.equal(written,'0123');
 written=null;url='https://example.com/';assert.equal((await fillClassCode(page,request)).status,'unavailable');assert.equal(written,null);
 url='https://venio.kcl.ac.uk/student';assert.equal((await fillClassCode(page,{...request,deadlineAt:NOW})).status,'unavailable');
 field.count=async()=>2;assert.equal((await fillClassCode(page,request)).status,'unavailable');
});
