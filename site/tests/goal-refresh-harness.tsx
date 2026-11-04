import {createElement,useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {act} from "react";
import {Goals} from "../app/oron-goals";
import {ConfirmProvider} from "../app/oron-ui";

type PendingGoalRequest={method:string;body?:BodyInit|null;resolve:(value:unknown)=>void};
type TestWindow=Window&{__goalRequests:PendingGoalRequest[];__setGoalsActive:(active:boolean)=>void;__setTimeZone:(timeZone:string)=>void;__unmountGoals:()=>void;__act:(operation:()=>void|Promise<void>)=>Promise<void>;__errors:string[]};
 (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const testWindow=window as unknown as TestWindow;
testWindow.__goalRequests=[];
testWindow.__errors=[];
window.fetch=((input:RequestInfo|URL,init?:RequestInit)=>{
 if(!["/api/goals","/api/goals/goal-1"].includes(String(input)))throw new Error(`Unexpected request: ${String(input)}`);
 return new Promise<Response>(resolve=>testWindow.__goalRequests.push({method:init?.method??"GET",body:init?.body,resolve:value=>resolve(new Response(JSON.stringify(value),{headers:{"content-type":"application/json"}}))}));
}) as typeof fetch;

const root=createRoot(document.getElementById("root")!);
function Harness(){
 const [active,setActive]=useState(true);
 const [timeZone,setTimeZone]=useState("Europe/London");
 useEffect(()=>{testWindow.__setGoalsActive=setActive;testWindow.__setTimeZone=setTimeZone;},[setActive,setTimeZone]);
 return createElement(ConfirmProvider,null,createElement(Goals,{active,timeZone,onError:message=>{testWindow.__errors.push(message);},deliveryReady:true,triggerReady:true}));
}
testWindow.__act=async operation=>{await act(async()=>{await operation();});};
testWindow.__unmountGoals=()=>{void act(()=>{root.unmount();});};
void act(()=>{root.render(createElement(Harness));});
