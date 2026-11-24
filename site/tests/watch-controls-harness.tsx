import {createElement,useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {Watches} from "../app/oron-watches";
import type {State} from "../app/oron-shared";

type Call={path:string;method:string;body:unknown};
type TestWindow=Window&{__calls:Call[];__watches:Record<string,unknown>[];__checkResult:unknown;__errors:string[];__setDeliveryReady:(ready:boolean)=>void};
const testWindow=window as unknown as TestWindow;
testWindow.__calls=[];
testWindow.__errors=[];
testWindow.__watches=[];
testWindow.__checkResult={checked:true,notified:false,reason:"",matchCount:0,preview:[]};
const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{"content-type":"application/json"}});
window.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
 const path=String(input),method=init?.method??"GET";
 testWindow.__calls.push({path,method,body:typeof init?.body==="string"?JSON.parse(init.body):null});
 if(path==="/api/followups"&&method==="GET")return json({followups:testWindow.__watches});
 const match=/^\/api\/followups\/([^/]+)\/(check|stop|resume)$/.exec(path);
 if(!match||method!=="POST")throw new Error(`Unexpected request: ${method} ${path}`);
 if(match[2]==="check")return json(testWindow.__checkResult);
 const watch=testWindow.__watches.find(item=>item.id===decodeURIComponent(match[1]))!;
 watch.status=match[2]==="stop"?"stopped":"active";
 return json(watch);
}) as typeof fetch;

const onError=(message:string)=>{testWindow.__errors.push(message);};
function Harness(){
 const [deliveryReady,setDeliveryReady]=useState(true);
 useEffect(()=>{testWindow.__setDeliveryReady=setDeliveryReady;},[]);
 const state={sources:[],brief:{triggerReady:true,deliveryReady}} as unknown as State;
 return createElement(Watches,{state,onError});
}
testWindow.__watches=[
 {id:"watch-topic",kind:"watch",title:"Synthetic topic watch",sourceId:"source-1",status:"active",condition:"topic_watch",dueAt:Date.now()+3_600_000},
 {id:"watch-snapshot",kind:"watch",title:"Synthetic snapshot watch",sourceId:"source-2",status:"active",dueAt:Date.now()+3_600_000},
];
createRoot(document.getElementById("root")!).render(createElement(Harness));
