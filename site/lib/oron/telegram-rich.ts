import {normalizeAssistantReply,sameReplyText,withoutRedundantVenueMarkup,type AssistantReply,type VenueCard} from './format';

/**
 * Telegram rich messages (Bot API `sendRichMessage`, `InputRichMessage.blocks`). The types below are the documented
 * shapes Oron sends, nothing more. The renderer is pure: it reads a validated reply and its verified venue cards,
 * makes no network call and no model call, and returns null whenever the reply is not a venue reply or does not
 * fit, so the caller keeps its existing photo/text path. Other reply kinds can add their own renderer over the
 * same block helpers.
 */
export type RichText=string|RichText[]|{type:'bold';text:RichText}|{type:'url';text:RichText;url:string};
export type RichCaption={text:RichText};
export type RichPhotoBlock={type:'photo';photo:{type:'photo';media:string};caption?:RichCaption};
/** `value` with `type:'1'` makes the item a numbered one, as documented for ordered lists. */
export type RichListItem={blocks:RichBlock[];value?:number;type?:'1'};
export type RichBlock=
 |{type:'paragraph';text:RichText}
 |{type:'heading';text:RichText;size:1|2|3|4|5|6}
 |{type:'list';items:RichListItem[]}
 |RichPhotoBlock
 |{type:'slideshow';blocks:RichPhotoBlock[];caption?:RichCaption}
 |{type:'buttons';buttons:{text:string;url:string}[]}
 |{type:'table';cells:RichTableCell[][];is_bordered?:true;is_striped?:true;is_compact?:true;caption?:RichText}
 |{type:'details';summary:RichText;blocks:RichBlock[];is_open?:true}
 |{type:'divider'};
/** `RichBlockTableCell` as documented. */
export type RichTableCell={text?:RichText;is_header?:true;colspan?:number;rowspan?:number;align:'left'|'center'|'right';valign:'top'|'middle'|'bottom'};
/** Entity detection is always off: every link in the message is one this renderer wrote. */
export type TelegramRichMessage={blocks:RichBlock[];skip_entity_detection:true};
/** Telegram's documented limits, with the text budget counted in UTF-8 bytes so it can never be undercounted. */
export const TELEGRAM_RICH_LIMITS=Object.freeze({textBytes:32768,blocks:500,media:50,buttons:8});

export const richParagraph=(text:RichText):RichBlock=>({type:'paragraph',text});
export const richBold=(text:RichText):RichText=>({type:'bold',text});
export const richLink=(text:RichText,url:string):RichText=>({type:'url',text,url});
const flat=(parts:RichText[]):RichText=>parts.length===1?parts[0]:parts;
const webUrl=(value:string):string|null=>{try{const url=new URL(value);return /^https?:$/.test(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}};

/** Size of a message as Telegram counts it: text bytes, blocks (nested ones and list items included) and media. */
export function richMessageSize(blocks:RichBlock[]):{textBytes:number;blocks:number;media:number}{
 const size={textBytes:0,blocks:0,media:0},encoder=new TextEncoder();
 const text=(value:RichText|undefined)=>{if(value===undefined)return;if(typeof value==='string')size.textBytes+=encoder.encode(value).length;else if(Array.isArray(value))value.forEach(text);else text(value.text);};
 const visit=(block:RichBlock)=>{
  size.blocks++;
  if(block.type==='paragraph'||block.type==='heading')text(block.text);
  else if(block.type==='list')for(const item of block.items){size.blocks++;item.blocks.forEach(visit);}
  else if(block.type==='photo'){size.media++;text(block.caption?.text);}
  else if(block.type==='slideshow'){block.blocks.forEach(visit);text(block.caption?.text);}
  else if(block.type==='table'){for(const row of block.cells){size.blocks++;for(const cell of row)text(cell.text);}text(block.caption);}
  else if(block.type==='details'){text(block.summary);block.blocks.forEach(visit);}
  else if(block.type==='buttons')for(const button of block.buttons)text(button.text);
 };
 blocks.forEach(visit);
 return size;
}

type Span={start:number;end:number;node:RichText};
/**
 * One row of reply text as rich text. Each venue name is marked where the reply first says it (bold, and a link to
 * that venue when links are allowed), and a web address the reply spells out becomes a link only when links are
 * allowed; declined, it stays plain text that Telegram does not turn into a link.
 */
function inline(text:string,cards:VenueCard[],used:Set<VenueCard>,links:boolean):RichText{
 const spans:Span[]=[],lower=text.toLocaleLowerCase(),sameUnits=lower.length===text.length;
 const free=(start:number,end:number)=>!spans.some(span=>span.start<end&&start<span.end);
 if(links)for(const match of text.matchAll(/https?:\/\/[^\s<>()\[\]]{1,2000}/gi)){
  const raw=match[0].replace(/[.,;:!?]+$/,''),url=webUrl(raw);
  if(url)spans.push({start:match.index,end:match.index+raw.length,node:richLink(raw,url)});
 }
 for(const card of cards){
  if(used.has(card))continue;
  let start=text.indexOf(card.name);
  if(start<0&&sameUnits){const name=card.name.toLocaleLowerCase();if(name.length===card.name.length)start=lower.indexOf(name);}
  if(start<0||!free(start,start+card.name.length))continue;
  const shown=text.slice(start,start+card.name.length),url=links?card.website??card.booking??card.map:undefined;
  spans.push({start,end:start+card.name.length,node:url?richLink(richBold(shown),url):richBold(shown)});
  used.add(card);
 }
 if(!spans.length)return text;
 spans.sort((a,b)=>a.start-b.start);
 const parts:RichText[]=[];let at=0;
 for(const span of spans){if(span.start>at)parts.push(text.slice(at,span.start));parts.push(span.node);at=span.end;}
 if(at<text.length)parts.push(text.slice(at));
 return flat(parts);
}

/** The caption names the venue the photo is of, and says when it is the brand's archived picture of that branch. */
const photoBlock=(card:VenueCard,label=card.name):RichPhotoBlock=>({type:'photo',photo:{type:'photo',media:card.photo!},caption:{text:card.archived?`${label}, archived official photo`:label}});

/**
 * A venue reply as one rich message, or null to keep the existing path.
 *  - One venue: its name as the heading, its vetted photo, the reply, then Website / Map / Menu / Book link buttons.
 *    "Book" only opens the venue's booking page; nothing is booked.
 *  - Several venues: the reply as written with each supported name linked in place, then a slideshow when at least
 *    two venues the reply names have a vetted photo (one captioned photo when only one has), each captioned with its
 *    venue's number and name, then a numbered list with one row of links per venue. A venue with no photo or no card stays in the text exactly as written.
 * Declined photos or links are left out; with both declined, or nothing left to show, the reply stays plain text.
 */
export function renderTelegramRich(input:unknown,options:{includeSources?:boolean;links?:boolean;photos?:boolean}={}):TelegramRichMessage|null{
 const normalized=normalizeAssistantReply(input);
 const cards=normalized.venueCards??[];
 const links=options.links!==false,photos=options.photos!==false;
 if(!cards.length||!links&&!photos)return null;
 const shortlist=cards.length>1||cards.some(card=>card.listed);
 const pictured=photos&&cards.some(card=>card.photo);
 if(!links&&!pictured)return null;
 const reply:AssistantReply=withoutRedundantVenueMarkup(normalized,cards,!links,pictured,[],!shortlist);
 const rows=(value:string)=>value.split('\n').map(row=>row.trim()).filter(Boolean);
 const visible=[reply.summary,...reply.sections.flatMap(section=>[section.title,...section.items]),reply.followUp??''].join('\n').toLocaleLowerCase();
 const named=(card:VenueCard)=>visible.includes(card.name.toLocaleLowerCase());
 const used=new Set<VenueCard>();
 const blocks:RichBlock[]=[];
 const lone=shortlist?null:cards[0];
 // In a shortlist only venues the reply visibly names carry a photo or links. Their order is the order of the reply's
 // own list entries (section titles and rows); the summary may rank them differently or shorten a name, so it only
 // places a venue the list does not have.
 const entries=reply.sections.flatMap(section=>[section.title,...section.items]).join('\n').toLocaleLowerCase();
 const position=(card:VenueCard)=>{const name=card.name.toLocaleLowerCase(),listed=entries.indexOf(name);return listed>=0?listed:entries.length+1+visible.indexOf(name);};
 const shown=shortlist?cards.filter(named).sort((a,b)=>position(a)-position(b)):cards;
 if(shortlist&&!shown.length)return null;
 // A venue's number is its place in the reply's own list (the section whose rows name the most venues, else the
 // section titles), so a venue with no card in the middle leaves a gap: 1 and 3. With no list in the reply the
 // venues are numbered in order. When a venue's place cannot be found, no numbers are shown at all.
 const names=(value:string,card:VenueCard)=>value.toLocaleLowerCase().includes(card.name.toLocaleLowerCase());
 // A row is a venue's own entry when it starts with the name; a row that only mentions it (a comparison) is second choice.
 const leads=(value:string,card:VenueCard)=>value.replace(/^[\s\d.)*•\-–]+/,'').toLocaleLowerCase().startsWith(card.name.toLocaleLowerCase());
 const best=reply.sections.map(section=>({rows:section.items,hits:shown.filter(card=>section.items.some(item=>names(item,card))).length})).sort((a,b)=>b.hits-a.hits)[0];
 const titles=reply.sections.map(section=>section.title);
 const listRows=best&&best.hits>0?best.rows:shown.some(card=>titles.some(title=>names(title,card)))?titles:[];
 const places=new Map(shown.map((card,index)=>[card,listRows.length?(listRows.findIndex(entry=>leads(entry,card))+1||listRows.findIndex(entry=>names(entry,card))+1):index+1]));
 const numberOf=(card:VenueCard)=>places.get(card)??0;
 const numbered=[...places.values()].every(place=>place>0)&&new Set(places.values()).size===places.size;
 // Photos and link rows run in rank order, whichever venue a row happens to mention first.
 if(numbered)shown.sort((a,b)=>numberOf(a)-numberOf(b));
 const text=(value:string)=>inline(value,lone?[]:shown,used,links);

 let summary=rows(reply.summary);
 if(lone){
  const url=links?lone.website??lone.booking??lone.map:undefined;
  blocks.push({type:'heading',size:3,text:url?richLink(lone.name,url):lone.name});
  if(photos&&lone.photo)blocks.push(photoBlock(lone));
  // The heading already says the name: a first row that only repeats it is not said twice.
  if(summary.length>1&&sameReplyText(summary[0],lone.name))summary=summary.slice(1);
 }
 for(const row of summary)blocks.push(richParagraph(text(row)));
 if(shortlist&&photos){
  const withPhoto=shown.filter(card=>card.photo);
  // Every photo carries its venue's number and name, the same number as in the venue list below. The slideshow
  // repeats the labels in slide order, for clients that show one caption for the whole slideshow.
  const label=(card:VenueCard)=>numbered?`${numberOf(card)}. ${card.name}`:card.name;
  if(withPhoto.length>=2)blocks.push({type:'slideshow',blocks:withPhoto.map(card=>photoBlock(card,label(card))),caption:{text:withPhoto.map(card=>card.archived?`${label(card)}, archived official photo`:label(card)).join(' · ')}});
  else if(withPhoto.length===1)blocks.push(photoBlock(withPhoto[0],label(withPhoto[0])));
 }
 for(const section of reply.sections){
  if(!sameReplyText(section.title,reply.summary))blocks.push(richParagraph(richBold(section.title)));
  // Each row is rendered once (linking a name is recorded as it happens). The first row of a several-row item is its title: bold unless it already carries a link.
  const items=section.items.map(item=>{const lines=rows(item);return {blocks:lines.map((line,index)=>{const rendered=text(line);return richParagraph(index===0&&lines.length>1&&typeof rendered==='string'?richBold(rendered):rendered);})};}).filter(item=>item.blocks.length>0);
  if(items.length)blocks.push({type:'list',items});
 }
 if(reply.followUp&&!sameReplyText(reply.summary,reply.followUp))for(const row of rows(reply.followUp))blocks.push(richParagraph(text(row)));
 const linkRow=(card:VenueCard):{text:string;url:string}[]=>links?[
  ...(card.website?[{text:'Website',url:card.website}]:[]),
  ...(card.map?[{text:'Map',url:card.map}]:[]),
  ...(card.menu&&card.menu!==card.website?[{text:'Menu',url:card.menu}]:[]),
  ...(card.booking&&card.booking!==card.website?[{text:'Book',url:card.booking}]:[]),
 ]:[];
 if(lone){const buttons=linkRow(lone).slice(0,TELEGRAM_RICH_LIMITS.buttons);if(buttons.length)blocks.push({type:'buttons',buttons});}
 else{
  // The venues in the order the reply names them, numbered, one row each led by the name so every link (and every
  // photo number above) stays with its venue. With links declined the rows are the names alone.
  const items:RichListItem[]=shown.map(card=>{const row=linkRow(card);return {...(numbered?{value:numberOf(card),type:'1' as const}:{}),blocks:[richParagraph(row.length?flat([richBold(card.name),': ',...row.flatMap((link,position)=>position?[' · ',richLink(link.text,link.url)]:[richLink(link.text,link.url)])]):richBold(card.name))]};});
  blocks.push({type:'list',items});
 }
 if(links){
  if(options.includeSources===true){
   const page=(value:string)=>{try{const url=new URL(value);return `${url.hostname.replace(/^www\./,'')}${url.pathname.replace(/\/+$/,'')}${url.search}`;}catch{return '';}};
   const linked=new Set(shown.filter(card=>card.website&&(card===lone||named(card))).map(card=>page(card.website!)));
   const listed=reply.sources.filter(source=>!linked.has(page(source.url)));
   if(listed.length){
    blocks.push(richParagraph(richBold('Sources')));
    blocks.push({type:'list',items:listed.map(source=>{const url=webUrl(source.url);return {blocks:[richParagraph(url?richLink(source.title,url):source.title)]};})});
   }
  }
 }
 const size=richMessageSize(blocks);
 if(size.textBytes>TELEGRAM_RICH_LIMITS.textBytes||size.blocks>TELEGRAM_RICH_LIMITS.blocks||size.media>TELEGRAM_RICH_LIMITS.media)return null;
 return {blocks,skip_entity_detection:true};
}
