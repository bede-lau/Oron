import assert from 'node:assert/strict';
import test from 'node:test';
import {normalizeAssistantReply,normalizeModelReply} from '../lib/oron/format.ts';
import {richMessageSize,TELEGRAM_RICH_LIMITS} from '../lib/oron/telegram-rich.ts';
import {renderRichAgenda,renderRichReply,renderRichResearch} from '../lib/oron/telegram-rich-layouts.ts';
import {formatCalendarAgendaReply,isStreetAddress} from '../lib/oron/calendar-agenda-reply.ts';

type Data=Record<string,unknown>;
const agenda=(items:string[],events:Data[],extra:Data={})=>({summary:'I found events.',sections:[{title:'Mon 26 Oct',items}],sources:[{title:'Team standup',url:'https://calendar.google.com/calendar/event?eid=standup'}],followUp:null,display:{kind:'calendar_agenda',v:1,events:[events]},...extra});

test('the display marker is validated against its reply and never accepted from a model',()=>{
 const good=agenda(['Standup\n9–9:30 am\nRoom 4','Holiday\nall day','Untimed'],[{time:true,place:'text'},{time:true},{}]);
 assert.deepEqual(normalizeAssistantReply(good).display,good.display);
 assert.equal(normalizeModelReply(good).display,undefined,'a model cannot claim agenda provenance');
 assert.equal(normalizeModelReply({...good,display:{kind:'public_research',v:1}}).display,undefined);
 assert.equal(renderRichReply(normalizeModelReply(good)),null,'without the marker the reply stays on the text path');
 for(const bad of [
  {kind:'calendar_agenda',v:1,events:[]},
  {kind:'calendar_agenda',v:1,events:[[{time:true}]]},
  {kind:'calendar_agenda',v:1,events:[[{time:true,place:'link'},{time:true},{}]]},
  {kind:'calendar_agenda',v:1,events:[[{time:true},{time:true},{}]]},
  {kind:'calendar_agenda',v:2,events:[[{time:true,place:'text'},{time:true},{}]]},
  {kind:'calendar_agenda',v:1,events:[[{time:true,place:'text',blocks:[]},{time:true},{}]]},
  {kind:'public_research',v:1,blocks:[{type:'photo'}]},
  {kind:'html',v:1},
 ])assert.throws(()=>normalizeAssistantReply({...good,display:bad}),TypeError,JSON.stringify(bad));
 // The marker survives the JSON round trip a saved reply and its replay receipt take.
 assert.deepEqual(normalizeAssistantReply(JSON.parse(JSON.stringify(normalizeAssistantReply(good)))).display,good.display);
});

test('the calendar formatter reports each row’s shape, and only a street address is an address',()=>{
 const clockLabel=(instant:number)=>new Date(instant).toISOString().slice(11,16),dayLabel=(date:string)=>date;
 const event=(id:string,extra:Data)=>({id,calendarId:'primary',title:id,start:null,end:null,allDay:false,location:null,url:'https://calendar.google.com/x',...extra}) as never;
 const display=formatCalendarAgendaReply({events:[
  event('All day',{allDay:true,day:'2026-10-26',location:'10 Downing Street, London SW1A 2AA'}),
  event('Call',{start:Date.UTC(2026,9,26,9),end:Date.UTC(2026,9,26,10),location:'https://meet.google.com/abc-defg-hij'}),
  event('Tokyo sync',{start:Date.UTC(2026,9,26,23),end:Date.UTC(2026,9,27,1),location:'Room 4'}),
  event('No place',{start:Date.UTC(2026,9,26,12),end:Date.UTC(2026,9,26,13)}),
 ],date:'2026-10-26',label:'Mon 26 Oct',timeZone:'Asia/Tokyo',message:'my schedule for monday',today:'2026-10-25',clockLabel,dayLabel});
 assert.ok(display.shape&&display.shape.length===display.sections.length);
 display.sections.forEach((section,day)=>section.items.forEach((item,row)=>{const shape=display.shape![day][row];assert.equal(item.split('\n').length,1+(shape.time?1:0)+(shape.place?1:0),item);}));
 const flat=display.shape!.flat();
 assert.deepEqual(flat.map(shape=>shape.place).sort(),['address','text','text',undefined].sort());
 assert.ok(display.sections.length>=2,'an event after midnight in the owner time zone is on the next day');
 const reply=normalizeAssistantReply({summary:display.summary,sections:display.sections,sources:[],followUp:null,display:{kind:'calendar_agenda',v:1,events:display.shape}});
 const body=JSON.stringify(renderRichAgenda(reply,{includeSources:true}));
 assert.equal(body.match(/"Directions"/g)?.length,1);assert.ok(body.includes('query=10+Downing+Street%2C+London+SW1A+2AA'));
 assert.ok(!/"url":"https:\/\/meet/.test(body),'a meeting link is never a link target');
 for(const [text,expected] of [['5 Stable Street, London N1C 4AB',true],['221B Baker St',true],['1600 Pennsylvania Avenue NW, Washington, DC 20500',true],['Room 4',false],['Zoom',false],['https://zoom.us/j/1',false],['meet.google.com/abc',false],['Microsoft Teams Meeting',false],['Online',false],['Sam’s place',false],['TBC',false],['Call 020 7946 0000',false]] as const)assert.equal(isStreetAddress(text),expected,text);
});

test('agenda bounds: a reply at the limit renders, one byte over returns null so the complete text path runs',()=>{
 const build=(length:number)=>normalizeAssistantReply(agenda(['Standup\n9–9:30 am\n'+'é'.repeat(length)],[{time:true,place:'text'}]));
 const base=richMessageSize(renderRichAgenda(build(1))!.blocks).textBytes-2;
 const room=Math.floor((TELEGRAM_RICH_LIMITS.textBytes-base)/2);
 const reply=(bytes:number)=>normalizeAssistantReply({summary:'I found events.',sections:Array.from({length:8},(_,index)=>({title:`Day ${index}`,items:['Standup\n9 am\n'+'x'.repeat(index===0?bytes:1)]})),sources:[],followUp:null,display:{kind:'calendar_agenda',v:1,events:Array.from({length:8},()=>[{time:true,place:'text'}])}});
 assert.ok(room>0);
 let low=1,high=3900;const size=(bytes:number)=>{const rendered=renderRichAgenda(reply(bytes));return rendered?richMessageSize(rendered.blocks).textBytes:Infinity;};
 while(low<high){const mid=Math.ceil((low+high)/2);if(size(mid)<=TELEGRAM_RICH_LIMITS.textBytes)low=mid;else high=mid-1;}
 if(size(low+1)===Infinity){assert.ok(size(low)<=TELEGRAM_RICH_LIMITS.textBytes);assert.equal(renderRichAgenda(reply(low+1)),null);}
 else assert.ok(size(3900)<=TELEGRAM_RICH_LIMITS.textBytes,'the reply cap is inside the rich cap');
});

test('research citations: an address with parentheses is matched whole',()=>{
 const WIKI='https://en.wikipedia.org/wiki/Pixel_(phone)?action=view';
 const reply=normalizeAssistantReply({summary:'Pixel wins',sections:[{title:'Why',items:[`Background at ${WIKI}.`,`Also [the article](${WIKI})`,'Second point']}],sources:[{title:'Pixel article',url:WIKI}],followUp:null,display:{kind:'public_research',v:1}});
 const off=JSON.stringify(renderRichResearch(reply)),on=JSON.stringify(renderRichResearch(reply,{includeSources:true,links:true}));
 assert.ok(off.includes('Background at Pixel article.')&&off.includes('Also the article')&&!off.includes('http')&&!off.includes('(phone)'));
 const urls=[...on.matchAll(/"url":"([^"]+)"/g)].map(match=>match[1]);
 assert.ok(urls.length>=2&&urls.every(url=>url===WIKI));
});

test('research layout: a table only for typed comparable rows of one kind, details only for long or late sections',()=>{
 const research=(sections:{title:string;items:string[]}[],extra:Data={})=>normalizeAssistantReply({summary:'Takeaway first',sections,sources:[{title:'A',url:'https://a.example/x'}],followUp:null,display:{kind:'public_research',v:1},...extra});
 const types=(sections:{title:string;items:string[]}[])=>renderRichResearch(research(sections))!.blocks.map(block=>block.type);
 assert.deepEqual(types([{title:'Price',items:['A: £10','B: £12.50']}]),['paragraph','table']);
 assert.deepEqual(types([{title:'Battery',items:['A: 20 hours','B: 18 hours']}]),['paragraph','table']);
 assert.deepEqual(types([{title:'Mixed',items:['A: £10','B: 18 hours']}]),['paragraph','paragraph','list'],'mixed kinds are not comparable');
 assert.deepEqual(types([{title:'Prose',items:['A: great for travel','B: £12']}]),['paragraph','paragraph','list']);
 assert.deepEqual(types([{title:'Same',items:['A: £10','A: £12']}]),['paragraph','paragraph','list'],'duplicate labels');
 assert.deepEqual(types([{title:'One',items:['A: £10'] },{title:'Two',items:['x']}]),['paragraph','paragraph','list','paragraph','list'],'one row is not a comparison');
 assert.deepEqual(types([{title:'P1',items:['A: £1','B: £2']},{title:'P2',items:['A: £3','B: £4']}]),['paragraph','table','paragraph','list'],'one table at most');
 assert.deepEqual(types([{title:'Long',items:['y'.repeat(601),'z']}]),['paragraph','details']);
 assert.deepEqual(types(['a','b','c','d'].map(title=>({title,items:['one','two']}))),['paragraph','paragraph','list','paragraph','list','paragraph','list','details']);
 // Nothing is cut: every item is somewhere in the message, and links in text are never made clickable.
 const sections=[{title:'Notes',items:['See https://a.example/x for more','Second point <b>bold?</b> “quoted” 你好 🚀']},{title:'More',items:['w'.repeat(700)]}];
 const body=JSON.stringify(renderRichResearch(research(sections)));
 for(const item of sections.flatMap(section=>section.items).slice(1))assert.ok(body.includes(JSON.stringify(item).slice(1,-1)),item.slice(0,30));
 assert.ok(body.includes('See A for more')&&!body.includes('http'),'a cited address reads as its source title');
 assert.ok(!body.includes('"type":"url"'));
 assert.ok(JSON.stringify(renderRichResearch(research(sections),{includeSources:true})).includes('"url":"https://a.example/x"'));
 assert.ok(!JSON.stringify(renderRichResearch(research(sections),{includeSources:true,links:false})).includes('"type":"url"'));
 assert.equal(renderRichResearch(research([{title:'One',items:['only point']}])),null,'too little structure');
 assert.equal(renderRichResearch(normalizeAssistantReply({summary:'x',sections,sources:[],followUp:null})),null,'no marker');
 assert.equal(renderRichReply(research(sections))?.layout,'research');
 assert.ok(!body.includes('—'));
});
