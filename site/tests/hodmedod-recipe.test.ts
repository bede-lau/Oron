import assert from 'node:assert/strict';
import test from 'node:test';
import {hodmedodRecipeUrl,readHodmedodRecipe} from '../lib/oron/hodmedod-recipe';

const url='https://hodmedods.co.uk/blogs/recipes/example-recipe';
const html=`<!doctype html><html><head><title>Example</title></head><body>
<h1>Carlin Pea Stew</h1>
<table><tbody><tr><td><h4>Ingredients</h4><ul><li>500g Carlin Peas</li><li>1 &amp; 1/2 tbsp oil</li><li>Salt, to taste</li></ul></td>
<td><h4>Method</h4><ol><li>Never return the method.</li></ol><ul><li>Never return this list.</li></ul></td></tr></tbody></table>
</body></html>`;
const robots='User-agent: *\nAllow: /\n';
const textResponse=(body:string,status=200)=>new Response(body,{status,headers:{'content-type':'text/plain; charset=utf-8'}});
const htmlResponse=(body:string,status=200)=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8'}});
function fakeReader(page:Response|(()=>Response),rules:Response=textResponse(robots),onRequest?:(input:RequestInfo|URL,init?:RequestInit)=>void):typeof fetch{
 return async(input,init)=>{
  onRequest?.(input,init);
  const target=String(input);
  if(target==='https://hodmedods.co.uk/robots.txt')return rules;
  if(target===url)return typeof page==='function'?page():page;
  throw new Error('unexpected URL');
 };
}
const status=(expected:number)=>(error:unknown)=>{
 assert.equal((error as {status?:number})?.status,expected);
 return true;
};

test('accepts only canonical Hodmedod recipe URLs',()=>{
 assert.equal(hodmedodRecipeUrl(url)?.href,url);
 assert.equal(hodmedodRecipeUrl(`${url}?utm_source=student&gclid=fixture#ingredients`)?.href,url,'tracking and fragment are stripped from the projected URL');
 for(const invalid of [
  'http://hodmedods.co.uk/blogs/recipes/example-recipe',
  'https://www.hodmedods.co.uk/blogs/recipes/example-recipe',
  'https://hodmedods.co.uk.evil.example/blogs/recipes/example-recipe',
  'https://user@hodmedods.co.uk/blogs/recipes/example-recipe',
  'https://hodmedods.co.uk:444/blogs/recipes/example-recipe',
  `${url}?preview_theme_id=123`,`${url}?view=cart`,`${url}/`,
  'https://hodmedods.co.uk/blogs/recipes/Example-recipe',
  'https://hodmedods.co.uk/blogs/recipes/example%2drecipe',
  'https://hodmedods.co.uk/blogs/recipes/example--recipe',
  'https://hodmedods.co.uk/products/example-recipe',
 ])assert.equal(hodmedodRecipeUrl(invalid),null,invalid);
 assert.equal(hodmedodRecipeUrl({href:url}),null);
});

test('extracts one article title and only flat ingredients before Method',async()=>{
 const requests:{url:string;init?:RequestInit}[]=[];
 const result=await readHodmedodRecipe(new URL(url),fakeReader(htmlResponse(html),textResponse(robots),(input,init)=>requests.push({url:String(input),init})));
 assert.deepEqual(result,{title:'Carlin Pea Stew',ingredients:['500g Carlin Peas','1 & 1/2 tbsp oil','Salt, to taste']});
 assert.deepEqual(requests.map(item=>item.url),['https://hodmedods.co.uk/robots.txt',url]);
 for(const request of requests){
  assert.equal(request.init?.method,'GET');assert.equal(request.init?.redirect,'manual');assert.equal(request.init?.credentials,'omit');
  assert.equal(new Headers(request.init?.headers).get('cookie'),null);assert.match(new Headers(request.init?.headers).get('user-agent')||'',/OronWatch/);
 }
});

test('fails closed when recipe structure is missing or ambiguous',async()=>{
 for(const body of [
  html.replace('<h1>Carlin Pea Stew</h1>',''),
  html.replace('<h4>Ingredients</h4>','<h4>Ingredient</h4>'),
  html.replace('<h4>Ingredients</h4>','<h4>Ingredients</h4><h4>Ingredients</h4>'),
  html.replace('<h4>Method</h4>',''),
  html.replace('<ul><li>500g Carlin Peas</li><li>1 &amp; 1/2 tbsp oil</li><li>Salt, to taste</li></ul>','<ul><li>500g Carlin Peas<ul><li>hidden</li></ul></li></ul>'),
  html.replace('<li>Salt, to taste</li>','<li></li>'),
 ])await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(htmlResponse(body))),status(502));
});

test('robots denial, delay and unreadable policy stop before the article fetch',async()=>{
 let pages=0;
 const pageOnly=()=>{pages++;return htmlResponse(html);};
 const forbidden='User-agent: OronWatch\nDisallow: /blogs/recipes/\n';
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(pageOnly,textResponse(forbidden))),status(403));
 assert.equal(pages,0);
 const slow='User-agent: OronWatch\nCrawl-delay: 6\n';
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(pageOnly,textResponse(slow))),status(503));
 assert.equal(pages,0);
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(pageOnly,new Response('not robots',{status:503,headers:{'content-type':'text/plain'}}))),status(502));
 assert.equal(pages,0);
});

test('rejects redirects, non-HTML pages, HTTP errors and oversized HTML',async()=>{
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(htmlResponse(html,302))),status(502));
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(new Response('ok',{headers:{'content-type':'application/json'}}))),status(502));
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(htmlResponse('gone',404))),status(404));
 await assert.rejects(readHodmedodRecipe(new URL(url),fakeReader(()=>new Response('x'.repeat(500_001),{headers:{'content-type':'text/html'}}))),status(502));
});

test('reads the public Carlin stew article without returning method text',{
 skip:process.env.HODMEDOD_RECIPE_LIVE!=='1',
},async()=>{
 const result=await readHodmedodRecipe(new URL('https://hodmedods.co.uk/blogs/recipes/carlin-pea-pearl-barley-and-tomato-stew'));
 assert.equal(result.title,'Carlin Pea, Pearl Barley & Tomato Stew');
 assert.ok(result.ingredients.length>=10);
 assert.ok(result.ingredients.some(item=>/Carlin Peas/i.test(item)));
 assert.ok(result.ingredients.every(item=>!/^Cook the carlin peas/i.test(item)));
});
