import {parse, type DefaultTreeAdapterMap} from 'parse5';
import {HttpError} from './auth';
import {readBounded,robotsAllow,robotsDelayMs} from './public-page-watch';

export type HodmedodRecipe={title:string;ingredients:string[]};
type Node=DefaultTreeAdapterMap['node'];
type Element=DefaultTreeAdapterMap['element'];

const ORIGIN='https://hodmedods.co.uk';
const SLUG=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RECIPE_PATH=/^\/blogs\/recipes\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const TRACKING_QUERY_KEY=/^(?:utm_[a-z0-9_]+|gclid|fbclid|dclid|msclkid|mc_cid|mc_eid|ref|source|campaign|affiliate)$/i;
const ROBOTS_BYTES=64_000;
const PAGE_BYTES=500_000;
const TOTAL_BUDGET_MS=12_000;
const MAX_DELAY_MS=5_000;
const MAX_TITLE=180;
const MAX_INGREDIENTS=80;
const MAX_INGREDIENT_LENGTH=240;
const MAX_INGREDIENT_TEXT=10_000;
const BAD_TEXT=/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;

function fail(status:number,message:string):HttpError{return new HttpError(status,message);}

/** Accept only Hodmedod's canonical public recipe article URL. */
export function hodmedodRecipeUrl(input:unknown):URL|null{
 let raw:string;
 if(input instanceof URL)raw=input.href;
 else if(typeof input==='string')raw=input;
 else return null;
 if(raw.length>2048||/[\u0000-\u0020\u007f]/u.test(raw))return null;
 let url:URL;
 try{url=new URL(raw);}catch{return null;}
 const match=url.pathname.match(RECIPE_PATH);
 if(url.protocol!=='https:'||url.hostname!=='hodmedods.co.uk'||url.username||url.password||url.port||!match||!SLUG.test(match[1]))return null;
 if([...url.searchParams.keys()].some(key=>!TRACKING_QUERY_KEY.test(key)))return null;
 const canonical=`${ORIGIN}${url.pathname}`;
 if(raw.split(/[?#]/u,1)[0]!==canonical)return null;
 return new URL(canonical);
}

function childNodes(node:Node):Node[]{return 'childNodes'in node?node.childNodes:[];}
function isElement(node:Node):node is Element{return 'tagName'in node;}
function textContent(node:Node):string{
 if(node.nodeName==='#text')return (node as DefaultTreeAdapterMap['textNode']).value;
 if(isElement(node)&&['script','style','noscript','svg'].includes(node.tagName))return '';
 return childNodes(node).map(textContent).join(' ');
}
function walk(root:Node):Node[]{const result:Node[]=[];const visit=(node:Node)=>{result.push(node);for(const child of childNodes(node))visit(child);};visit(root);return result;}
function cleanText(value:string,max:number):string|null{
 const text=value.replace(/\s+/gu,' ').trim();
 if(!text||text.length>max||BAD_TEXT.test(text))return null;
 return text;
}
function headingText(node:Node):string{return textContent(node).replace(/\s+/gu,' ').trim().toLocaleLowerCase('en-GB');}
function nearestCell(node:Node):Node|null{
 let current:Node|null='parentNode'in node?node.parentNode:null;
 while(current){if(isElement(current)&&current.tagName==='td')return current;current='parentNode'in current?current.parentNode:null;}
 return null;
}
function nestedList(node:Node):boolean{return childNodes(node).some(child=>isElement(child)&&['ul','ol'].includes(child.tagName)||nestedList(child));}

function extractRecipe(html:string):HodmedodRecipe{
 const document=parse(html),ordered=walk(document);
 const h1s=ordered.filter(node=>isElement(node)&&node.tagName==='h1'&&cleanText(textContent(node),MAX_TITLE));
 if(h1s.length!==1)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 const title=cleanText(textContent(h1s[0]),MAX_TITLE);
 if(!title)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 const titleAt=ordered.indexOf(h1s[0]);
 const headings=ordered.filter((node,index)=>index>titleAt&&isElement(node)&&/^h[1-6]$/.test(node.tagName));
 const ingredientHeadings=headings.filter(node=>headingText(node)==='ingredients');
 const methodHeadings=headings.filter(node=>headingText(node)==='method');
 if(ingredientHeadings.length!==1||methodHeadings.length!==1)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 const ingredientHeading=ingredientHeadings[0],methodHeading=methodHeadings[0];
 const ingredientAt=ordered.indexOf(ingredientHeading),methodAt=ordered.indexOf(methodHeading);
 const cell=nearestCell(ingredientHeading);
 if(!cell||methodAt<=ingredientAt)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 const lists=ordered.slice(ingredientAt+1,methodAt).filter(node=>isElement(node)&&node.tagName==='ul'&&nearestCell(node)===cell);
 if(!lists.length)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 const ingredients:string[]=[];
 for(const list of lists){
  if(nestedList(list))throw fail(502,'Hodmedod’s ingredient list uses an unsupported structure.');
  const items=childNodes(list).filter(node=>isElement(node)&&node.tagName==='li');
  for(const item of items){
   const value=cleanText(textContent(item),MAX_INGREDIENT_LENGTH);
   if(!value)throw fail(502,'Hodmedod’s ingredient list contains an unsupported item.');
   ingredients.push(value);
   if(ingredients.length>MAX_INGREDIENTS||ingredients.reduce((size,line)=>size+line.length,0)>MAX_INGREDIENT_TEXT)throw fail(502,'Hodmedod’s ingredient list is too large to review.');
  }
 }
 if(!ingredients.length)throw fail(502,'Hodmedod’s recipe page did not contain one clear title and ingredient list.');
 return {title,ingredients};
}

function requestOptions(deadline:number):RequestInit{
 const remaining=deadline-Date.now();
 if(remaining<=0)throw fail(503,'Hodmedod’s recipe page took too long to check.');
 return {method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',headers:{'User-Agent':'OronWatch','Accept':'text/html, text/plain;q=0.9'},signal:AbortSignal.timeout(remaining)};
}

async function waitForDelay(delayMs:number,deadline:number):Promise<void>{
 if(delayMs<0||delayMs>MAX_DELAY_MS||Date.now()+delayMs>=deadline)throw fail(503,'Hodmedod’s recipe page requires a longer wait than this check allows.');
 if(delayMs)await new Promise<void>(resolve=>setTimeout(resolve,delayMs));
}

async function readRobots(url:URL,fetcher:typeof fetch,deadline:number):Promise<number>{
 let response:Response;
 try{response=await fetcher(`${url.origin}/robots.txt`,requestOptions(deadline));}
 catch(error){if(error instanceof HttpError)throw error;throw fail(502,'Hodmedod’s public access rules could not be checked.');}
 if(response.status===404||response.status===410){await response.body?.cancel();return 0;}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw fail(502,'Hodmedod’s public access rules could not be checked.');}
 if(!response.ok||!(response.headers.get('content-type')||'').toLowerCase().startsWith('text/')){await response.body?.cancel();throw fail(502,'Hodmedod’s public access rules could not be checked.');}
 let rules:string;
 try{rules=await readBounded(response,ROBOTS_BYTES);}catch{throw fail(502,'Hodmedod’s public access rules could not be checked.');}
 if(!robotsAllow(rules,url.pathname))throw fail(403,'Hodmedod’s robots policy does not allow this recipe read.');
 let delay:number;
 try{delay=robotsDelayMs(rules);}catch{throw fail(502,'Hodmedod’s public access rules could not be interpreted.');}
 return delay;
}

/** Read only the public recipe title and flat ingredient list, never the method. */
export async function readHodmedodRecipe(input:URL,fetcher:typeof fetch=fetch):Promise<HodmedodRecipe>{
 const url=hodmedodRecipeUrl(input);
 if(!url)throw fail(400,'Choose a canonical Hodmedod’s recipe page.');
 const deadline=Date.now()+TOTAL_BUDGET_MS;
 const delay=await readRobots(url,fetcher,deadline);
 await waitForDelay(delay,deadline);
 let response:Response;
 try{response=await fetcher(url,requestOptions(deadline));}
 catch(error){if(error instanceof HttpError)throw error;throw fail(502,'Hodmedod’s recipe page could not be read.');}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw fail(502,'Hodmedod’s recipe page could not be read without a redirect.');}
 if(response.status===404||response.status===410){await response.body?.cancel();throw fail(404,'This Hodmedod’s recipe page is no longer available.');}
 if(response.status===429){await response.body?.cancel();throw fail(429,'Hodmedod’s recipe page is temporarily rate limited.');}
 if(!response.ok){await response.body?.cancel();throw fail(502,'Hodmedod’s recipe page could not be read.');}
 const contentType=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(contentType!=='text/html'){await response.body?.cancel();throw fail(502,'Hodmedod’s recipe page did not return public HTML.');}
 let html:string;
 try{html=await readBounded(response,PAGE_BYTES);}catch{throw fail(502,'Hodmedod’s recipe page is too large or could not be read.');}
 if(Date.now()>deadline)throw fail(503,'Hodmedod’s recipe page took too long to check.');
 return extractRecipe(html);
}
