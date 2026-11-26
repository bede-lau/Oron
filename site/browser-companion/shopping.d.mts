export type ShopOptionValue={label:string;value:string;url?:string;selected:boolean;available:boolean};
export type ShopOption={name:string;kind:'select'|'radio'|'link';control:string;values:ShopOptionValue[]};
export type ShopCapture={url:string;title:string;h1:string;canonical:string;slots:Record<string,string>;hasAddToCart:boolean;meta:Record<string,string>;microdata:{prop:string;value:string;struck:boolean}[];struckPrices:string[];jsonLd:string[];text:string;results:{url:string;title:string;priceText:string;sponsored?:boolean}[];links:{url:string;text:string;priceText:string}[];options:ShopOption[];cart:{title:string;priceText:string;quantity:string;variant:string;ref:string}[];cartTotal:string;order:{id:string;status:string;total:string}|null;blockers:string[];capturedAt:number;status?:number};
export type MerchantProfile={id:string;name:string;hosts:string[];currency:string;search:string;product:string;canonical:string;cartUrl:string;slots:Record<string,string[]>;results?:{card:string;link:string;title:string;price:string};variants?:Record<string,string>;cart?:Record<string,string>;catalog?:{terms:string[];url:string}[]};
export const SHOP_LIMITS:{text:number;slot:number;links:number;results:number;jsonLd:number;jsonLdChars:number;options:number;optionValues:number;cartLines:number};
export const MERCHANTS:MerchantProfile[];
export function merchantForHost(host:string):MerchantProfile|null;
export function captureShopPage(profile:MerchantProfile|null,limits:typeof SHOP_LIMITS):ShopCapture|{error:string};
