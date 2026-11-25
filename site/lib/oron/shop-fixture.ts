// A simulated merchant for testing the whole shopping journey without a real shop, account or charge.
// Three skins: `standard` (Oron's own test shop: structured product data), `amazon` (Amazon-style markup that
// refuses non-browser reads) and `temu` (sign-in wall on search, item pages that show a price only to a browser
// session the shopper signed in to themselves). Orders are records in the owner's own storage. Nothing is paid.
import type {MerchantProfile} from '../../browser-companion/shopping.mjs';
import type {ShopMerchant} from './shopping';

export type FixtureSkin='standard'|'amazon'|'temu';
type Variant={id:string;label:string;price:number;stock:boolean};
type Product={sku:string;goods:string;title:string;description:string;material:string;optionName:string;variants:Variant[];currency:'GBP'|'USD'|'';delivery:{kind:'free'|'paid'|'threshold'|'unknown';amount?:number;min?:number};listPrice?:number;instalments?:number};
export type FixtureScenario={prices?:Record<string,number>;soldOut?:string[];challenge?:('search'|'product'|'cart')[];login?:('search'|'product')[];cartSwap?:boolean;/** The basket shows the product price times this, as when a store adds tax only in the basket. */cartMarkup?:number;/** The basket page leaves these out, as some real baskets do. */cartHide?:('quantity'|'variant')[];failures?:Record<string,number>};
type Line={sku:string;variant:string;title:string;label:string;price:number;quantity:number};
type State={cart:Line[];orders:{id:string;lines:Line[];total:number;delivery:number;status:'confirmed';placedAt:number}[];scenario:FixtureScenario};
export const FIXTURE_CATALOG:Product[]=[
 {sku:'B0FIXCT2PK',goods:'603700000000001',title:'Everyday 100% Cotton Bath Towels, Pack of 2',description:'Soft ring-spun 100% cotton bath towels, 500 gsm. Machine washable.',material:'100% cotton',optionName:'Size',variants:[{id:'bath',label:'Bath towel 70x140cm',price:9.5,stock:true},{id:'sheet',label:'Bath sheet 90x150cm',price:14,stock:true},{id:'jumbo',label:'Jumbo sheet 100x180cm',price:19,stock:false}],currency:'GBP',delivery:{kind:'paid',amount:2.99},listPrice:15,instalments:3},
 {sku:'B0FIXMF001',goods:'603700000000002',title:'Quick Dry Microfibre Bath Towel',description:'Lightweight microfibre towel that dries fast.',material:'microfibre',optionName:'',variants:[{id:'one',label:'70x140cm',price:4,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXCTOOS',goods:'603700000000003',title:'Budget Cotton Bath Towel',description:'A plain 100% cotton bath towel, 70x140cm.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'70x140cm',price:3.5,stock:false}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXCT001',goods:'603700000000004',title:'Soft Cotton Bath Towel 70x140cm',description:'Single bath towel in 100% cotton terry.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'70x140cm',price:6.25,stock:true}],currency:'GBP',delivery:{kind:'unknown'}},
 {sku:'B0FIXCTUSD',goods:'603700000000005',title:'Imported Cotton Bath Towel',description:'100% cotton bath towel shipped from overseas.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'27x54in',price:5,stock:true}],currency:'USD',delivery:{kind:'unknown'}},
 {sku:'B0FIXRAIL1',goods:'603700000000006',title:'Chrome Bath Towel Rail',description:'Wall mounted rail in stainless steel.',material:'stainless steel',optionName:'',variants:[{id:'one',label:'60cm',price:7,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXHAND1',goods:'603700000000007',title:'Cotton Hand Towel',description:'100% cotton hand towel 50x90cm.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'50x90cm',price:2,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXCT4PK',goods:'603700000000008',title:'Hotel Cotton Bath Towels, Pack of 4',description:'Heavy 600 gsm 100% cotton bath towels, 70x140cm.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'70x140cm',price:18,stock:true}],currency:'GBP',delivery:{kind:'threshold',min:25}},
 {sku:'B0FIXGYM01',goods:'603700000000010',title:'Microfibre Sports Towel',description:'Lightweight microfibre towel. Fast drying and compact, ideal for the gym or swimming.',material:'microfibre',optionName:'',variants:[{id:'one',label:'40x80cm',price:5.5,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXGYM02',goods:'603700000000011',title:'Quick Dry Cotton Gym Towel',description:'100% cotton terry gym towel with a quick dry weave.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'40x80cm',price:4,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXGYM03',goods:'603700000000012',title:'Gym Towel',description:'A towel for workouts.',material:'',optionName:'',variants:[{id:'one',label:'40x80cm',price:3,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXMUG01',goods:'603700000000013',title:'Stainless Steel Travel Mug 450ml',description:'Double wall vacuum body keeps drinks hot for 6 hours. Leak-proof lid. Plastic-free construction.',material:'stainless steel',optionName:'',variants:[{id:'one',label:'450ml',price:12,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXMUG02',goods:'603700000000014',title:'Plastic Travel Mug',description:'Insulated and leakproof travel mug with a lightweight plastic body.',material:'plastic',optionName:'',variants:[{id:'one',label:'400ml',price:5,stock:true}],currency:'GBP',delivery:{kind:'free'}},
 {sku:'B0FIXNOCUR',goods:'603700000000009',title:'Market Cotton Bath Towel',description:'100% cotton bath towel 70x140cm.',material:'100% cotton',optionName:'',variants:[{id:'one',label:'70x140cm',price:3,stock:true}],currency:'',delivery:{kind:'unknown'}},
];
const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]!);
const SIGN:Record<string,string>={GBP:'£',USD:'$','':''};
const money=(amount:number,currency:string)=>`${SIGN[currency]??''}${amount.toFixed(2)}`;
const slug=(title:string)=>title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');

/** The selectors and addresses Oron and the companion use for a fixture shop at `origin + base`. */
export function fixtureMerchant(origin:string,base:string,skin:FixtureSkin,name:string,id=`fixture:${skin}:${new URL(origin).host}${base}`):ShopMerchant{
 const host=new URL(origin).host,root=origin+base;
 const standard:MerchantProfile={id,name,hosts:[host],currency:'GBP',search:`${root}/?q={query}`,product:`^${base}/p/([A-Z0-9]{10})$`,canonical:'',cartUrl:`${root}/cart`,
  slots:{title:['[data-shop="title"]'],price:['[data-shop="price"]'],listPrice:['[data-shop="was"]'],availability:['[data-shop="stock"]'],delivery:['[data-shop="delivery"]'],details:['[data-shop="details"]'],instalment:['[data-shop="instalment"]'],addToCart:['button[data-oron-add-to-cart]']},
  results:{card:'li[data-shop="result"]',link:'a',title:'a',price:'[data-shop="result-price"]'},cart:{line:'[data-shop="line"]',title:'[data-shop="line-title"]',price:'[data-shop="line-price"]',quantity:'[data-shop="line-qty"]',variant:'[data-shop="line-variant"]',total:'[data-shop="total"]'}};
 const amazon:MerchantProfile={id,name,hosts:[host],currency:'GBP',search:`${root}/s?k={query}`,product:`^${base}/(?:[^/]+/)?(?:dp|gp/product)/([A-Z0-9]{10})(?:[/?]|$)`,canonical:`${root}/dp/{1}`,cartUrl:`${root}/gp/cart/view.html`,
  slots:{title:['#productTitle'],price:['#corePriceDisplay_desktop_feature_div .priceToPay','#corePrice_feature_div .a-price'],listPrice:['#corePriceDisplay_desktop_feature_div .basisPrice .a-text-price'],availability:['#availability','#outOfStock'],delivery:['#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE','#deliveryBlockMessage'],details:['#productOverview_feature_div','#feature-bullets'],instalment:['#installmentCalculator_feature_div'],addToCart:['#add-to-cart-button']},
  results:{card:'div[data-component-type="s-search-result"][data-asin]',link:'a[href*="/dp/"]',title:'h2',price:'.a-price'},
  variants:{group:"#twister .a-row[id^='variation_']",name:'label, .a-form-label',value:'li',selected:'.swatchSelect',unavailable:'.swatchUnavailable',urlAttr:'data-dp-url'},
  cart:{line:'div.sc-list-item[data-asin]',title:'.sc-product-title',price:'.sc-product-price',quantity:'.sc-quantity-textfield',variant:'.sc-product-variation',total:'#sc-subtotal-amount-activecart'}};
 const temu:MerchantProfile={id,name,hosts:[host],currency:'GBP',search:`${root}/search_result.html?search_key={query}`,product:`^${base}/[^/]*-g-(\\d{6,})\\.html$`,canonical:'',cartUrl:`${root}/cart.html`,
  slots:{title:['h1'],price:[],listPrice:[],availability:[],delivery:[],details:[],instalment:[],addToCart:[]},results:{card:"a[href*='-g-'][href$='.html']",link:'',title:'',price:''}};
 const profile=skin==='amazon'?amazon:skin==='temu'?temu:standard;
 const limitation=skin==='standard'?'Oron’s own simulated shop. Orders are test records and nothing is charged.':skin==='amazon'?'Simulated Amazon-style shop: refuses plain server reads, so it is read in the paired browser.':'Simulated Temu-style shop: search needs a sign-in, items come from public search, prices only from a page the shopper’s own browser shows.';
 return {id,name,host,origin,profile,searchUrl:profile.search,limitation,cartUrl:profile.cartUrl,canAddToCart:skin!=='temu'};
}

export function shopFixture(database:D1Database,options:{origin:string;base:string;skin:FixtureSkin;name:string;catalog?:Product[];now?:()=>number}){
 const {base,skin,name}=options,catalog=options.catalog??FIXTURE_CATALOG,clock=options.now??Date.now;
 const shopId=`${skin}:${base}:${new URL(options.origin).host}`;
 const load=async(owner:string):Promise<{id:string;raw:string;state:State}>=>{
  const row=await database.prepare("SELECT id,data FROM records WHERE owner=? AND kind='shop-fixture-state' AND json_extract(data,'$.shopId')=? LIMIT 1").bind(owner,shopId).first<{id:string;data:string}>();
  if(row){const data=JSON.parse(row.data);return {id:row.id,raw:row.data,state:{cart:data.cart??[],orders:data.orders??[],scenario:data.scenario??{}}};}
  const id=crypto.randomUUID(),state:State={cart:[],orders:[],scenario:{}},raw=JSON.stringify({shopId,...state});
  await database.prepare('INSERT INTO records(id,owner,kind,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(id,owner,'shop-fixture-state',raw,clock(),clock()).run();
  return {id,raw,state};
 };
 /** Compare-and-swap so a double submit cannot add twice or place two orders from one cart. */
 const save=async(owner:string,id:string,previous:string,state:State)=>{const changed=await database.prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='shop-fixture-state' AND id=? AND data=?").bind(JSON.stringify({shopId,...state}),clock(),owner,id,previous).run();return !!changed.meta.changes;};
 const priceOf=(state:State,product:Product,variant:Variant)=>state.scenario.prices?.[`${product.sku}:${variant.id}`]??state.scenario.prices?.[product.sku]??variant.price;
 const inStock=(state:State,product:Product,variant:Variant)=>variant.stock&&!state.scenario.soldOut?.includes(product.sku)&&!state.scenario.soldOut?.includes(`${product.sku}:${variant.id}`);
 const productUrl=(product:Product,variant?:string)=>(skin==='amazon'?`${base}/${slug(product.title)}/dp/${product.sku}`:skin==='temu'?`${base}/${slug(product.title)}-g-${product.goods}.html`:`${base}/p/${product.sku}`)+(variant&&product.variants.length>1?`?v=${variant}`:'');
 const deliveryText=(product:Product)=>product.delivery.kind==='free'?'FREE delivery':product.delivery.kind==='paid'?`Delivery ${money(product.delivery.amount!,product.currency)}`:product.delivery.kind==='threshold'?`Free delivery on orders over ${money(product.delivery.min!,product.currency)}`:'';
 const deliveryCost=(lines:Line[])=>{let cost=0;const subtotal=lines.reduce((sum,line)=>sum+line.price*line.quantity,0);for(const line of lines){const delivery=catalog.find(item=>item.sku===line.sku)?.delivery;if(delivery?.kind==='paid')cost=Math.max(cost,delivery.amount!);else if(delivery?.kind==='threshold'&&subtotal<delivery.min!)cost=Math.max(cost,3.99);else if(delivery?.kind==='unknown')cost=Math.max(cost,1.99);}return cost;};
 const page=(title:string,body:string,status=200,head='')=>new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>${head}<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1c1b19}a{color:#0b57d0}ul{padding-left:1.1rem}button,select,input{font:inherit;padding:.4rem .7rem}.note{background:#fff7d6;padding:.5rem .75rem;border-radius:8px}del{color:#777}</style></head><body><p class="note">${skin==='standard'?'Oron test shop. Simulated: nothing here is real and nothing is charged.':'Simulated merchant for tests.'}</p><p><a href="${base}/">${escape(name)}</a> · <a href="${skin==='amazon'?`${base}/gp/cart/view.html`:skin==='temu'?`${base}/cart.html`:`${base}/cart`}">Basket</a></p>${body}</body></html>`,{status,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 const redirect=(location:string)=>new Response(null,{status:303,headers:{Location:location,'Cache-Control':'no-store'}});
 const challenge=()=>page('Security verification',`<h1>Security verification</h1><p>Verify that you are human to continue.</p><div data-oron-challenge="captcha"></div>`);
 const login=()=>page(`${name} | Login`,`<h1>Sign in</h1><form method="get" action="${base}/login.html"><label>Email<input name="email" type="email"></label><label>Password<input name="pw" type="password"></label></form>`);
 const find=(sku:string)=>catalog.find(item=>item.sku===sku||item.goods===sku);
 const search=(state:State,query:string)=>{const words=query.toLowerCase().split(/\s+/).map(word=>word.replace(/s$/,'')).filter(word=>word.length>2);return catalog.filter(product=>!words.length||words.filter(word=>`${product.title} ${product.description}`.toLowerCase().includes(word)).length>=Math.ceil(words.length/2));};
 function searchPage(state:State,query:string){
  const found=search(state,query);
  const form=`<form method="get" action="${base}/${skin==='amazon'?'s':''}"><input name="${skin==='amazon'?'k':'q'}" value="${escape(query)}" aria-label="Search"><button>Search</button></form>`;
  if(skin==='amazon')return page(`${name} : ${query}`,`${form}<div class="s-main-slot">${found.map(product=>`<div data-component-type="s-search-result" data-asin="${product.sku}"><h2><a href="${productUrl(product)}/ref=sr_1_1?keywords=${encodeURIComponent(query)}&qid=1">${escape(product.title)}</a></h2><span class="a-price"><span class="a-offscreen">${money(priceOf(state,product,product.variants[0]),product.currency)}</span></span></div>`).join('')}</div>`);
  const list={'@context':'https://schema.org','@type':'ItemList',itemListElement:found.map((product,index)=>({'@type':'ListItem',position:index+1,url:options.origin+productUrl(product),name:product.title}))};
  return page(`Search results for "${query}" | ${name}`,`<h1>${query?`Results for “${escape(query)}”`:'All products'}</h1>${form}<ul>${found.map(product=>`<li data-shop="result"><a href="${productUrl(product)}">${escape(product.title)}</a> <span data-shop="result-price">${product.variants.length>1?'from ':''}${money(Math.min(...product.variants.map(variant=>priceOf(state,product,variant))),product.currency)}</span></li>`).join('')||'<li>No products found</li>'}</ul>`,200,`<script type="application/ld+json">${JSON.stringify(list).replace(/</g,'\\u003c')}</script>`);
 }
 function productPage(state:State,product:Product,variantId:string,request:Request){
  const variant=product.variants.find(item=>item.id===variantId)??product.variants[0],price=priceOf(state,product,variant),stock=inStock(state,product,variant),cur=product.currency;
  const was=product.listPrice?`<del>${money(product.listPrice,cur)}</del>`:'',instalment=product.instalments?`or ${product.instalments} interest-free payments of ${money(price/product.instalments,cur)}`:'';
  const add=`<form method="post" action="${skin==='amazon'?`${base}/gp/cart/add`:`${base}/cart`}"><input type="hidden" name="sku" value="${product.sku}"><input type="hidden" name="v" value="${variant.id}">`;
  if(skin==='amazon'){
   const twister=product.variants.length>1?`<div id="twister"><div class="a-row" id="variation_size_name"><label class="a-form-label">${escape(product.optionName)}:</label><ul>${product.variants.map(item=>`<li class="${item.id===variant.id?'swatchSelect':inStock(state,product,item)?'swatchAvailable':'swatchUnavailable'}" title="Click to select ${escape(item.label)}" data-dp-url="${productUrl(product,item.id)}"><a href="${productUrl(product,item.id)}">${escape(item.label)}</a></li>`).join('')}</ul></div></div>`:'';
   return page(`${product.title} : ${name}`,`<div id="dp"><span id="productTitle">${escape(product.title)}</span><div id="corePriceDisplay_desktop_feature_div"><span class="a-price priceToPay"><span class="a-offscreen">${money(price,cur)}</span><span aria-hidden="true"><span class="a-price-symbol">${SIGN[cur]}</span><span class="a-price-whole">${Math.floor(price)}<span class="a-price-decimal">.</span></span><span class="a-price-fraction">${price.toFixed(2).split('.')[1]}</span></span></span>${product.listPrice?`<span class="basisPrice">RRP: <span class="a-price a-text-price"><span>${money(product.listPrice,cur)}</span></span></span>`:''}</div>${instalment?`<div id="installmentCalculator_feature_div">${instalment}</div>`:''}<div id="availability"><span>${stock?'In stock':'Currently unavailable.'}</span></div>${deliveryText(product)?`<div id="deliveryBlockMessage">${escape(deliveryText(product))}</div>`:''}${twister}<div id="feature-bullets"><ul><li>${escape(product.description)}</li><li>Material: ${escape(product.material)}</li></ul></div>${stock?`${add}<input type="submit" id="add-to-cart-button" value="Add to Basket"></form><form method="get" action="${base}/buy-now"><input type="submit" id="buy-now-button" value="Buy Now"></form>`:''}</div>`);
  }
  if(skin==='temu'){
   // Hashed class names and no structured price, like the real site. Reference price, instalments and a
   // minimum-order shipping line sit right next to the payable price.
   return page(`${product.title} - ${name}`,`<main><h1>${escape(product.title)}</h1><div class="_1a2b3c"><span class="_x9">${stock?'':'Sold out '}</span><span class="_p1">${money(price,cur)}</span> <span class="_p2" style="text-decoration:line-through">${money(product.listPrice??price*2,cur)}</span> <span class="_p3">RRP ${money(product.listPrice??price*2,cur)}</span></div><div class="_k1">4 interest-free payments of ${money(price/4,cur)} with Klarna</div><div class="_s1">Free shipping · min. order ${money(10,cur)}</div><div class="_d1">${escape(product.description)} Material: ${escape(product.material)}. ${escape(variant.label)}</div></main>`,200,`<meta property="og:type" content="product"><meta property="og:title" content="${escape(product.title)}">`);
  }
  const ld={'@context':'https://schema.org','@type':'Product',name:product.title,description:product.description,material:product.material,sku:product.sku,offers:product.variants.map(item=>({'@type':'Offer',sku:item.id,name:item.label,url:options.origin+productUrl(product,item.id),price:priceOf(state,product,item).toFixed(2),...(cur?{priceCurrency:cur}:{}),availability:`https://schema.org/${inStock(state,product,item)?'InStock':'OutOfStock'}`}))};
  const select=product.variants.length>1?`<form method="get" action="${base}/p/${product.sku}"><label>${escape(product.optionName)} <select name="v" onchange="this.form.submit()">${product.variants.map(item=>`<option value="${item.id}"${item.id===variant.id?' selected':''}${inStock(state,product,item)?'':' disabled'}>${escape(item.label)}</option>`).join('')}</select></label></form>`:'';
  void request;
  return page(`${product.title} | ${name}`,`<main><h1 data-shop="title">${escape(product.title)}</h1><p><strong data-shop="price">${money(price,cur)}</strong> <span data-shop="was">${was}</span></p>${instalment?`<p data-shop="instalment">${instalment}</p>`:''}<p data-shop="stock">${stock?'In stock':'Out of stock'}</p>${deliveryText(product)?`<p data-shop="delivery">${escape(deliveryText(product))}</p>`:''}${select}<div data-shop="details"><p>${escape(product.description)}</p><p>Material: ${escape(product.material)}</p><p>${product.variants.length>1?'':escape(variant.label)}</p></div>${stock?`${add}<button type="submit" data-oron-add-to-cart>Add to basket</button></form>`:''}</main>`,200,`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g,'\\u003c')}</script>`);
 }
 function cartPage(state:State){
  const hide=(part:'quantity'|'variant')=>!!state.scenario.cartHide?.includes(part);
  const cur='GBP',subtotal=state.cart.reduce((sum,line)=>sum+line.price*line.quantity,0);
  if(skin==='amazon')return page(`${name} Shopping Basket`,`<h1>Shopping Basket</h1>${state.cart.map(line=>`<div class="sc-list-item" data-asin="${line.sku}"><span class="sc-product-title">${escape(line.title)}</span> ${hide('variant')?'':`<span class="sc-product-variation">${escape(line.label)}</span>`} <span class="sc-product-price">${money(line.price,cur)}</span> ${hide('quantity')?'':`<input class="sc-quantity-textfield" value="${line.quantity}" readonly aria-label="Quantity">`}</div>`).join('')||'<p>Your basket is empty</p>'}<p>Subtotal <span id="sc-subtotal-amount-activecart">${money(subtotal,cur)}</span></p>${state.cart.length?`<p><a href="${base}/checkout">Proceed to Checkout</a></p>`:''}`);
  return page(`Basket | ${name}`,`<h1>Basket</h1>${state.cart.map(line=>`<div data-shop="line" data-sku="${line.sku}"><span data-shop="line-title">${escape(line.title)}</span>${hide('variant')?'':` · <span data-shop="line-variant">${escape(line.label)}</span>`} · <span data-shop="line-price">${money(line.price,cur)}</span>${hide('quantity')?'':` × <span data-shop="line-qty">${line.quantity}</span>`}</div>`).join('')||'<p>Your basket is empty</p>'}<p>Subtotal <strong data-shop="total">${money(subtotal,cur)}</strong></p>${state.cart.length?`<p><a href="${base}/checkout" data-shop="checkout">Go to checkout</a></p>`:''}`);
 }
 async function handle(owner:string,request:Request):Promise<Response>{
  const url=new URL(request.url);if(!url.pathname.startsWith(base))return page('Not found','<h1>Not found</h1>',404);
  const path=url.pathname.slice(base.length).replace(/\/$/,'')||'/',browser=request.headers.get('sec-fetch-dest')==='document'||request.headers.get('x-fixture-browser')==='1';
  const loaded=await load(owner),{id,raw}=loaded;let state=loaded.state;
  const failing=(kind:string)=>{const left=state.scenario.failures?.[kind]??0;if(left<=0)return false;state={...state,scenario:{...state.scenario,failures:{...state.scenario.failures,[kind]:left-1}}};return true;};
  if(path==='/scenario'&&request.method==='POST'){const input=await request.json() as FixtureScenario&{reset?:boolean};const next:State=input.reset?{cart:[],orders:[],scenario:{}}:{...state,scenario:{prices:input.prices,soldOut:input.soldOut,challenge:input.challenge,login:input.login,cartSwap:input.cartSwap,cartMarkup:typeof input.cartMarkup==='number'&&input.cartMarkup>0&&input.cartMarkup<10?input.cartMarkup:undefined,cartHide:input.cartHide,failures:input.failures}};await save(owner,id,raw,next);return Response.json({ok:true});}
  if(path==='/state'&&request.method==='GET')return Response.json({cart:state.cart,orders:state.orders,scenario:state.scenario});
  if(path==='/login.html')return login();
  if(request.method==='GET'&&(path==='/'||path==='/s'||path==='/search_result.html')){
   if(skin==='amazon'&&!browser)return new Response('',{status:202});
   if(skin==='temu'||state.scenario.login?.includes('search'))return redirect(`${base}/login.html?from=${encodeURIComponent(url.pathname+url.search)}`);
   if(state.scenario.challenge?.includes('search'))return challenge();
   if(failing('search')){await save(owner,id,raw,state);return page('Error','<h1>Something went wrong</h1>',500);}
   return searchPage(state,url.searchParams.get('q')??url.searchParams.get('k')??'');
  }
  const productMatch=skin==='amazon'?path.match(/^\/(?:[^/]+\/)?dp\/([A-Z0-9]{10})(?:\/|$)/):skin==='temu'?path.match(/-g-(\d{6,})\.html$/):path.match(/^\/p\/([A-Z0-9]{10})$/);
  if(request.method==='GET'&&productMatch){
   const product=find(productMatch[1]);if(!product)return page('Page not found',`<h1>Sorry, we couldn’t find that page</h1>`,404);
   if(skin==='amazon'&&!browser)return new Response('',{status:202});
   if(state.scenario.challenge?.includes('product'))return challenge();
   if(failing('product')){await save(owner,id,raw,state);return page('Error','<h1>Something went wrong</h1>',500);}
   if(skin==='temu'){
    if(!browser)return page(`${product.title} - ${name}`,`<main><h1>${escape(product.title)}</h1></main>`,200,`<meta property="og:type" content="product"><meta property="og:title" content="${escape(product.title)}">`);
    if(!/(?:^|;\s*)fixture_signed_in=1/.test(request.headers.get('cookie')??''))return redirect(`${base}/login.html?from=${encodeURIComponent(url.pathname)}`);
   }
   if(state.scenario.login?.includes('product'))return redirect(`${base}/login.html`);
   return productPage(state,product,url.searchParams.get('v')??'',request);
  }
  if(request.method==='POST'&&(path==='/cart'||path==='/gp/cart/add')){
   const form=await request.formData(),product=find(String(form.get('sku')??''));let variant=product?.variants.find(item=>item.id===String(form.get('v')??''))??product?.variants[0];
   if(!product||!variant||!inStock(state,product,variant))return page('Unavailable','<h1>That item is unavailable</h1>',409);
   // Scenario: the shop puts a different option in the basket than the one on the page.
   if(state.scenario.cartSwap)variant=product.variants.find(item=>item.id!==variant!.id)??{...variant,price:variant.price+1.5};
   const price=Math.round((state.scenario.cartSwap&&product.variants.length===1?variant.price:priceOf(state,product,variant))*(state.scenario.cartMarkup??1)*100)/100,existing=state.cart.find(line=>line.sku===product.sku&&line.variant===variant!.id);
   const cart=existing?state.cart.map(line=>line===existing?{...line,quantity:line.quantity+1,price}:line):[...state.cart,{sku:product.sku,variant:variant.id,title:product.title,label:variant.label,price,quantity:1}];
   await save(owner,id,raw,{...state,cart});
   return redirect(skin==='amazon'?`${base}/gp/cart/view.html`:`${base}/cart`);
  }
  if(request.method==='GET'&&(path==='/cart'||path==='/gp/cart/view.html'||path==='/cart.html')){if(state.scenario.challenge?.includes('cart'))return challenge();return cartPage(state);}
  if(request.method==='POST'&&path==='/cart/clear'){await save(owner,id,raw,{...state,cart:[]});return redirect(`${base}/cart`);}
  if(request.method==='GET'&&path==='/checkout'){
   if(!state.cart.length)return redirect(`${base}/cart`);
   const subtotal=state.cart.reduce((sum,line)=>sum+line.price*line.quantity,0),delivery=deliveryCost(state.cart);
   return page(`Checkout | ${name}`,`<h1>Checkout</h1><ul>${state.cart.map(line=>`<li>${escape(line.title)} (${escape(line.label)}) × ${line.quantity}: ${money(line.price*line.quantity,'GBP')}</li>`).join('')}</ul><p>Delivery: ${money(delivery,'GBP')}</p><p>Total to pay: <strong data-shop="checkout-total">${money(subtotal+delivery,'GBP')}</strong></p><p>Simulated payment step. No card is asked for and nothing is charged.</p><form method="post" action="${base}/order"><button type="submit" data-shop="place-order">Place test order (no charge)</button></form>`);
  }
  if(request.method==='POST'&&path==='/order'){
   if(!state.cart.length){const last=state.orders[state.orders.length-1];return last?redirect(`${base}/order/${last.id}`):redirect(`${base}/cart`);}
   const subtotal=state.cart.reduce((sum,line)=>sum+line.price*line.quantity,0),delivery=deliveryCost(state.cart);
   const order={id:`TEST-${crypto.randomUUID().slice(0,8).toUpperCase()}`,lines:state.cart,total:Math.round((subtotal+delivery)*100)/100,delivery,status:'confirmed' as const,placedAt:clock()};
   // If another submit won the race, the cart is already an order: show that one instead of creating a second.
   if(!await save(owner,id,raw,{...state,cart:[],orders:[...state.orders,order].slice(-20)})){const fresh=(await load(owner)).state,last=fresh.orders[fresh.orders.length-1];return redirect(last?`${base}/order/${last.id}`:`${base}/cart`);}
   return redirect(`${base}/order/${order.id}`);
  }
  const orderMatch=path.match(/^\/order\/(TEST-[A-Z0-9]{8})$/);
  if(request.method==='GET'&&orderMatch){
   const order=state.orders.find(item=>item.id===orderMatch[1]);if(!order)return page('Order not found','<h1>Order not found</h1>',404);
   return page(`Test order ${order.id} | ${name}`,`<main><h1>Test order confirmed</h1><div data-oron-order-id="${order.id}" data-oron-order-status="${order.status}" data-oron-order-total="${money(order.total,'GBP')}"><p>Order ${order.id}</p><ul>${order.lines.map(line=>`<li>${escape(line.title)} (${escape(line.label)}) × ${line.quantity}: ${money(line.price*line.quantity,'GBP')}</li>`).join('')}</ul><p>Delivery ${money(order.delivery,'GBP')}</p><p>Total ${money(order.total,'GBP')}</p></div><p>This is a simulated receipt. No payment was taken and nothing will be delivered.</p></main>`);
  }
  return page('Page not found','<h1>Sorry, we couldn’t find that page</h1>',404);
 }
 const orders=async(owner:string)=>(await load(owner)).state.orders;
 return {handle,orders,shopId};
}
