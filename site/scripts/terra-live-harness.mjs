// Isolated live check of the interpretation model. The owner runs it on their own machine with their own key:
//
//   OPENAI_API_KEY=... node scripts/terra-live-harness.mjs --live
//
// It imports nothing from the app, reads no file, database or connected account, and writes nothing. It sends three
// fixed synthetic sentences to the Responses API and prints only: model, HTTP status, state, token counts and whether
// each intent was classified as expected. The key is read from the environment, sent only to api.openai.com in the
// Authorization header, and never printed. Without --live it prints the plan and makes no network call.
// This checks the provider only. It is not an app end-to-end test.
const MODEL='gpt-6.1-terra',ENDPOINT='https://api.openai.com/v1/responses',ALLOWED=/^gpt-6\.1-terra(?:-\d{4}-\d{2}-\d{2})?$/;
const CASES=[
 {id:'calendar',text:'Put a dentist appointment in my calendar for 3pm next Tuesday',expect:'calendar_event'},
 {id:'form-edit',text:'Change the company field on that form to Example Ltd',expect:'form_edit'},
 {id:'dining',text:'Book a table for 4 at Blue Heron on Friday at 7:30pm',expect:'dining_reservation'}
];
const INTENTS=['calendar_event','form_edit','dining_reservation','none'];
const model=process.env.OPENAI_MODEL_INTERPRETATION?.trim()||MODEL;
if(!ALLOWED.test(model)){console.error('Unsupported interpretation model override (value not shown). Nothing was sent.');process.exit(2);}
if(!process.argv.includes('--live')){
 console.log(`Dry run. Would send ${CASES.length} synthetic sentences to ${ENDPOINT} with model ${model}. Add --live to run. No network call was made.`);
 process.exit(0);
}
const key=process.env.OPENAI_API_KEY?.trim();
if(!key){console.error('OPENAI_API_KEY is not set in this shell. Nothing was sent.');process.exit(2);}
const body={model,store:false,max_output_tokens:200,
 input:[{role:'system',content:'Classify each numbered sentence. These are synthetic test sentences. Take no action.'},{role:'user',content:CASES.map((item,index)=>`${index+1}. ${item.text}`).join('\n')}],
 text:{format:{type:'json_schema',name:'intents',strict:true,schema:{type:'object',additionalProperties:false,required:['intents'],properties:{intents:{type:'array',items:{type:'string',enum:INTENTS}}}}}}};
const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30_000),started=Date.now();
let response;
try{response=await fetch(ENDPOINT,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});}
catch(error){console.log(JSON.stringify({model,httpStatus:null,state:error?.name==='AbortError'?'timeout':'network_failed',ms:Date.now()-started}));process.exit(1);}
finally{clearTimeout(timer);}
const state=response.ok?'completed':response.status===429?'rate_limited':response.status===404?'unsupported':'failed';
let data={};try{data=await response.json();}catch{/* body is not shown */}
const report={model:response.ok&&ALLOWED.test(String(data.model))?data.model:model,httpStatus:response.status,state:response.ok?String(data.status||state):state,inputTokens:data.usage?.input_tokens??null,outputTokens:data.usage?.output_tokens??null,ms:Date.now()-started};
if(!response.ok){console.log(JSON.stringify(report));process.exit(1);} // The provider's error text is not printed.
let got=[];
try{const text=(data.output||[]).flatMap(item=>item.content||[]).find(part=>part.type==='output_text')?.text;got=JSON.parse(text).intents;}catch{/* reported as incorrect below */}
const results=CASES.map((item,index)=>({case:item.id,expected:item.expect,correct:got[index]===item.expect}));
console.log(JSON.stringify({...report,results},null,1));
process.exit(results.every(item=>item.correct)?0:1);
