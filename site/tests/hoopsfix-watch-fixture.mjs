const host='https://hoopsfix.store';
const slug='fixture-basketball-shorts';
const products=host+'/wp-json/wc/store/v1/products';
const title='Fixture Basketball Shorts';
const product=host+'/product/'+slug+'/';
export const hoopsfixXL=product+'?attribute_pa_size=xl';
export const hoopsfixParent=products+'?slug='+slug+'&per_page=2';
export const hoopsfixChild=products+'/508';

export function hoopsfixQuote(url,now,{pence='4000',available=true,wrongParent=false,stale=false,backorder=false}={}){
 const headers={date:new Date(now-(stale?360_000:0)).toUTCString()};
 if(url===hoopsfixParent)return Response.json([{
  id:503,type:'variable',slug,name:title,permalink:product,is_password_protected:false,
  categories:[{id:33,slug:'basketball-shorts'}],
  variations:[{id:507,attributes:[{name:'Size',value:'l'}]},{id:508,attributes:[{name:'Size',value:'xl'}]}],
 }],{headers});
 if(url!==hoopsfixChild)throw Error('Unexpected retailer address');
 return Response.json({
  id:508,parent:wrongParent?900:503,type:'variation',name:title,permalink:hoopsfixXL,variation:'Size: XL',
  is_password_protected:false,is_in_stock:available,is_purchasable:available,is_on_backorder:backorder,
  prices:{price:pence,currency_code:'GBP',currency_minor_unit:2},
 },{headers});
}
