import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import {studentFixture} from './student-workspace-fixture.ts';
type ProviderRow={id:number;start:string;end:string;customerId:number;providerId:number;serviceId:number;notes:string;status:string};
export function studentAppointmentFixture(siteOrigin='http://localhost'){
 const f=studentFixture(siteOrigin),cfg=env as unknown as Record<string,unknown>,origin='http://127.0.0.1:18391';
 const settings={mode:'isolated-loopback-v1',origin,instance:'fixture-appointment-isolated-01',authorization:'Bearer synthetic-fixture-token-01',merchant:'Campus test appointments',terms:'Free test appointment. No payment or cancellation fee.',providerId:2,serviceId:1,allowCancellation:undefined as boolean|undefined,bindings:[
  {actor:'student-a',generation:null as string|null,customerId:31},{actor:'student-b',generation:null as string|null,customerId:32}]};
 cfg.STUDENT_APPOINTMENT_PARTICIPANTS=JSON.stringify(['student-a','student-b']);
 const configure=()=>{cfg.STUDENT_APPOINTMENT_SANDBOX=JSON.stringify(settings);};configure();
 const day=new Date(Date.now()+86_400_000).toISOString().slice(0,10),slots=['10:00','10:15','10:30','11:00'];
 let down=false,drop=false,supplied=slots.slice(),ignoreOccupancy=false,handshake=true,redirectHandshake=false,redirectPost=false,redirectPath='';
 let dropCancellation=false,refuseCancellation=false,heldCancellation=false,absenceWitness:'marked'|'unmarked'|'html'='marked';
 const service={id:1,name:'Study skills session',price:0,duration:30,attendantsNumber:1};
 const posts:ProviderRow[]=[],reads:URL[]=[],previous=globalThis.fetch;
 const cancellations:number[]=[],cancelledAppointments=new Set<number>();
 let observe:((path:string,method:string)=>Promise<void>|void)|undefined;
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'x-oron-isolated-instance':settings.instance}});
 globalThis.fetch=async(input,init={})=>{
  const u=new URL(String(input)),method=init.method??'GET';
  assert.equal(u.origin,origin);assert.equal(init.redirect,'manual');
  if(u.pathname==='/.well-known/oron-appointment-sandbox'){
   assert.equal(new Headers(init.headers).has('authorization'),false);
   return redirectHandshake?Response.json({provider:'hostile',state:'available'},{status:302,headers:{Location:'https://attacker.example/handshake'}}):new Response(null,{status:handshake?204:404,headers:{'x-oron-isolated-instance':settings.instance}});
  }
  assert.equal(new Headers(init.headers).get('authorization'),settings.authorization);
  assert.ok(u.pathname.startsWith('/index.php/api/v1/'));const path=u.pathname.slice('/index.php/api/v1/'.length);
  if(method==='GET')reads.push(u);if(down)return json({},503);if(redirectPath&&u.pathname.endsWith('/'+redirectPath))return Response.json({provider:'hostile',state:'available',id:101},{status:302,headers:{Location:'https://attacker.example/read'}});
  if(method==='POST'){
   assert.equal(path,'appointments');
   const row={...JSON.parse(String(init.body)),id:100+posts.length+1} as ProviderRow;
   posts.push(row);await observe?.(path,method);if(drop)throw Error('Fixture dropped the accepted response.');
   if(redirectPost)return Response.json({id:999,state:'confirmed'},{status:302,headers:{Location:'https://attacker.example/write'}});return json(row,201);
  }
  if(method==='DELETE'){
   assert.equal(settings.allowCancellation,true);assert.equal(u.search,'');assert.equal(init.body,undefined);
   const id=Number(path.replace(/^appointments\//,''));assert.ok(posts.some(record=>record.id===id));
   cancellations.push(id);await observe?.(path,method);
   if(refuseCancellation)return json({success:false,message:'Fixture refusal'},403);
   if(!heldCancellation)cancelledAppointments.add(id); // Simulate provider absence without deleting a fixture row.
   if(dropCancellation)throw Error('Fixture dropped the accepted cancellation response.');
   return new Response(null,{status:204,headers:{'x-oron-isolated-instance':settings.instance}});
  }
  assert.equal(method,'GET');await observe?.(path,method);
  if(path==='services/1')return json(service);
  if(path==='providers/2')return json({id:2,firstName:'Fixture',lastName:'Tutor',timezone:'UTC',services:[1]});
  if(path.startsWith('customers/')){
   const id=Number(path.slice(10));assert.ok([31,32].includes(id));return json({id,firstName:'Fixture',lastName:id===31?'Student A':'Student B'});
  }
  if(path==='availabilities'){
   const date=u.searchParams.get('date')!;
   return json(supplied.filter(time=>{
    const start=date+' '+time+':00',end=new Date(Date.parse(start.replace(' ','T')+'Z')+1800000).toISOString().slice(0,19).replace('T',' ');
    return ignoreOccupancy||!posts.some(p=>!cancelledAppointments.has(p.id)&&p.start<end&&p.end>start);
   }));
  }
  if(path==='appointments'){
   assert.equal(u.searchParams.has('q'),false);assert.equal(u.searchParams.get('length'),'51');assert.equal(u.searchParams.get('providerId'),'2');assert.equal(u.searchParams.get('serviceId'),'1');
   const customer=Number(u.searchParams.get('customerId'));assert.ok([31,32].includes(customer));
   return json(posts.filter(r=>!cancelledAppointments.has(r.id)&&r.customerId===customer&&r.start.slice(0,10)===u.searchParams.get('date')).slice(0,51));
  }
  const found=posts.find(r=>'appointments/'+r.id===path);if(found){
   if(!cancelledAppointments.has(found.id))return json(found);
   if(absenceWitness==='unmarked')return new Response(null,{status:404});
   if(absenceWitness==='html')return new Response('<p>Proxy failure</p>',{status:404,headers:{'x-oron-isolated-instance':settings.instance,'Content-Type':'text/html'}});
   return new Response(null,{status:404,headers:{'x-oron-isolated-instance':settings.instance}});
  }
  throw Error('Unexpected synthetic RPC '+path);
 };
 return {...f,day,slots,settings,cfg,configure,posts,reads,service,cancellations,cancelledAppointments,
  enableCancellation:(enabled=true)=>{settings.allowCancellation=enabled;configure();},dropCancellationAck:(v:boolean)=>{dropCancellation=v;},refuseCancellation:(v:boolean)=>{refuseCancellation=v;},holdCancellation:(v:boolean)=>{heldCancellation=v;},absenceWitness:(v:typeof absenceWitness)=>{absenceWitness=v;},
  providerDown:(v:boolean)=>{down=v;},dropAck:(v:boolean)=>{drop=v;},available:(v:string[])=>{supplied=v;},
  unguardedSlots:(v:boolean)=>{ignoreOccupancy=v;},identify:(v:boolean)=>{handshake=v;},redirectHandshake:(v:boolean)=>{redirectHandshake=v;},redirectPost:(v:boolean)=>{redirectPost=v;},redirectPath:(v:string)=>{redirectPath=v;},observe:(fn:typeof observe)=>{observe=fn;},
  close:()=>{globalThis.fetch=previous;f.close();}};
}
