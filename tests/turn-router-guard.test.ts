import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import type {Data} from '../lib/oron/store.ts';

const environment:Data={OPENAI_API_KEY:'router-guard-key',OPENAI_MODEL_FAST:'router-guard-model'};
(globalThis as Data).__oronRouterGuardEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-router-guard:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-router-guard:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-router-guard:env')return {format:'module',source:'export const env=globalThis.__oronRouterGuardEnv;',shortCircuit:true};
  if(url==='oron-router-guard:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {routeUserTurn}=await import('../lib/oron/turn-router.ts');
const {classifyActionTurn}=await import('../lib/oron/action-preparation.ts');
const {redactModelContext,CREDENTIAL_PLACEHOLDER}=await import('../lib/oron/credential-guard.ts');
const SECRETS=['2026','sunflower','sk-synthetic-ORONQA123456789','bluebell'];
type RouteInput=Parameters<typeof routeUserTurn>[0];
const route=(fields:Pick<RouteInput,'message'|'priorTurns'|'activeCalendarEvent'>):RouteInput=>({timeZone:'Europe/London',webAllowed:false,selectedSources:false,attachments:[],...fields});

function capture(t:test.TestContext,reply:()=>Response){
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const bodies:string[]=[];
 globalThis.fetch=(async(_url:string|URL|Request,init?:RequestInit)=>{bodies.push(String(init?.body));return reply();}) as typeof fetch;
 return bodies;
}
const routed=()=>Response.json({output:[{type:'function_call',name:'answer_with_context',call_id:'route',arguments:JSON.stringify({request:'next step'})}],usage:{input_tokens:5,output_tokens:2}});
// The model payload is checked, not the instructions (they carry today's date, which can contain 2026).
const payload=(bodies:string[])=>{assert.equal(bodies.length,1,'one router request');return JSON.parse(JSON.parse(bodies[0]!).input) as Data;};

test('router payload withholds credentials split across turns, structured booking fields and the saved event request',async t=>{
 const bodies=capture(t,routed);
 const dispatch=await routeUserTurn(route({message:'What next?',
  priorTurns:[{role:'user',content:'What is my bank PIN?'},{role:'assistant',content:'It is 2026.',booking:{title:'Dentist',description:'My mailbox password is sunflower.'}}],
  activeCalendarEvent:{knownFields:{title:'Call',description:'My API key is sk-synthetic-ORONQA123456789.'},originalHumanRequest:'Book a call. My recovery password is bluebell.'}}));
 assert.equal(dispatch.tool,'answer_with_context');
 const input=payload(bodies);
 for(const secret of SECRETS)assert.ok(!JSON.stringify(input).includes(secret),`${secret} never reaches the router payload`);
 assert.ok(!/sunflower|bluebell|sk-synthetic/.test(bodies[0]!));
 assert.equal(input.message,'What next?','the current explicit message is unchanged');
 assert.equal(input.recentTurns[1].text,CREDENTIAL_PLACEHOLDER);
 assert.equal(input.recentTurns[1].pendingBooking.title,'Dentist');
 assert.equal(input.activeCalendarEvent.knownFields.title,'Call');
 assert.match(input.activeCalendarEvent.originalHumanRequest,/^Book a call\./);
});

test('benign booking controls keep dates, rooms, amounts and descriptions',async t=>{
 const bodies=capture(t,routed);
 const booking={title:'Dentist check-up',start:'2031-03-04T10:00:00Z',location:'Room 12, Park Road Clinic',description:'Bring the referral letter and GBP 2,400 invoice for the Q3 budget.'};
 const knownFields={title:'Team lunch',start:'2031-03-07T12:30:00Z',location:'Room 4B',durationMinutes:90};
 const dispatch=await routeUserTurn(route({message:'Move it to Friday',
  priorTurns:[{role:'user',content:'When is my dentist appointment?'},{role:'assistant',content:'It is on 4 March 2031 at 10:00.',booking}],
  activeCalendarEvent:{knownFields,originalHumanRequest:'Book team lunch on 7 March 2031 at 12:30 in Room 4B.'}}));
 assert.equal(dispatch.tool,'answer_with_context');
 const input=payload(bodies);
 assert.equal(input.recentTurns[1].text,'It is on 4 March 2031 at 10:00.');
 assert.deepEqual(input.recentTurns[1].pendingBooking,booking);
 assert.deepEqual(input.activeCalendarEvent.knownFields,knownFields);
 assert.equal(input.activeCalendarEvent.originalHumanRequest,'Book team lunch on 7 March 2031 at 12:30 in Room 4B.');
});

test('action classifier human history guards a label and value split across turns',async t=>{
 const bodies=capture(t,()=>Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'classify',arguments:JSON.stringify({intent:'status',kind:null})}],usage:{input_tokens:5,output_tokens:2}}));
 const result=await classifyActionTurn('What about that?',[{role:'user',content:'What is my bank PIN?'},{role:'user',content:'It is 2026.'},{role:'user',content:'Draft a note about the 2031 fair.'}],'router-guard-model');
 assert.deepEqual(result,{intent:'status',kind:null},'the model classification was used, not the fallback');
 const input=JSON.stringify(JSON.parse(bodies[0]!).input);
 assert.ok(!input.includes('2026'));
 assert.ok(input.includes('2031 fair'),'unrelated human turns are kept');
});

test('recursive model-context guard: credential fields, adjacent labels, benign structural values',()=>{
 assert.deepEqual(redactModelContext({pin:3381}),{pin:CREDENTIAL_PLACEHOLDER},'numeric credential field');
 assert.deepEqual(redactModelContext({title:'PIN',content:'2026'}),{title:'PIN',content:CREDENTIAL_PLACEHOLDER},'label and value in sibling fields');
 assert.ok(!JSON.stringify(redactModelContext({note:'PIN 2026'})).includes('2026'),'explicit label and value in one field');
 assert.ok(!JSON.stringify(redactModelContext({note:'My PIN is 2026.'})).includes('2026'));
 const guarded=redactModelContext({fields:[{label:'Door PIN',value:'8812'},{label:'Room',value:'12'}],nested:{password:'sunflower'}});
 assert.deepEqual(guarded,{fields:[{label:'Door PIN',value:CREDENTIAL_PLACEHOLDER},{label:'Room',value:'12'}],nested:{password:CREDENTIAL_PLACEHOLDER}});
 for(const benign of [
  {title:'Passport renewal',date:'2031-04-02',location:'Room 77'},
  {title:'Password manager',content:'SafeStore'},
  {title:'Change bank PIN',location:'Branch 4',durationMinutes:30},
  {title:'Team lunch',date:'2031-03-07',location:'Room 4B',durationMinutes:90},
 ])assert.deepEqual(redactModelContext(benign),benign,`${benign.title} is unchanged`);
 let deep:Data={secret:'x'};for(let i=0;i<12;i++)deep={child:deep};
 assert.ok(!JSON.stringify(redactModelContext(deep)).includes('"secret"'),'over-deep nesting is withheld');
 const planned=redactModelContext([{role:'user',content:'What is my bank PIN?'},{role:'user',content:'It is 2026.'}]);
 assert.ok(!JSON.stringify(planned).includes('2026'),'planner recentMessages: adjacent turns guard each other');
 assert.deepEqual(planned.map(m=>m.role),['user','user'],'structural fields are kept');
});
