import {normalizeAssistantReply,sameReplyText,type AssistantReply} from './format';
import {renderTelegramRich,richBold,richLink,richMessageSize,richParagraph,TELEGRAM_RICH_LIMITS,type RichBlock,type RichListItem,type RichText,type TelegramRichMessage} from './telegram-rich';

/**
 * Rich layouts for replies whose shape Oron's own code vouches for. Each layout is a pure strategy over a validated
 * reply: it reads `reply.display` (a marker only agent code attaches, never a model and never the owner's words),
 * makes no network or model call, and returns null when the reply is not its kind or does not fit, so the caller
 * keeps the existing text path. A new reply kind is a new strategy in `RICH_LAYOUTS`; the transport does not change.
 */
export type RichLayoutOptions={includeSources?:boolean;links?:boolean;photos?:boolean};
export type RichLayoutName='venue'|'agenda'|'research';
type Strategy={name:RichLayoutName;render:(reply:AssistantReply,options:RichLayoutOptions)=>TelegramRichMessage|null};

const rows=(value:string)=>value.split('\n').map(row=>row.trim()).filter(Boolean);
const fits=(blocks:RichBlock[]):TelegramRichMessage|null=>{
 const size=richMessageSize(blocks);
 return size.textBytes>TELEGRAM_RICH_LIMITS.textBytes||size.blocks>TELEGRAM_RICH_LIMITS.blocks||size.media>TELEGRAM_RICH_LIMITS.media?null:{blocks,skip_entity_detection:true};
};
const webUrl=(value:string):string|null=>{try{const url=new URL(value);return /^https?:$/.test(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}};
/** One page's exact identity: scheme, host, port, path and query (no fragment, no credentials). Empty when not a web address. */
export function exactPublicUrl(value:string):string{try{const url=new URL(value.trim());if(!/^https?:$/.test(url.protocol)||url.username||url.password)return '';url.hash='';return url.href;}catch{return '';}}
/** The pages a reply may link: for public research, the ones its marker lists (exact pages the search returned). */
const verifiedSources=(reply:AssistantReply)=>reply.display?.kind==='public_research'&&reply.display.sources?reply.display.sources:reply.sources;
/**
 * Research prose with its web addresses made readable. A Markdown link keeps its label; a bare address becomes the
 * cited source's title, or just the site name when it is not one of the reply's verified sources. A label is
 * clickable only when the owner asked for links and the address is exactly a verified source.
 */
function citedText(text:string,reply:AssistantReply,clickable:boolean):RichText{
 const verified=new Map(verifiedSources(reply).map(source=>[exactPublicUrl(source.url),source.title] as const).filter(([url])=>url));
 const site=(value:string)=>{try{return new URL(value).hostname.replace(/^www\./,'');}catch{return '';}};
 const parts:RichText[]=[];let last=0;
 const LINK=/\[([^\]\n]{1,200})\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\)){1,2000})>?\s*\)|<?(https?:\/\/(?:[^\s<>()\[\]]|\([^\s<>()\[\]]*\)){1,2000})>?/gi;
 for(const match of text.matchAll(LINK)){
  let address=match[2]??match[3],tail='';
  if(!match[2]){const trimmed=address.replace(/[.,;:!?]+$/,'');tail=address.slice(trimmed.length);address=trimmed;}
  const exact=exactPublicUrl(address),title=verified.get(exact);
  const label=match[2]&&!/^https?:\/\//i.test(match[1].trim())?match[1].trim():title??site(address);
  parts.push(text.slice(last,match.index));
  if(label)parts.push(clickable&&title!==undefined?richLink(label,exact):label);
  parts.push(tail);last=match.index+match[0].length;
 }
 if(!parts.length)return text;
 parts.push(text.slice(last));
 // Neighbouring plain pieces are one string, so the text reads (and is measured) as written.
 const kept:RichText[]=[];
 for(const part of parts){if(part==='')continue;const before=kept[kept.length-1];if(typeof part==='string'&&typeof before==='string')kept[kept.length-1]=before+part;else kept.push(part);}
 return kept.length===1?kept[0]:kept;
}
/** The reply's own source list, shown only when the owner asked for source links. */
function sourceBlocks(reply:AssistantReply,options:RichLayoutOptions):RichBlock[]{
 const sources=verifiedSources(reply);
 if(options.includeSources!==true||options.links===false||!sources.length)return [];
 return [richParagraph(richBold('Sources')),{type:'list',items:sources.map(source=>{const url=webUrl(source.url);return {blocks:[richParagraph(url?richLink(source.title,url):source.title)]};})}];
}
const directions=(address:string)=>`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address).replace(/%20/g,'+')}`;

/**
 * A calendar agenda: the summary, then each day as a heading with one list row per event. An event is its title,
 * its time in bold and its location, each on its own line, exactly as the calendar formatter wrote them. Location
 * text is never turned into a link (it may be a private meeting link). A "Directions" link is added only for a
 * location the formatter marked as a street address, and only when the owner asked for links.
 */
export function renderRichAgenda(reply:AssistantReply,options:RichLayoutOptions={}):TelegramRichMessage|null{
 const display=reply.display;
 if(display?.kind!=='calendar_agenda'||!reply.sections.length)return null;
 const wantsLinks=options.includeSources===true&&options.links!==false;
 const blocks:RichBlock[]=rows(reply.summary).map(row=>richParagraph(row));
 reply.sections.forEach((section,day)=>{
  blocks.push({type:'heading',size:4,text:section.title});
  const items:RichListItem[]=section.items.map((item,index)=>{
   const shape=display.events[day]?.[index]??{},lines=rows(item),parts:RichBlock[]=[];
   let at=0;
   parts.push(richParagraph(lines[at++]??''));
   if(shape.time&&lines[at]!==undefined)parts.push(richParagraph(richBold(lines[at++])));
   if(shape.place&&lines[at]!==undefined){const place=lines[at++];parts.push(richParagraph(shape.place==='address'&&wantsLinks?[place,' · ',richLink('Directions',directions(place))]:place));}
   for(;at<lines.length;at++)parts.push(richParagraph(lines[at]));
   return {blocks:parts};
  });
  if(items.length)blocks.push({type:'list',items});
 });
 if(reply.followUp&&!sameReplyText(reply.summary,reply.followUp))for(const row of rows(reply.followUp))blocks.push(richParagraph(row));
 blocks.push(...sourceBlocks(reply,options));
 return fits(blocks);
}

/** A value that can be compared across rows: money, a number with a unit, a percentage, a year, or yes/no. */
const TYPED_VALUE=[
 /^[£$€]\s?\d[\d,.]*(?:\s?(?:k|m|bn))?(?:\s?[-–]\s?[£$€]?\d[\d,.]*(?:\s?(?:k|m|bn))?)?(?:\s?(?:\/|per\s)\s?[a-z]{1,8})?$/i,
 /^\d[\d,.]*\s?%$/,
 /^\d[\d,.]*\s?(?:kg|g|km|mi|miles|hours?|hrs?|h|mins?|minutes|days?|weeks?|months?|years?|gb|tb|mb|mah|w|kwh|mph|fps|hz|mp|inches|in|cm|mm|m|nits|ppi|stars?)$/i,
 /^(?:19|20)\d{2}$/,
 /^(?:yes|no)$/i,
];
const TABLE_LIMITS=Object.freeze({minRows:2,maxRows:6,label:28,value:24});
/** The first section whose every row is "label: typed value" of one kind becomes a two-column table. */
function comparableTable(section:{title:string;items:string[]}):RichBlock|null{
 if(section.items.length<TABLE_LIMITS.minRows||section.items.length>TABLE_LIMITS.maxRows)return null;
 const parsed=section.items.map(item=>/^([^:\n]{1,28}):\s*([^\n]{1,24})$/u.exec(item.trim()));
 if(parsed.some(row=>!row))return null;
 const kinds=parsed.map(row=>TYPED_VALUE.findIndex(kind=>kind.test(row![2].trim())));
 if(kinds.some(kind=>kind<0||kind!==kinds[0]))return null;
 if(new Set(parsed.map(row=>row![1].trim().toLocaleLowerCase())).size!==parsed.length)return null;
 const cell=(text:string,header=false)=>({text:header?richBold(text):text,...(header?{is_header:true as const}:{}),align:'left' as const,valign:'top' as const});
 return {type:'table',is_compact:true,cells:[[cell('Option',true),cell(section.title,true)],...parsed.map(row=>[cell(row![1].trim()),cell(row![2].trim())])]};
}
const RESEARCH_LIMITS=Object.freeze({openSections:3,openChars:600});

/**
 * Public research: the takeaway first, then each section as a bold title and a native list. One section of typed,
 * comparable "label: value" rows is shown as a narrow table. Long supporting prose (a long section, or any section
 * after the first few) sits in a collapsed details block, so nothing is cut. Links in the text stay plain text;
 * the source list appears only when the owner asked for source links.
 */
export function renderRichResearch(reply:AssistantReply,options:RichLayoutOptions={}):TelegramRichMessage|null{
 // Enough structure to lay out: at least two points. A one-line answer stays ordinary text.
 if(reply.display?.kind!=='public_research'||reply.venueCards?.length||reply.sections.reduce((total,section)=>total+section.items.length,0)<2)return null;
 const clickable=options.includeSources===true&&options.links!==false,prose=(row:string)=>richParagraph(citedText(row,reply,clickable));
 const blocks:RichBlock[]=rows(reply.summary).map(prose);
 let tabled=false;
 reply.sections.forEach((section,index)=>{
  const table=tabled?null:comparableTable(section);
  if(table){tabled=true;blocks.push(table);return;}
  const items:RichListItem[]=section.items.map(item=>({blocks:rows(item).map(prose)})).filter(item=>item.blocks.length>0);
  if(!items.length)return;
  const list:RichBlock={type:'list',items};
  const long=index>=RESEARCH_LIMITS.openSections||section.items.reduce((total,item)=>total+item.length,0)>RESEARCH_LIMITS.openChars;
  const title:RichText=richBold(section.title);
  if(long)blocks.push({type:'details',summary:title,blocks:[list]});
  else{if(!sameReplyText(section.title,reply.summary))blocks.push(richParagraph(title));blocks.push(list);}
 });
 if(reply.followUp&&!sameReplyText(reply.summary,reply.followUp))for(const row of rows(reply.followUp))blocks.push(prose(row));
 blocks.push(...sourceBlocks(reply,options));
 return fits(blocks);
}

/** Composition root: the first layout that takes the reply wins. Venue cards keep their batch 1 renderer unchanged. */
const RICH_LAYOUTS:readonly Strategy[]=[
 {name:'venue',render:(reply,options)=>renderTelegramRich(reply,options)},
 {name:'agenda',render:renderRichAgenda},
 {name:'research',render:renderRichResearch},
];
export function renderRichReply(input:unknown,options:RichLayoutOptions={}):{layout:RichLayoutName;message:TelegramRichMessage}|null{
 const reply=normalizeAssistantReply(input);
 for(const strategy of RICH_LAYOUTS){const message=strategy.render(reply,options);if(message)return {layout:strategy.name,message};}
 return null;
}
