export const stations = {
 from: {id:'940GZZLUWWL',name:'Walthamstow Central Underground Station',modes:['tube']},
 terminals: [
  {id:'940GZZLUHR4',name:'Heathrow Terminal 4 Underground Station',modes:['tube']},
  {id:'940GZZLUHR5',name:'Heathrow Terminal 5 Underground Station',modes:['tube']},
  {id:'940GZZLUHRC',name:'Heathrow Terminals 2 & 3 Underground Station',modes:['tube']},
 ],
};

export function farePayload(from=stations.from.id,to=stations.terminals[2].id){
 const ticket=(type,description,cost)=>({
  passengerType:'Adult',mode:'tube',ticketType:{type:'Pay as you go'},ticketTime:{type,description},cost,
 });
 const row={
  passengerType:'Adult',fromStation:from,toStation:to,startDate:'2026-01-01T00:00:00Z',endDate:'2090-01-01T00:00:00Z',
  displayName:'Default Route',routeDescription:'Default route',contactlessPAYGOnlyFare:false,
 };
 return [{
  journey:{fromStation:{atcoCode:from},toStation:{atcoCode:to}},
  rows:[
   {...row,ticketsAvailable:[ticket('Anytime','At any time.','5.43')]},
   {...row,displayName:'Alternative Route',routeDescription:'Via Stratford and Gunnersbury',contactlessPAYGOnlyFare:true,
    messages:[{messageText:'Follow the route shown by TfL.'}],
    ticketsAvailable:[ticket('Peak','As published on weekdays.','3.21'),ticket('Off Peak','Outside listed peak times.','2.34')]},
   {...row,displayName:'Old route',endDate:'2026-01-02T00:00:00Z',ticketsAvailable:[ticket('Anytime','At any time.','0.99')]},
   {...row,displayName:'Other payment and rail',ticketsAvailable:[
    {...ticket('Anytime','At any time.','7.77'),ticketType:{type:'CashSingle'}},
    {...ticket('Anytime','At any time.','1.11'),passengerType:'Child'},
    {...ticket('Anytime','At any time.','6.66'),mode:'national-rail'},
   ]},
  ],
 }];
}
