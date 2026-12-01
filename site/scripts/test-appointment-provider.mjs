/** Run the normal Oron appointment flow against a disposable, network-isolated Easy!Appointments install. */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const name='oron-appointments-'+randomUUID();
const database=name+'-db', application=name+'-app';
const dbImage='mysql:8.0@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b';
const appImage='alextselegidis/easyappointments:1.6.1@sha256:6d3a927dc16db11827018bcbc708e6ee7d4be7f577e5d0967e90a1b08b71e2e0';
const password=randomBytes(24).toString('hex');
const created=[];
const students=process.argv.includes('--students');
const reschedule=students&&process.argv.includes('--reschedule');
const cancel=students&&process.argv.includes('--cancel');
const preserve=cancel||process.argv.includes('--preserve-fixture');
const containerLifetime=preserve?[]:['--rm'];
const instance=randomUUID(),fixtureBearer='Bearer '+randomBytes(24).toString('hex');
const localAuth='Basic '+Buffer.from('administrator:administrator').toString('base64');
const customerIds=[],appointmentReceipts=new Set();
let cancellationDispatched=false;
function execute(program,args,{input,env,inherit=false}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(program,args,{cwd:root,env:{...process.env,...env},stdio:inherit?'inherit':['pipe','pipe','pipe']});
    const chunks=[], errors=[];
    if(!inherit){child.stdout.on('data',c=>chunks.push(c));child.stderr.on('data',c=>errors.push(c));child.stdin.on('error',()=>{});child.stdin.end(input);}
    child.on('error',reject);
    child.on('close',code=>code===0 ? resolve(Buffer.concat(chunks)) : reject(new Error(program+' exited '+code+' '+Buffer.concat(errors).toString().slice(-600))));
  });
}
const docker=(args,options)=>execute('docker',args,options);
let server;
try {
  if(students){await docker(['image','inspect',dbImage]);await docker(['image','inspect',appImage]);}
  await docker(['network','create','--internal',name]);
  if(!preserve)created.push(['network','rm',name]);
  await docker(['run',...containerLifetime,'-d','--name',database,'--network',name,'--network-alias','mysql','-e','MYSQL_ROOT_PASSWORD','-e','MYSQL_DATABASE=easyappointments',dbImage],{env:{MYSQL_ROOT_PASSWORD:password}});
  created.push(['stop',database]);
  let ready=false;
  for(let i=0;i<90;i++){
    try { await docker(['exec',database,'sh','-c','MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h 127.0.0.1 -uroot easyappointments -e "SELECT 1"']);ready=true;break; } catch { await wait(1000); }
  }
  if(!ready)throw new Error('The disposable database did not start.');
  await docker(['run',...containerLifetime,'-d','--name',application,'--network',name,'-e','BASE_URL=http://127.0.0.1','-e','DB_HOST=mysql','-e','DB_NAME=easyappointments','-e','DB_USERNAME=root','-e','DB_PASSWORD',appImage],{env:{DB_PASSWORD:password}});
  created.push(['stop',application]);
  await docker(['exec',application,'php','/var/www/html/index.php','console','install']);
  if(students){
    for(const suffix of ['A','B']){
      // Seed only in the newly created, private container. No setup endpoint is exposed by the bridge.
      const result=await docker(['exec','-i',application,'curl','--fail','-sS','-H','Content-Type: application/json','-H','Authorization: '+localAuth,'--data-binary','@-','http://127.0.0.1/index.php/api/v1/customers'],
        {input:JSON.stringify({firstName:'Campus Fixture',lastName:'Student '+suffix,email:'fixture-'+suffix.toLowerCase()+'@example.invalid',phone:'0000000000'})});
      const id=JSON.parse(result).id;
      if(!Number.isSafeInteger(id)||id<1||customerIds.includes(id))throw Error('Could not seed two distinct test customers.');
      customerIds.push(id);
    }
  }
  // No Docker ports are published. Bridge only the fixed API on this disposable container.
  server=createServer(async(req,res)=>{
    try {
      if(students){
        if(req.url==='/.well-known/oron-appointment-sandbox'&&req.method==='GET'&&!req.headers.authorization){res.writeHead(204,{'x-oron-isolated-instance':instance}).end();return;}
        if(req.headers.authorization!==fixtureBearer){res.writeHead(401).end();return;}
        const path=req.url?.split('?')[0]??'';
        const permittedGet=req.method==='GET'&&(/^\/index\.php\/api\/v1\/(?:services\/1|providers\/2|availabilities|appointments(?:\/[1-9]\d*)?)$/.test(path)||customerIds.some(id=>path==='/index.php/api/v1/customers/'+id));
        const permittedPost=req.method==='POST'&&path==='/index.php/api/v1/appointments';
        const permittedMove=reschedule&&req.method==='PUT'&&appointmentReceipts.has(req.url);
        const permittedCancellation=cancel&&req.method==='DELETE'&&!cancellationDispatched&&appointmentReceipts.has(req.url);
        if(!permittedGet&&!permittedPost&&!permittedMove&&!permittedCancellation){res.writeHead(404).end();return;}
        // An explicitly requested rehearsal cancels only one newly created appointment.
        if(permittedCancellation)cancellationDispatched=true;
      }
      if(!req.url?.startsWith('/index.php/api/v1/') || !['GET','POST',...(reschedule?['PUT']:[]),...(cancel?['DELETE']:[])].includes(req.method)) {res.writeHead(404).end();return;}
      const body=[];for await(const chunk of req)body.push(chunk);
      const args=['exec','-i',application,'curl','--max-time','10','-sS','-X',req.method,'-H','Content-Type: application/json','-H','Authorization: '+(students?localAuth:req.headers.authorization??''),'-w','\n%{http_code}'];
      if(body.length)args.push('--data-binary','@-');
      const result=await docker([...args,'http://127.0.0.1'+req.url],{input:Buffer.concat(body)});
      const separator=result.lastIndexOf(10);
      const status=Number(result.subarray(separator+1).toString()),payload=result.subarray(0,separator);
      if((reschedule||cancel)&&req.method==='POST'&&status===201){
        const id=JSON.parse(payload).id;
        if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid fixture appointment receipt.');
        appointmentReceipts.add('/index.php/api/v1/appointments/'+id);
      }
      res.writeHead(status,{'content-type':'application/json',...(students?{'x-oron-isolated-instance':instance}:{})}).end(payload);
    } catch {res.writeHead(502).end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin='http://127.0.0.1:'+server.address().port;
  if(students){
    await execute(process.execPath,['--experimental-loader','./tests/node-loader.mjs','--test','tests/student-appointment-docker.test.ts'],{inherit:true,env:{
      ORON_STUDENT_APPOINTMENT_DOCKER:'disposable-fixture',ORON_STUDENT_APPOINTMENT_ORIGIN:origin,ORON_STUDENT_APPOINTMENT_INSTANCE:instance,
      ORON_STUDENT_APPOINTMENT_AUTH:fixtureBearer,ORON_STUDENT_APPOINTMENT_CUSTOMERS:JSON.stringify(customerIds),
      ORON_STUDENT_APPOINTMENT_MOVE:reschedule?'true':'false',
      ORON_STUDENT_APPOINTMENT_CANCEL:cancel?'true':'false',
    }});
  }else for(const dropReply of [false,true]){
    console.log(dropReply ? 'Testing recovery after a lost booking response' : 'Testing provider confirmation');
    await execute(process.execPath,['--experimental-loader','./tests/node-loader.mjs','--test','--test-name-pattern=the appointment review binds','tests/jobs.test.ts'],{
      inherit:true,env:{ORON_F05_OWNED_SANDBOX:'run-local-fixture',ORON_F05_FIXTURE_ORIGIN:origin,ORON_F05_DROP_WRITE_RESPONSE:String(dropReply)},
    });
  }
} finally {
  if(server)await new Promise(resolve=>server.close(resolve));
  for(const args of created.reverse())await docker(args).catch(error=>console.error(error.message));
  if(preserve)console.log('Test containers and network retained under '+name);
}
