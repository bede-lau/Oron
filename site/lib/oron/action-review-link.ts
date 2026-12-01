import {runtime} from './store';

/** An authenticated link to one action and its saved receipt. */
export function actionReviewUrl(actionId:string){
 const configuredOrigin=runtime().SITE_ORIGIN?.trim();
 if(!configuredOrigin)return '';
 try{
  const site=new URL(configuredOrigin);
  if(site.protocol!=='https:'||site.username||site.password||site.port||
    !(site.hostname==='chatgpt.site'||site.hostname.endsWith('.chatgpt.site')))return '';
  return `${site.origin}/?action=${encodeURIComponent(actionId)}#drafts`;
 }catch{return '';}
}
