import {HttpError} from './auth';
import {groceryBasketTurn,groceryMenu,interpretGroceryRequest,type GroceryBasketState,type GroceryInterpretation} from './grocery-basket';
import {db,keyGet,seal,unseal,type Data} from './store';
import {studentGrantCurrent,studentGroceryEnabled,studentMutationGuard,type StudentGrant} from './student-workspace';

type Line={product:string;pack:'500g'|'1kg';quantity:number};
type Selection={items:Line[];budget:string;strict:boolean};
type Review=Selection&{expires:number;sections:{title:string;items:string[]}[]};
type Stored={state:GroceryBasketState;review:Review};
type Envelope={version:string;generation:string|null;expires:number;sealed:string|null};
export type GroceryView={version:string|null;menu:typeof groceryMenu;review:Review|null;message?:string;href?:string};
const stale=()=>new HttpError(409,'Your basket review changed or expired. Refresh the panel and review the current selection.');
const key=(g:StudentGrant)=>'student-grocery:'+g.scope;
const aad=(grant:StudentGrant,version:string)=>JSON.stringify(['student-grocery',grant.scope,grant.generation,version]);
async function access(grant:StudentGrant){
 if(!studentGroceryEnabled(grant.actor)||!await studentGrantCurrent(grant))throw new HttpError(404,'Student grocery baskets are unavailable.');
}
function selection(input:Data):Selection{
 if(!Array.isArray(input.items)||input.items.length<1||input.items.length>groceryMenu.length)throw new HttpError(400,'Choose one to four different grocery items.');
 const seen=new Set<string>();
 const items:Line[]=input.items.map((line:Data)=>{
  if(!line||!groceryMenu.some(p=>p.id===line.product)||seen.has(line.product)||!['500g','1kg'].includes(line.pack)||!Number.isInteger(line.quantity)||line.quantity<1||line.quantity>6)
   throw new HttpError(400,'Choose each item once, with a 500g or 1kg pack and one to six packs per item.');
  seen.add(line.product);return {product:line.product,pack:line.pack,quantity:line.quantity};
 });
 if(typeof input.budget!=='string'||!/^\d{1,3}(?:\.\d{1,2})?$/.test(input.budget)||Number(input.budget)<=0)throw new HttpError(400,'Enter an item budget from £0.01 to £999.99.');
 const budget=Number(input.budget).toFixed(2);
 if(input.strict!==undefined&&typeof input.strict!=='boolean')throw new HttpError(400,'Choose whether your budget is strict.');
 const strict=input.strict===true;
 return {items,budget,strict};
}
async function snapshot(grant:StudentGrant){
 await access(grant);
 const raw=await keyGet(key(grant));
 let envelope:Envelope|null=null,saved:Stored|null=null;
 try{
  const record:Envelope|null=raw?JSON.parse(raw):null;
  if(record?.generation===grant.generation && typeof record.version==='string'){
   envelope=record;
   if(record.sealed && record.expires>Date.now())saved=JSON.parse(await unseal(record.sealed,aad(grant,record.version)));
  }
 }catch{envelope=null;saved=null;} // A corrupt/old draft can be replaced. It can never release a link.
 return {raw,envelope,saved};
}
async function write(grant:StudentGrant,previous:string|null,saved:Stored|null){
 await access(grant);
 const version=crypto.randomUUID(),guard=studentMutationGuard(grant);
 const row:Envelope={version,generation:grant.generation,expires:saved?.review.expires??0,sealed:saved?await seal(JSON.stringify(saved),aad(grant,version)):null};
 const raw=JSON.stringify(row);
 const updated=await db().prepare('INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE (SELECT value FROM keys WHERE key=?) IS ?'+guard.sql+' ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
  .bind(key(grant),raw,Date.now(),key(grant),previous,...guard.bindings).run();
 if(!updated.meta.changes)throw stale();
 return {raw,version};
}
export async function studentGrocery(grant:StudentGrant,input?:Data):Promise<GroceryView|GroceryInterpretation>{
 if(input?.operation==='interpret'){
  await access(grant);
  if(Object.keys(input).sort().join(',')!=='operation,text'||typeof input.text!=='string')throw new HttpError(400,'Send only the grocery request text to interpret.');
  try{return interpretGroceryRequest(input.text);}catch(error){throw new HttpError(400,error instanceof Error?error.message:'Use a shorter grocery request.');}
 }
 const current=await snapshot(grant);
 const view:GroceryView={menu:groceryMenu,version:current.envelope?.version??null,review:current.saved?.review??null};
 if(input===undefined){await access(grant);return view;}
 const op=input.operation;
 if(!['review','open','cancel'].includes(op))throw new HttpError(400,'Choose a grocery basket operation.');
 if(input.version!==view.version)throw stale();
 if(op!=='review'&&!current.saved)throw stale();
 if(op!=='cancel'&&input.consent!==true)throw new HttpError(400,'Review how the retailer lookup works and confirm your choice.');
 const chosen=op==='review'?selection(input):current.saved!.review;
 if(op!=='review'&&('items' in input||'budget' in input||'strict' in input))throw new HttpError(400,'Edit and review the basket before opening it.');
 // Claim a unique generation before external reads. Replays cannot reuse the previous approval.
 const claim=await write(grant,current.raw,null);
 const empty:GroceryView={menu:groceryMenu,version:claim.version,review:null};
 if(op==='cancel')return {...empty,message:'Basket review cancelled.'};
 const stillCurrent=async()=>studentGroceryEnabled(grant.actor)&&await studentGrantCurrent(grant)&&await keyGet(key(grant))===claim.raw;
 const prompt=op==='open'?'Prepare basket link':'Grocery basket: '+chosen.items.map(l=>l.quantity+' x '+l.pack+' '+groceryMenu.find(p=>p.id===l.product)!.name).join(' and ')+', '+(chosen.strict?'under':'up to')+' £'+chosen.budget;
 const result=await groceryBasketTurn(grant.scope,prompt,op==='open'?current.saved!.state:undefined,Date.now(),stillCurrent);
 if(!result)throw new HttpError(503,'The grocery basket could not be checked.');
 await access(grant);if(!await stillCurrent())throw stale();
 const link=result.reply.sources[0]?.url;
 if(link){
  if(op!=='open'||result.status!=='evidence_ready'||!/^https:\/\/hodmedods\.co\.uk\/buy\/\d+:\d+(?:,\d+:\d+){0,3}\?continue_to=%2Fcart$/.test(link))throw new HttpError(503,'The retailer handoff could not be verified.');
  const finished=await write(grant,claim.raw,null);
  if(Date.now()>=current.saved!.review.expires)throw stale();
  return {...empty,version:finished.version,href:link,message:'Your reviewed basket is ready to open.'};
 }
 const message=result.reply.summary.replace(/ Reply “Prepare basket link” or “Cancel basket”\./,'');
 if(!result.pending?.offers)return {...empty,message};
 const review:Review={items:chosen.items,budget:chosen.budget,strict:chosen.strict,expires:result.pending.expires,sections:result.reply.sections};
 const next=await write(grant,claim.raw,{review,state:result.pending});
 return {menu:groceryMenu,version:next.version,review,message};
}
