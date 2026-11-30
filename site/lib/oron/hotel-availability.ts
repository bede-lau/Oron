import {parse,type DefaultTreeAdapterTypes} from 'parse5';
import {readBounded} from './public-page-watch';
import type {AssistantReply} from './format';

const demo='https://www.hoteldruid.com/demo/dati/availability_tpl.php';
const properties=[
  {name:"Premier Inn London King's Cross",city:'london',match:/^(?:premier inn london kings cross|london kings cross premier inn)(?: hotel)?$/,url:'https://www.premierinn.com/gb/en/hotels/england/greater-london/london/london-kings-cross.html'},
  {name:'Premier Inn Manchester City (Piccadilly)',city:'manchester',match:/^(?:premier inn manchester (?:city )?piccadilly|manchester (?:city )?piccadilly premier inn)(?: hotel)?$/,url:'https://www.premierinn.com/gb/en/hotels/england/greater-manchester/manchester/manchester-city-piccadilly.html'},
];
type Node=DefaultTreeAdapterTypes.Node;
type Element=DefaultTreeAdapterTypes.Element;
type Stay={checkIn:string;checkOut:string;adults:number;nights:number};
type Result={reply:AssistantReply;status:'evidence_ready'|'needs_input'|'incomplete';pendingDemo?:boolean};
const textOf=(node:Node):string=>'value' in node?node.value:'childNodes' in node&&!['script','style','form'].includes(node.nodeName)?node.childNodes.map(textOf).join(' '):'';
const clean=(s:string)=>s.replace(/\s+/g,' ').trim();
const attr=(node:Element,key:string)=>node.attrs.find(a=>a.name===key)?.value;
const okDate=(d:string)=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
function elements(root:Node):Element[] {
  const out:Element[]=[],stack:Node[]=[root];
  while(stack.length){
    const current=stack.pop()!;
    if('tagName' in current)out.push(current);
    if(out.length>10_000)throw new Error('Unexpected form size.');
    if('childNodes' in current&&!['script','style'].includes(current.nodeName))stack.push(...current.childNodes);
  }
  return out;
}
function hiddenMatches(nodes:Element[],name:string,value:string) {
  const found=nodes.filter(n=>n.tagName==='input'&&attr(n,'type')==='hidden'&&attr(n,'name')===name);
  return found.length>0&&found.every(n=>attr(n,'value')===value);
}
const fields=(stay:Stay)=>({inizioperiodo1:stay.checkIn,fineperiodo1:stay.checkOut,numero_tariffa1:'1',cat0_numpers1:String(stay.adults),cat1_numpers1:'',cat2_numpers1:'',num_app_tipo_richiesti1:'1'});
function hasOption(nodes:Element[],name:string,value:string,label?:string) {
  const select=nodes.filter(n=>n.tagName==='select'&&attr(n,'name')===name);
  return select.length===1&&elements(select[0]).some(n=>n.tagName==='option'&&attr(n,'value')===value&&(!label||clean(textOf(n))===label));
}
function verifyForm(html:string,stay:Stay) {
  const forms=elements(parse(html)).filter(n=>n.tagName==='form'&&attr(n,'id')==='dates_form');
  if(forms.length!==1||attr(forms[0],'method')?.toLowerCase()!=='post'||attr(forms[0],'action')!=='availability_tpl.php#action_anchor')throw new Error('The public availability form changed.');
  const nodes=elements(forms[0]);
  if(!Object.entries(fields(stay)).every(([key,value])=>hasOption(nodes,key,value,key==='numero_tariffa1'?'2 p.':undefined))||!hiddenMatches(nodes,'num_categorie_persone','3')||
    !hiddenMatches(nodes,'numcostiagg1','2')||!hiddenMatches(nodes,'num_tipologie','1')||!nodes.some(n=>n.tagName==='input'&&attr(n,'type')==='submit'&&attr(n,'name')==='contr_disp'&&attr(n,'value')==='Check availability'))throw new Error('The provider does not offer these dates, guests or room type in its public form.');
}
function result(summary:string,status:Result['status'],items:string[]=[],sources:AssistantReply['sources']=[],pendingDemo=false):Result {
  return {status,reply:{summary,sections:items.length?[{title:'Stay details',items}]:[],sources,followUp:null},...(pendingDemo?{pendingDemo:true}:{})};
}
const currency=(x:number)=>new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'}).format(x);
const euro=(v:string)=>Number(v.replace(',','.'));
const demoLink={title:'HotelDruid public demonstration · availability form',url:demo};
const isoToPrinted=(d:string)=>d.split('-').reverse().join('-');
function readResult(html:string,stay:Stay,now:number) {
  const root=parse(html),nodes=elements(root);
  if(!Object.entries(fields(stay)).every(([k,v])=>hiddenMatches(nodes,k,v)))throw new Error('HotelDruid did not confirm the requested dates, room and occupancy.');
  const all=clean(textOf(root));
  const summary='One two-person demo room · '+stay.checkIn+' to '+stay.checkOut+' · '+stay.adults+' adult'+(stay.adults===1?'':'s');
  const stamp='Checked '+new Date(now).toISOString().slice(0,16).replace('T',' ')+' UTC.';
  const negative=all.includes('There is not availability anymore in the requested period for type 2 p..');
  const section=nodes.filter(n=>attr(n,'id')==='step_insert_data');
  if(negative&&!section.length)return result('HotelDruid reported no demo room of this type available for the requested stay.','evidence_ready',[summary,stamp],[demoLink]);
  if(negative||section.length!==1)throw new Error('The provider returned an ambiguous availability result.');
  const marked=(name:string)=>{
    const found=elements(section[0]).filter(n=>(attr(n,'class')||'').split(/\s+/).includes(name));
    if(found.length!==1)throw new Error('The quote is missing a unique availability, price or date field.');
    return clean(textOf(found[0]));
  };
  if(marked('avail_line')!=='There is still availability in the requested period for type 2 p..')throw new Error('The provider did not verify availability.');
  const adults=stay.adults===1?'1 person (1 adult)':stay.adults+' people ('+stay.adults+' adults)';
  const expected='Period of '+stay.nights+' '+(stay.nights===1?'day':'days')+' from '+isoToPrinted(stay.checkIn)+' to '+isoToPrinted(stay.checkOut)+' for '+adults+'.';
  if(marked('period_line').replace(/\s+\./g,'.')!==expected)throw new Error('The quoted stay did not match the requested stay.');
  const price=marked('price_line').match(/^Price:\s*(\d{1,7}(?:[.,]\d{1,2})?) Euros?(?: \(including (\d{1,6}(?:[.,]\d{1,2})?) Euros? of final\))?\.$/);
  const deposit=clean(textOf(section[0])).match(/\bDeposit: (\d{1,7}(?:[.,]\d{1,2})?) Euros?\./g);
  if(!price||euro(price[1])<=0||price[2]&&euro(price[2])>euro(price[1])||deposit&&deposit.length!==1)throw new Error('The provider total or deposit could not be verified.');
  const depositAmount=deposit?euro(deposit[0].match(/\d+(?:[.,]\d+)?/)![0]):null;
  if(depositAmount!==null&&depositAmount>euro(price[1]))throw new Error('The provider returned an inconsistent deposit.');
  const breakdown=[summary,price[2]?'The quoted total includes a '+currency(euro(price[2]))+' final charge.':'The provider quoted this total for the stay.',
    depositAmount===null?'Deposit terms unavailable.':'Provider-stated deposit '+currency(depositAmount)+'.',stamp];
  return result('HotelDruid’s demonstration shows availability at '+currency(euro(price[1]))+' total for the stay. This uses demonstration inventory.','evidence_ready',breakdown,[demoLink]);
}
async function readForm(fetcher:typeof fetch,body?:URLSearchParams) {
  const response=await fetcher(demo,{method:body?'POST':'GET',body,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(9000),
    headers:{Accept:'text/html','User-Agent':'Oron hotel availability (+https://github.com/bede-lau/Oron)',...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{})}});
  if(!response.ok||!/^text\/html(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw new Error('The public HotelDruid demo did not return its availability form.');}
  return readBounded(response,500_000);
}

const demoAsk=/^(?:(?:please|can you) )?(?:check|find|show|compare)(?: me)? (?:a |the )?(?:HotelDruid (?:hotel )?demo(?: availability| hotel availability| room availability)?|(?:hotel|room) availability (?:in|at|using) (?:the )?HotelDruid demo)\b/i;
const propertyAsk=/^(?:(?:please|can you) )?(?:check|find|show|compare)(?: me)? (?:hotel availability|(?:a |available )?rooms?|(?:a |available )?hotel) (at|in) (.{2,180})$/i;
const demoFollowup=/^(?:from )?\d{4}-\d\d-\d\d\b/;
export function isHotelAvailabilityTurn(message:string,pendingDemo:boolean){
 const text=message.trim().replace(/[.!?]$/,'');
 return demoAsk.test(text)||pendingDemo&&demoFollowup.test(text)||propertyAsk.test(text);
}

export async function hotelAvailability(message:string,pendingDemo=false,fetcher=fetch,now=Date.now(),reserve?:()=>Promise<boolean>):Promise<Result|null> {
  const text=message.trim().replace(/[.!?]$/,'');
  const isDemo=demoAsk.test(text);
  if(!isDemo&&!(pendingDemo&&demoFollowup.test(text))) {
    const look=propertyAsk.exec(text);
    if(!look)return null;
    const [target,...constraints]=look[2].split(/\s+(?=from\b|on\b|for\b|under\b|between\b|\d{4}-\d\d-\d\d\b)/i);
    const normalized=target.toLowerCase().replace(/[’'()]/g,'').replace(/\s+/g,' ').trim();
    const property=properties.find(p=>p.match.test(normalized)||p.city===normalized);
    if(!property)return result('I cannot verify dated inventory for '+target+'. I can check an official property page for Premier Inn London King’s Cross or Premier Inn Manchester City (Piccadilly).','incomplete');
    return result('Availability and price remain unverified for '+property.name+'. Use the official property page to enter the stay details.',
      'incomplete',[...(constraints.length?['Requested details: '+constraints.join(' ')]:[]),'The property must confirm the rooms, total and cancellation terms.'],[{title:property.name+' · official property page',url:property.url}]);
  }
  const details=isDemo?text.replace(demoAsk,'').trim():text;
  const format=/^(?:from )?(\d{4}-\d\d-\d\d) (?:to|until) (\d{4}-\d\d-\d\d)[, ]+(?:for )?([12]) adults?$/i.exec(details);
  const guide='For the HotelDruid demonstration, enter check-in and check-out dates and one or two adults for one room. For example, “2027-06-03 to 2027-06-05 for 2 adults”.';
  if(!format)return result(guide,'needs_input',[],[demoLink],true);
  const [,checkIn,checkOut,guests]=format, nights=(Date.parse(checkOut)-Date.parse(checkIn))/86_400_000;
  if(!okDate(checkIn)||!okDate(checkOut)||checkIn<=new Date(now).toISOString().slice(0,10)||!Number.isInteger(nights)||nights<1||nights>14)return result('Choose a future demo stay of one to fourteen nights using valid dates.','needs_input',[],[demoLink],true);
  const stay={checkIn,checkOut,nights,adults:Number(guests)};
  try {
    if(reserve&&!await reserve())return result('The hotel source is busy. Please retry shortly.','incomplete');
    verifyForm(await readForm(fetcher),stay);
    const body=new URLSearchParams({...fields(stay),num_categorie_persone:'3',numcostiagg1:'2',num_tipologie:'1',contr_disp:'Check availability'});
    return readResult(await readForm(fetcher,body),stay,now);
  } catch(error) {
    const detail=error instanceof Error&&!['AbortError','TimeoutError','TypeError'].includes(error.name)?error.message:'The public availability source could not be checked.';
    return result('I could not verify a HotelDruid demo quote. '+detail,'incomplete',[],[demoLink]);
  }
}
