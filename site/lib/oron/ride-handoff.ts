import type {AssistantReply} from './format';

type Place={label:string;latitude?:number;longitude?:number;station?:boolean};
export type RideReview={pickup?:Place;destination?:Place;expires:number};
export type RideOutcome={id:string;pickup:string;destination:string;status:'awaiting_report'|'booked'|'not_booked'|'unsure';updatedAt:number};
type Answer={reply:AssistantReply;pending?:RideReview;outcome?:RideOutcome};
const base='https://m.uber.com/looking';
const reply=(summary:string,sections:AssistantReply['sections']=[],sources:AssistantReply['sources']=[]):AssistantReply=>({summary,sections,sources,followUp:null});
// TfL Unified API StopPoint reference coordinates are station markers. The rider chooses a legal pickup point in Uber.
const stations:Record<string,[number,number]>={
 'euston':[51.527365,-0.132754], 'waterloo':[51.504269,-0.113356], 'victoria':[51.495812,-0.143826],
 'paddington':[51.516981,-0.17616], 'liverpool street':[51.51794,-0.083162], 'kings cross':[51.531683,-0.123538],
};
const request=/^(?:(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:(?:get|find|order|book|request|call|arrange|grab|take|prepare)(?: me)?\s+|(?:i (?:need|want|would like)|i’d like)\s+)(?:(?:a|an|the)\s+)?(?:uber(?: ride)?|taxi|cab|ride)|uber(?: ride)?\s+(?=(?:from|to)\b))(?=$|\s|[?!.])/i;
const confirm=/^(?:prepare (?:the |my )?uber link|confirm (?:the |my )?uber handoff)[.!]?$/i;
function rideOutcomeId(){return Array.from(crypto.getRandomValues(new Uint8Array(8)),byte=>byte.toString(16).padStart(2,'0')).join('');}
function outcomeInstructions(id:string){return `Update with “Ride outcome ${id}: booked”, “Ride outcome ${id}: not booked”, or “Ride outcome ${id}: unsure”. These are reports from you. Oron cannot verify Uber’s booking result.`;}
function place(raw:string):Place|null{
 const text=raw.trim().normalize('NFC');
 if(!text||text.length>180||/[\p{Cc}\p{Cf}<>@]/u.test(text)||/(?:https?:|www\.|\b(?:door|gate|access|entry)\s*(?:code|pin)|\b(?:password|phone|card number|CVV)\b|\b\d{13,19}\b)/i.test(text))return null;
 const label=text.replace(/\(\s*[-+]?\d+(?:\.\d+)?\s*,\s*[-+]?\d+(?:\.\d+)?\s*\)$/,'');
 if(/(?:\d[ (.)-]*){8}/.test(label)||/\b(?:ask for|call me|buzz|meet my|passcode|apartment code)\b/i.test(label))return null;
 if(/^(?:(?:my|our|his|her|their|the) )?(?:home|house|work|office|school|place|hotel|airport|station|campus|current location|here|there|usual place)[.!]?$/i.test(text))return null;
 const pin=text.match(/^(?:(.{1,110}?)\s+)?\(\s*([-+]?\d{1,3}(?:\.\d{1,8})?)\s*,\s*([-+]?\d{1,3}(?:\.\d{1,8})?)\s*\)$/);
 if(pin){const latitude=Number(pin[2]),longitude=Number(pin[3]);return Math.abs(latitude)<=90&&Math.abs(longitude)<=180?{label:pin[1]||'Selected pin',latitude,longitude}:null;}
 if(/[()]/.test(text)||/^[-+]?\d+[.,]\d+\s*,/.test(text))return null;
 const normalized=text.toLowerCase().replace(/[’']/g,'').replace(/(?: underground| tube)? station\b/g,'').replace(/,/g,'').trim();
 const station=normalized.startsWith('london ')?normalized.slice(7):normalized.endsWith(' london')?normalized.slice(0,-7):'';
 const coordinates=Object.hasOwn(stations,station)?stations[station]:undefined;
 return coordinates?{label:text,latitude:coordinates[0],longitude:coordinates[1],station:true}:{label:text};
}
function pins(p:Place){return p.latitude!==undefined&&p.longitude!==undefined;}
function location(p:Place){return JSON.stringify({latitude:p.latitude,longitude:p.longitude,addressLine1:p.label});}
function preview(p:Place){return p.label+(pins(p)?' ('+p.latitude+', '+p.longitude+')':' (enter this place in Uber)');}
function review(draft:RideReview):Answer{
 if(!draft.pickup||!draft.destination){const missing=!draft.pickup?'pickup':'destination';return {pending:draft,reply:reply('What is your '+missing+'? Reply “'+(missing==='pickup'?'Pickup':'Destination')+':” followed by a public place or street address and city. You can add a map pin in parentheses, such as (51.5, -0.1). Leave out entry codes and contact details.')};}
 const both=pins(draft.pickup)&&pins(draft.destination);
 if(both?draft.pickup.latitude===draft.destination.latitude&&draft.pickup.longitude===draft.destination.longitude:draft.pickup.label.toLowerCase()===draft.destination.label.toLowerCase()){
  delete draft.destination;return {pending:draft,reply:reply('The pickup and destination match. Which different destination should I use? Reply “Destination:” and the place.')};
 }
 return {pending:draft,reply:reply('Review your Uber handoff. Reply “Prepare Uber link”, change either place with “Pickup:” or “Destination:”, or say “Cancel ride”.',[
  {title:'Trip',items:['Pickup · '+preview(draft.pickup),'Destination · '+preview(draft.destination)]},
  {title:'What opening Uber does',items:[both?'Opening the link shares these two labels and pins with Uber.':'The link opens Uber without sharing these places. Enter both there, or add a coordinate pair to each place here to prefill the route.',
   ...(draft.pickup.station||draft.destination.station?['Station pins are reference points. Choose the exact pickup and drop-off spots in Uber. Powered by TfL Open Data.']:[]),
   'Uber shows availability and prices. You choose the ride and confirm any booking in Uber.']},
 ])};
}
export function rideHandoffTurn(message:string,previous?:RideReview,now=Date.now()):Answer|null{
 const text=message.trim(),start=confirm.test(text)?null:request.exec(text);
 const fresh=previous&&previous.expires>now?previous:undefined;
 if(!start&&!fresh)return confirm.test(text)?{reply:reply('Start a new ride request with the pickup and destination to review the route.')}:null;
 if(start && /^(?: eats| driver(?:s)?\b| licence| license| share| on a roller| price| fare| cost| stock| policy| receipt| history| refund| driver jobs| share| home page)\b/i.test(text.slice(start[0].length)))return null;
 if(!start && /^(?:cancel (?:ride|uber)(?: handoff)?|never mind|nevermind)[.!]?$/i.test(text))return {reply:reply('Ride handoff cancelled.')};
 const draft:RideReview=start?{expires:now+15*60_000}:{...fresh!};
 if(!start&&confirm.test(text)){
  if(!draft.pickup||!draft.destination)return review(draft);
  const url=new URL(base),both=pins(draft.pickup)&&pins(draft.destination);
  if(both){url.searchParams.set('pickup',location(draft.pickup));url.searchParams.set('drop[0]',location(draft.destination));}
  const outcome:RideOutcome={id:rideOutcomeId(),pickup:draft.pickup.label,destination:draft.destination.label,status:'awaiting_report',updatedAt:now};
  return {outcome,reply:reply(both?'Open Uber to share the two reviewed pins and labels. Confirm pickup, destination, fare and ride in Uber. Oron cannot verify Uber’s booking result.':'Open Uber and enter the two reviewed places yourself. Confirm the fare and ride in Uber. Oron cannot verify Uber’s booking result.',[
   {title:'Reviewed places',items:['Pickup · '+preview(draft.pickup),'Destination · '+preview(draft.destination)]}
   ,{title:'Ride outcome',items:['Handoff ID · '+outcome.id,'After checking Uber, '+outcomeInstructions(outcome.id)]}
  ],[{title:both?'Open Uber with the reviewed route':'Open Uber to enter the route',url:url.href}])};
 }
 const remainder=(start?text.slice(start[0].length):text).trim().replace(/[?!.]$/,'');
 const route=remainder.match(/^from\s+(.+?)\s+to\s+(.+)$/i),reverse=remainder.match(/^to\s+(.+?)\s+from\s+(.+)$/i);
 const single=remainder.match(/^(?:change (?:the )?)?(pickup|pick up|from|destination|dropoff|drop-off|to)(?:\s+to)?\s*:?\s+(.+)$/i);
 if((start||route||reverse||single)&&/\b(?:tomorrow|tonight|next (?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|at \d{1,2}(?::\d\d|\s*[ap]m))\b/i.test(remainder)){
  return {reply:reply('Choose your pickup, destination and scheduled time inside Uber. This link opens Uber with no trip details.',[],[{title:'Open Uber to enter the route',url:base}])};
 }
 if((route||reverse)&&/\s+(?:via|then to|and then to)\s+/i.test(remainder)){
  return {pending:{expires:draft.expires},reply:reply('Which one pickup and one destination should I use? Reply “From [pickup] to [destination]”. You can add further stops inside Uber.')};
 }
 if(route||reverse){
  const p=place(route?route[1]:reverse![2]),d=place(route?route[2]:reverse![1]);
  if(p)draft.pickup=p;else delete draft.pickup;
  if(d)draft.destination=d;else delete draft.destination;
 }else if(single){
  const key=/^(?:pickup|pick up|from)$/i.test(single[1])?'pickup':'destination';
  const value=place(single[2]);if(value)draft[key]=value;else delete draft[key];
 }else if(!start){
  const missing=!draft.pickup?'pickup':!draft.destination?'destination':null;
  const looksLikePlace=/\b(?:station|road|street|lane|square|avenue|airport|hotel|library|museum|gallery|hall|centre|center|my home|my office)\b|\([-+]?\d|\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b/i.test(remainder);
  if(!missing||!looksLikePlace||/^(?:find|show|what|when|which|how|where|why|book|get|can|could|help|tell|is|search|please|remind)\b/i.test(remainder))return null;
  const value=place(remainder);if(value)draft[missing]=value;
 }
 return review(draft);
}

export type RideOutcomeIntent={kind:'read'}|{kind:'report';id:string;status:'booked'|'not_booked'|'unsure'};
export function rideOutcomeIntent(message:string):RideOutcomeIntent|null{
 const text=message.trim();
 if(/^(?:check my last ride handoff|show my ride status)[.!?]?$/i.test(text))return {kind:'read'};
 const match=/^ride outcome ([a-f0-9]{16}): (booked|not booked|unsure)[.!]?$/i.exec(text);
 if(!match)return null;
 return {kind:'report',id:match[1].toLowerCase(),status:match[2].toLowerCase()==='not booked'?'not_booked':match[2].toLowerCase() as 'booked'|'unsure'};
}

export function rideOutcomeTurn(intent:RideOutcomeIntent,last?:RideOutcome,now=Date.now()):{reply:AssistantReply;outcome?:RideOutcome}{
 if(!last)return {reply:reply('I don’t have a recent Uber handoff to check. Start a new ride request to review a route.')};
 if(intent.kind==='read'){
  const status=last.status==='awaiting_report'?'No outcome has been reported yet.':last.status==='booked'?'You reported this ride as booked. Uber has not confirmed it to Oron.':last.status==='not_booked'?'You reported that this ride was not booked. Oron cannot check Uber’s result.':'You reported an unsure result. Check Uber Activity before requesting again.';
  const recovery=last.status==='awaiting_report'?' Oron cannot verify Uber’s booking result. If the result is unclear, check Uber Activity before requesting again.':'';
  return {reply:reply(status+recovery,[{title:'Latest ride handoff',items:['Handoff ID · '+last.id,'Pickup · '+last.pickup,'Destination · '+last.destination,outcomeInstructions(last.id)]}])};
 }
 if(intent.id!==last.id)return {reply:reply('That ID is not the latest ride handoff I can update. Say “Check my last ride handoff” to see its ID and status.')};
 if(intent.status===last.status)return {reply:reply('That matches the status you already reported for handoff '+last.id+'. Oron cannot verify Uber’s booking result.')};
 const outcome:RideOutcome={...last,status:intent.status,updatedAt:now};
 const text=intent.status==='booked'?'You reported this ride as booked. Uber has not confirmed it to Oron.':intent.status==='not_booked'?'You reported that this ride was not booked. Oron cannot check Uber’s result.': 'You reported an unsure result. Check Uber Activity before requesting again.';
 return {outcome,reply:reply(text,[{title:'Latest ride handoff',items:['Handoff ID · '+outcome.id,'Pickup · '+outcome.pickup,'Destination · '+outcome.destination,outcomeInstructions(outcome.id)]}])};
}
