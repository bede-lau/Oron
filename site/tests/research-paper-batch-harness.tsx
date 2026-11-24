import {createElement} from "react";
import {createRoot} from "react-dom/client";
import ResearchPaperBatch from "../app/oron-research-paper-batch";

type Call={path:string;body:Record<string,unknown>};
type TestWindow=Window&{__calls:Call[];__previews:unknown[]};
const testWindow=window as unknown as TestWindow;
testWindow.__calls=[];
testWindow.__previews=[];
window.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
 const path=String(input),body=typeof init?.body==="string"?JSON.parse(init.body):{};
 testWindow.__calls.push({path,body});
 if(path!=="/api/wiki/papers/preview")throw new Error(`Unexpected request: ${path}`);
 return new Response(JSON.stringify(testWindow.__previews.shift()),{headers:{"content-type":"application/json"}});
}) as typeof fetch;
createRoot(document.getElementById("root")!).render(createElement(ResearchPaperBatch,{
 open:true,disabled:false,pages:[],onOpen:()=>{},
 onSave:async draft=>{testWindow.__calls.push({path:"save",body:draft});return {status:"created" as const,id:`note-${draft.url}`};},
}));
