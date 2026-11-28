import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelAvailability} from '../lib/oron/hotel-availability.ts';

const now=Date.parse('2026-11-25T16:00:00Z');
const ask='Check HotelDruid demo availability from 2027-06-03 to 2027-06-05 for 2 adults';
const selected={inizioperiodo1:'2027-06-03',fineperiodo1:'2027-06-05',numero_tariffa1:'1',cat0_numpers1:'2',cat1_numpers1:'',cat2_numpers1:'',num_app_tipo_richiesti1:'1'};
const fields={...selected,num_categorie_persone:'3',numcostiagg1:'2',num_tipologie:'1',contr_disp:'Check availability'};
const hidden=(key:string,value:string)=>'<input type="hidden" name="'+key+'" value="'+value+'">';
const form='<form id="dates_form" method="post" action="availability_tpl.php#action_anchor">'+Object.entries(selected).map(([key,value])=>'<select name="'+key+'"><option value="'+value+'">'+(key==='numero_tariffa1'?'2 p.':value)+'</option></select>').join('')+hidden('num_categorie_persone','3')+hidden('numcostiagg1','2')+hidden('num_tipologie','1')+'<input type="submit" name="contr_disp" value="Check availability"></form>';
const echo=Object.entries(selected).map(([k,v])=>hidden(k,v)).join('');
const quote='<div id="step_insert_data"><div class="avail_line">There is still availability in the requested period for type 2 p..</div><div class="period_line">Period of 2 days from 03-06-2027 to 05-06-2027 for 2 people (2 adults).</div><div class="price_line">Price: 126 Euros (including 6 Euros of final).</div>Deposit: 30 Euros.<form>'+echo+'</form></div>';
const unavailable='<p>There is not availability anymore in the requested period for type 2 p..</p>'+echo;
const service=(response:string,search=form)=>async(input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal(String(input),'https://www.hoteldruid.com/demo/dati/availability_tpl.php');
  assert.equal(init?.redirect,'manual');
  if(init?.method==='GET')return new Response(search,{headers:{'content-type':'text/html'}});
  assert.equal(init?.method,'POST');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init?.body))),fields);
  return new Response(response,{headers:{'content-type':'text/html; charset=utf-8'}});
};

test('uses only the public availability form and verifies total, deposit and two-person demo tariff',async()=>{
  const result=await hotelAvailability(ask,false,service(quote),now);
  assert.equal(result?.status,'evidence_ready');assert.match(result?.reply.summary||'',/demonstration.*€126.00 total/);
  assert.match(result?.reply.sections[0].items.join(' ')||'',/€6.00 final charge.*deposit €30.00/);
  const full=await hotelAvailability(ask,false,service(unavailable),now);
  assert.equal(full?.status,'evidence_ready');assert.match(full?.reply.summary||'',/no demo room/);assert.doesNotMatch(full?.reply.summary||'',/€+/);
});

test('fail closed on wrong dates or occupancy, unsupported currency, ambiguous fields or changed action',async()=>{
  for(const result of [quote.replace('2 people (2 adults)','1 person (1 adult)'),quote.replace('05-06-2027','04-06-2027'),
    quote.replace('126 Euros','126 Dollars'),quote.replace('30 Euros.','300 Euros.'),quote.replace('class="price_line"','class="extra"'),
    quote.replace('name="cat0_numpers1" value="2"','name="cat0_numpers1" value="1"'),quote+unavailable,unavailable.replace('name="fineperiodo1"','name="omitted"')]){
    const checked=await hotelAvailability(ask,false,service(result),now);assert.equal(checked?.status,'incomplete');assert.doesNotMatch(checked?.reply.summary||'',/€126/);
  }
  const changed=await hotelAvailability(ask,false,service(quote,form.replace('availability_tpl.php#','checkout.php#')),now);
  assert.equal(changed?.status,'incomplete');
});

test('HotelDruid form and availability POST redirects are rejected before parsing redirected HTML',async()=>{
 const getCalls:string[]=[];
 const getRedirect=async(_input:RequestInfo|URL,init?:RequestInit)=>{
  getCalls.push(String(init?.method));assert.equal(init?.redirect,'manual');
  return new Response('<p>hostile redirected quote €1</p>',{status:302,headers:{location:'https://evil.example/quote','content-type':'text/html'}});
 };
 const missing=await hotelAvailability(ask,false,getRedirect,now);
 assert.ok(missing);
 assert.equal(missing.status,'incomplete');assert.deepEqual(getCalls,['GET']);assert.doesNotMatch(JSON.stringify(missing),/hostile|€1/);

 const postCalls:string[]=[];
 const postRedirect=async(_input:RequestInfo|URL,init?:RequestInit)=>{
  postCalls.push(String(init?.method));assert.equal(init?.redirect,'manual');
  if(init?.method==='GET')return new Response(form,{headers:{'content-type':'text/html'}});
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init?.body))),fields);
  return new Response('<div id="step_insert_data">hostile redirected quote €1</div>',{status:302,headers:{location:'https://evil.example/quote','content-type':'text/html'}});
 };
 const uncertain=await hotelAvailability(ask,false,postRedirect,now);
 assert.ok(uncertain);
 assert.equal(uncertain.status,'incomplete');assert.deepEqual(postCalls,['GET','POST']);assert.doesNotMatch(JSON.stringify(uncertain),/hostile|€1|evidence_ready/);
});

test('real property request and date clarification never contact or substitute the demonstration',async()=>{
  const none=async()=>{assert.fail('should not contact any hotel provider');};
  for(const q of ['Check hotel availability at Premier Inn London King’s Cross from 2027-06-03 to 2027-06-05 for 2 adults','Find a hotel in Manchester for 2 adults']){
    const real=await hotelAvailability(q,false,none,now);assert.equal(real?.status,'incomplete');
    assert.match(real?.reply.sources[0].url||'',/^https:\/\/www\.premierinn\.com\//);assert.doesNotMatch(real?.reply.summary||'',/HotelDruid|€|available at/);
  }
  const other=await hotelAvailability('Check hotel availability at The Savoy from 2027-06-03',false,none,now);
  assert.equal(other?.status,'incomplete');assert.equal(other?.reply.sources.length,0);
  const missing=await hotelAvailability('Check HotelDruid demo availability',false,none,now);assert.equal(missing?.pendingDemo,true);
  assert.equal(await hotelAvailability('2027-06-03 to 2027-06-05 for 2 adults',false,none,now),null);
  assert.equal((await hotelAvailability('2027-06-03 to 2027-06-05 for 2 adults',true,service(quote),now))?.status,'evidence_ready');
  for(const q of [ask.replace('2027-06-03','2027-02-30'),ask.replace('2027-06-03','2027-06-06'),ask.replace('2027-06-03','2026-01-01'),ask.replace('2 adults','2 adults and a child')])assert.equal((await hotelAvailability(q,false,none,now))?.status,'needs_input');
  assert.equal((await hotelAvailability(ask,false,none,now,async()=>false))?.status,'incomplete');
});
