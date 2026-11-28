/** node scripts/test-restaurant-provider.mjs (Docker, curl and unzip). Uses only disposable fixture data. */
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const scratch=await mkdtemp(join(tmpdir(),'oron-table-'));
const name='oron-table-'+randomUUID(), app=name+'-app', db=name+'-db';
const password=randomBytes(32).toString('hex'), token=randomBytes(32).toString('hex');
const release='https://github.com/tastyigniter/TastyIgniter/releases/download/v4.6.0/tastyigniter-4.6.0.zip';
const mysql='mysql:8.0@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b';
// This image supplies the PHP CLI/extensions. Only the verified TastyIgniter application is bootstrapped.
const php='alextselegidis/easyappointments:1.6.1@sha256:6d3a927dc16db11827018bcbc708e6ee7d4be7f577e5d0967e90a1b08b71e2e0';
const created=[];
function run(program,args,{input,env,inherit=false}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{cwd,env:{...process.env,...env},stdio:inherit?'inherit':['pipe','pipe','pipe']});
    const out=[],err=[];
    if(!inherit){child.stdout.on('data',chunk=>out.push(chunk));child.stderr.on('data',chunk=>err.push(chunk));child.stdin.on('error',()=>{});child.stdin.end(input);}
    child.on('error',reject);
    child.on('close',code=>{
      if(code===0) return resolve(Buffer.concat(out).toString());
      const lines=Buffer.concat([...err,...out]).toString().split('\n').filter(line=>!/password|secret|username|email|token|key=/i.test(line));
      reject(new Error(program+' '+args.slice(0,2).join(' ')+' exited '+code+' '+lines.join('\n').replaceAll(password,'[redacted]').replaceAll(token,'[redacted]').slice(-800)));
    });
  });
}
const docker=(args,options)=>run('docker',args,options);
const native=input=>docker(['exec','-i',app,'php','/tmp/table.php'],{input:JSON.stringify(input)});
let server;
try {
  const zip=process.env.ORON_TASTYIGNITER_RELEASE_ZIP || join(scratch,'release.zip');
  if(!process.env.ORON_TASTYIGNITER_RELEASE_ZIP) await run('curl',['--fail','--location','--max-time','120','--silent','--show-error',release,'--output',zip]);
  assert.equal(createHash('sha256').update(await readFile(zip)).digest('hex'),'0aa2b82ca446bdb212e6105604fb6510e36a84704644d80d75b99d6b78829564');
  await run('unzip',['-q',zip,'-d',scratch]);
  await docker(['network','create','--internal',name]); created.push(['network','rm',name]);
  await docker(['run','--rm','-d','--name',db,'--network',name,'--network-alias','restaurant-db','--tmpfs','/var/lib/mysql','-e','MYSQL_ROOT_PASSWORD','-e','MYSQL_DATABASE=tasty',mysql],{env:{MYSQL_ROOT_PASSWORD:password}});
  created.push(['stop',db]);
  const sql=query=>docker(['exec',db,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -h 127.0.0.1 -uroot -N -B tasty -e "$1"','mysql',query]);
  let ready=false;
  for(let i=0;i<90;i++){try{await sql('SELECT 1');ready=true;break;}catch{await wait(1000);}}
  assert.ok(ready,'MySQL startup');
  await docker(['run','--rm','-d','--name',app,'--network',name,'-v',join(scratch,'tastyigniter-4.6.0')+':/fixture','-w','/fixture',
    '-e','APP_ENV=local','-e','APP_KEY','-e','DB_HOST=restaurant-db','-e','DB_DATABASE=tasty','-e','DB_USERNAME=root','-e','DB_PASSWORD',
    '-e','MAIL_MAILER=array','-e','MAIL_FROM_ADDRESS=fixture@example.invalid','-e','QUEUE_CONNECTION=sync','--entrypoint','sleep',php,'infinity'],{env:{DB_PASSWORD:password,APP_KEY:'base64:'+randomBytes(32).toString('base64')}});
  created.push(['stop',app]);
  await docker(['exec',app,'sh','-c','umask 077 && cp .env.example .env && php artisan igniter:install --no-interaction']);
  await docker(['cp',join(cwd,'tests/fixtures/tastyigniter-table.php'),app+':/tmp/table.php']);
  assert.deepEqual(JSON.parse(await native({op:'seed'})),{seeded:true});
  const writes=[];
  server=createServer(async(req,res)=>{
    try {
      if(req.method!=='POST'||req.url!=='/table'||req.headers.authorization!=='Bearer '+token){res.writeHead(403).end();return;}
      const parts=[];let size=0;
      for await(const part of req){size+=part.length;if(size>2048){res.writeHead(413).end();return;}parts.push(part);}
      const msg=JSON.parse(Buffer.concat(parts).toString());
      if(!['quote','book','read'].includes(msg.op)){res.writeHead(400).end();return;}
      if(msg.op==='book')writes.push({key:msg.key,date:msg.date,slot:msg.slot,party:msg.party});
      res.writeHead(200,{'content-type':'application/json'}).end(await native(msg));
    }catch{if(!res.headersSent)res.writeHead(502);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin='http://127.0.0.1:'+server.address().port;
  await run(process.execPath,['--experimental-loader','./tests/node-loader.mjs','--test','--test-name-pattern=reviewed TastyIgniter sandbox','tests/jobs.test.ts'],{
    inherit:true, env:{ORON_RESTAURANT_FIXTURE:JSON.stringify({origin,token})}});
  assert.deepEqual(writes.map(w=>w.slot),['18:00','20:00','21:00']);
  assert.equal(new Set(writes.map(w=>w.key)).size,writes.length);
  // Independently verify provider DB rows, native confirmed status and table assignment without our bridge.
  const tables=(await sql('SHOW TABLES')).trim().split('\n');
  const table=suffix=>{const match=tables.filter(t=>t===suffix||t.endsWith('_'+suffix));assert.equal(match.length,1,suffix);return match[0];};
  for(const expected of writes){
    const {key}=expected;
    assert.match(key,/^dining:[0-9a-f]{64}$/);
    const records=await sql("SELECT r.reservation_id,r.guest_num,s.status_name,COUNT(DISTINCT d.id),r.reserve_date,r.reserve_time FROM "+table('reservations')+" r JOIN "+table('statuses')+" s ON s.status_id=r.status_id JOIN "+table('reservation_tables')+" t ON t.reservation_id=r.reservation_id JOIN "+table('dining_tables')+" d ON d.id=t.dining_table_id WHERE r.comment='"+key+"' GROUP BY r.reservation_id,r.guest_num,s.status_name,r.reserve_date,r.reserve_time");
    assert.equal(Number((await sql("SELECT COUNT(*) FROM "+table('reservations')+" WHERE comment='"+key+"'")).trim()),1);
    const rows=records.trim().split('\n');assert.equal(rows.length,1);
    const [id,party,status,count,date,time]=rows[0].split('\t');
    assert.ok(Number(id)>0 && Number(count)>0);assert.equal(status,'Confirmed');assert.equal(Number(party),expected.party);
    assert.equal(date,expected.date);assert.equal(time,expected.slot+':00');
    console.log('MySQL verified TI-'+id+', '+date+' '+time+' UTC, party '+party+', confirmed, assigned tables '+count+'.');
  }
  if(process.argv.includes('--serve')){
    const binding=join(scratch,'restaurant-sandbox.json');
    await writeFile(binding,JSON.stringify({origin,token}),{mode:0o600,flag:'wx'});
    console.log('The verified restaurant is open on loopback. Set the local Oron RESTAURANT_SANDBOX binding to the contents of '+binding+'.');
    console.log('Ask the local owner chat to book a test table for 2 on a date 3–7 days from today at 18:00 UTC. Press Ctrl+C to close the fixture.');
    await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
  }
} finally {
  if(server)await new Promise(resolve=>server.close(resolve));
  for(const args of created.reverse()) await docker(args).catch(e=>console.error(e.message));
  await rm(scratch,{recursive:true,force:true});
}
