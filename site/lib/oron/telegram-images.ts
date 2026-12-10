import {HttpError} from './auth';
import {MAX_CHAT_ATTACHMENT_BYTES,validateChatAttachmentBytes} from './attachment-types';
import {attachmentBookingIntent,deicticMediaRequest} from './attachment-calendar';
import {currentPrivacyRevisionSql} from './turn-guard';
import {db,type Data} from './store';

/**
 * Private Telegram image intake. An image is evidence only: its pixels, its
 * caption when forwarded and any text inside it never act as a command. Only
 * the linked owner's own caption, typed text or reply text can start a turn.
 * A reference keeps the Telegram file identity, never bytes or a file path.
 */
export const TELEGRAM_IMAGE_REF_KIND='telegram-image-ref';
/** `payloadMs` bounds how long an unfinished media update may still be retried from its stored payload. */
export const TELEGRAM_IMAGE_LIMITS={maxBytes:MAX_CHAT_ATTACHMENT_BYTES,implicitMs:5*60_000,retentionMs:24*60*60_000,payloadMs:60*60_000} as const;
const IMAGE_TYPES:Record<string,string>={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'};
const FILE_ID=/^[A-Za-z0-9_-]{1,250}$/;

export type TelegramImage={fileId:string;fileUniqueId:string;mimeType:string;fileSize:number|null};
export type TelegramImageRef=TelegramImage&{id:string;chatId:string;userId:string;messageId:number;updateId:number;forwarded:boolean;album:boolean;
 /** Typed text may adopt this image: the owner's own captionless, unforwarded, standalone image. Fixed when first seen. */
 implicit:boolean;privacyRevision:number;implicitUntil:number;expiresAt:number;claimedBy:number|null};
export type TelegramImageProblem='too_large'|'unsupported'|'download'|'empty'|'storage';
export class TelegramImageError extends Error{problem:TelegramImageProblem;constructor(problem:TelegramImageProblem){super('Telegram image unavailable.');this.problem=problem;}}

/** Owner-facing recovery text. Nothing here names a file, a provider path or a size read from the image. */
export const telegramImageNotice=(problem:TelegramImageProblem)=>({
 too_large:'That image is over 4 MB, so I couldn’t read it. Send a smaller copy with your request',
 unsupported:'I can only read JPEG, PNG, WebP or GIF images here. Send it as a photo with your request',
 download:'I couldn’t download that image from Telegram, so nothing was read. Send it again with your request',
 empty:'That image arrived empty, so nothing was read. Send it again with your request',
 storage:'I can’t store images right now, so that one wasn’t read. Nothing was scheduled',
})[problem];
export const TELEGRAM_IMAGE_WHICH='I have more than one recent image. Reply to the one you mean with your request';
export const TELEGRAM_IMAGE_RESEND='That image is no longer available here. Send it again with your request';
export const TELEGRAM_IMAGE_ALBUM='I can use one image at a time. Reply to the one you mean with your request';
export const TELEGRAM_IMAGE_ARRIVING='An image is still arriving, so I haven’t used one. Reply to the image with your request';
export const TELEGRAM_IMAGE_FAILED='I couldn’t read that image this time, and nothing was scheduled. Send it again with your request';

const safeSize=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;
const identified=(file:Data|undefined)=>!!file&&typeof file==='object'&&typeof file.file_id==='string'&&FILE_ID.test(file.file_id)&&typeof file.file_unique_id==='string'&&FILE_ID.test(file.file_unique_id);

/** The one usable image of a message: the largest photo size within the limit, or an image document. */
export function telegramImageOf(message:Data|undefined):{image:TelegramImage}|{problem:TelegramImageProblem}|null{
 if(!message||typeof message!=='object')return null;
 if(Array.isArray(message.photo)&&message.photo.length){
  const sizes=(message.photo as Data[]).filter(identified);
  if(!sizes.length)return {problem:'unsupported'};
  const usable=sizes.filter(size=>size.file_size===undefined||safeSize(size.file_size)!==null&&size.file_size<=TELEGRAM_IMAGE_LIMITS.maxBytes);
  const best=usable.sort((a,b)=>(Number(b.width)||0)*(Number(b.height)||0)-(Number(a.width)||0)*(Number(a.height)||0))[0];
  if(!best)return {problem:'too_large'};
  return {image:{fileId:best.file_id,fileUniqueId:best.file_unique_id,mimeType:'image/jpeg',fileSize:safeSize(best.file_size)}};
 }
 const document=message.document as Data|undefined;
 if(!document||typeof document!=='object'||typeof document.mime_type!=='string'||!document.mime_type.toLowerCase().startsWith('image/'))return null;
 const mimeType=document.mime_type.split(';',1)[0].trim().toLowerCase();
 if(!IMAGE_TYPES[mimeType]||!identified(document))return {problem:'unsupported'};
 if(document.file_size!==undefined&&(safeSize(document.file_size)===null||document.file_size>TELEGRAM_IMAGE_LIMITS.maxBytes))return {problem:'too_large'};
 return {image:{fileId:document.file_id,fileUniqueId:document.file_unique_id,mimeType,fileSize:safeSize(document.file_size)}};
}
export const isForwardedMessage=(message:Data|undefined)=>!!(message?.forward_origin||message?.forward_from||message?.forward_from_chat||message?.forward_sender_name||message?.forward_date||message?.is_automatic_forward);
/** Typed owner text that may adopt the one recent standalone image: a schedule or booking request that points at media ("this", "the screenshot"), never a request with its own subject. */
export const adoptsRecentImage=(text:string)=>!text.trim().startsWith('/')&&attachmentBookingIntent(text)!==null&&deicticMediaRequest(text);

const refId=(chatId:string,messageId:number)=>`tgimg:${chatId}:${messageId}`;
export async function telegramPrivacyRevision(owner:string){return privacyRevision(owner);}
async function privacyRevision(owner:string){
 const row=await db().prepare("SELECT json_extract(data,'$.revision') AS revision FROM records WHERE owner=? AND kind='privacy-revision' LIMIT 1").bind(owner).first<{revision:number|null}>();
 return Number(row?.revision)||0;
}
const parse=(row:{id:string;data:string}):TelegramImageRef=>({...JSON.parse(row.data),id:row.id});

const linkedImagePair=`EXISTS (SELECT 1 FROM keys pairing WHERE pairing.key='settings:'||records.owner
 AND CAST(json_extract(pairing.value,'$.telegramChatId') AS TEXT)=json_extract(records.data,'$.chatId')
 AND CAST(json_extract(pairing.value,'$.telegramUserId') AS TEXT)=json_extract(records.data,'$.userId'))`;
const activeImageRef=`typeof(json_extract(data,'$.expiresAt')) IN ('integer','real') AND json_extract(data,'$.expiresAt')>? AND json_extract(data,'$.privacyRevision')=${currentPrivacyRevisionSql('records.owner')}
 AND ${linkedImagePair}`;
const currentImagePair=`owner=? AND kind='${TELEGRAM_IMAGE_REF_KIND}' AND json_extract(data,'$.chatId')=? AND json_extract(data,'$.userId')=?`;
const implicitImageWindow=`json_type(data,'$.implicit')='true'
 AND typeof(json_extract(data,'$.implicitUntil')) IN ('integer','real') AND json_extract(data,'$.implicitUntil')>?`;

/** The deletion checks the durable link at execution time, never a caller's older snapshot. */
export async function purgeTelegramImageRefs(owner:string,now=Date.now()){
 const result=await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${TELEGRAM_IMAGE_REF_KIND}'
  AND (${activeImageRef}) IS NOT TRUE`).bind(owner,now).run();
 return result.meta.changes;
}
const MEDIA_PAYLOAD="(json_type(payload,'$.message.photo') IS NOT NULL OR json_type(payload,'$.message.document') IS NOT NULL OR json_type(payload,'$.message.reply_to_message.photo') IS NOT NULL OR json_type(payload,'$.message.reply_to_message.document') IS NOT NULL)";
/**
 * Bound the life of stored updates that carry Telegram file identities. A finished update keeps its row as a
 * dedupe tombstone and loses its payload. An unfinished one older than `payloadMs` is retired the same way,
 * so a late retry or drain can never run a stale image update.
 */
export async function scrubTelegramMediaPayloads(now=Date.now(),updateId?:number){
 const only=updateId===undefined?'':' AND id=?',bound=updateId===undefined?[]:[updateId],cutoff=now-TELEGRAM_IMAGE_LIMITS.payloadMs;
 const stale=await db().prepare(`UPDATE telegram_updates SET status='failed',payload=NULL,updated_at=? WHERE payload IS NOT NULL AND status IN ('pending','processing') AND ${MEDIA_PAYLOAD} AND (updated_at<? OR COALESCE(json_extract(payload,'$.message.date'),0)*1000<?)${only}`).bind(now,cutoff,cutoff,...bound).run();
 const finished=await db().prepare(`UPDATE telegram_updates SET payload=NULL WHERE payload IS NOT NULL AND status IN ('done','failed','uncertain') AND ${MEDIA_PAYLOAD}${only}`).bind(...bound).run();
 return {retired:stale.meta.changes,scrubbed:finished.meta.changes};
}
/** Scheduler and forget cleanup: literal deletion, independent of any later lookup or upload. */
export async function sweepTelegramImages(owner:string,now=Date.now()){
 return {references:await purgeTelegramImageRefs(owner,now),...await scrubTelegramMediaPayloads(now)};
}
/** An image update from this chat that arrived before `beforeUpdateId` and has not finished: its image cannot be judged yet. */
export async function imageUpdateInFlight(chatId:string,beforeUpdateId:number){
 return !!await db().prepare(`SELECT 1 AS found FROM telegram_updates WHERE id<? AND status IN ('pending','processing') AND payload IS NOT NULL AND (json_type(payload,'$.message.photo') IS NOT NULL OR json_type(payload,'$.message.document') IS NOT NULL) AND CAST(json_extract(payload,'$.message.chat.id') AS TEXT)=? LIMIT 1`).bind(beforeUpdateId,chatId).first();
}

/** Idempotent: a redelivered update keeps the first reference, its window and its claim. */
export async function rememberTelegramImage(owner:string,input:{chatId:string;userId:string;messageId:number;updateId:number;image:TelegramImage;forwarded:boolean;album:boolean;captioned:boolean;claimId:string;privacyRevision:number;now?:number}){
 const now=input.now??Date.now();
 if(!Number.isSafeInteger(input.messageId)||input.messageId<=0)return null;
 await purgeTelegramImageRefs(owner,now);
 const id=refId(input.chatId,input.messageId);
 const {claimId,privacyRevision:admitted}=input;
 const data={...input.image,chatId:input.chatId,userId:input.userId,messageId:input.messageId,updateId:input.updateId,forwarded:input.forwarded,album:input.album,implicit:!input.forwarded&&!input.album&&!input.captioned,privacyRevision:admitted,implicitUntil:now+TELEGRAM_IMAGE_LIMITS.implicitMs,expiresAt:now+TELEGRAM_IMAGE_LIMITS.retentionMs,claimedBy:null};
 // One statement decides: the reference exists only while this update still holds its processing claim, the privacy
 // revision is the one it was admitted under and the chat is still the linked one. A forget or re-link that lands
 // before or after this insert therefore never leaves a reference behind.
 await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,?
  WHERE EXISTS (SELECT 1 FROM telegram_updates WHERE id=? AND status='processing' AND reply=?)
  AND ${currentPrivacyRevisionSql('?')}=?
  AND EXISTS (SELECT 1 FROM keys WHERE key=? AND CAST(json_extract(value,'$.telegramChatId') AS TEXT)=? AND CAST(json_extract(value,'$.telegramUserId') AS TEXT)=?)`)
  .bind(id,owner,TELEGRAM_IMAGE_REF_KIND,JSON.stringify(data),now,now,input.updateId,claimId,owner,admitted,'settings:'+owner,input.chatId,input.userId).run();
 return id;
}

/** Exact replies can name any retained image of the current owner pair. */
export async function telegramImageRefFor(owner:string,pair:{chatId:string;userId:string},messageId:number,now=Date.now()){
 const row=await db().prepare(`SELECT id,data FROM records WHERE id=? AND ${currentImagePair} AND ${activeImageRef}`)
  .bind(refId(pair.chatId,messageId),owner,pair.chatId,pair.userId,now).first<{id:string;data:string}>();
 return row?parse(row):null;
}
/** The image this update already adopted, read without windows so a retry of a committed turn can still name it. */
export async function claimedTelegramImage(owner:string,updateId:number){
 const row=await db().prepare(`SELECT id,data FROM records WHERE owner=? AND kind='${TELEGRAM_IMAGE_REF_KIND}' AND json_extract(data,'$.claimedBy')=? LIMIT 1`).bind(owner,updateId).first<{id:string;data:string}>();
 return row?parse(row):null;
}
/** Two eligible rows suffice to distinguish an exact implicit choice from ambiguity. */
export async function recentTelegramImages(owner:string,pair:{chatId:string;userId:string},input:{beforeMessageId:number;updateId:number;now?:number}){
 const now=input.now??Date.now();
 const rows=await db().prepare(`SELECT id,data FROM records WHERE ${currentImagePair} AND ${activeImageRef}
  AND ${implicitImageWindow} AND json_extract(data,'$.messageId')<?
  AND (json_type(data,'$.claimedBy')='null' OR (typeof(json_extract(data,'$.claimedBy')) IN ('integer','real') AND json_extract(data,'$.claimedBy')=?))
  ORDER BY created_at DESC,id LIMIT 2`).bind(owner,pair.chatId,pair.userId,now,now,input.beforeMessageId,input.updateId).all<{id:string;data:string}>();
 return (rows.results||[]).map(parse);
}
/** One update owns an adopted image. A retry of that update keeps it; another update cannot take it. */
export async function claimTelegramImage(owner:string,id:string,updateId:number,implicit=false){
 const now=Date.now();
 const result=await db().prepare(`UPDATE records SET data=json_set(data,'$.claimedBy',?),updated_at=?
  WHERE owner=? AND kind='${TELEGRAM_IMAGE_REF_KIND}' AND id=? AND ${activeImageRef}
  AND (?=0 OR (${implicitImageWindow}))
  AND (json_extract(data,'$.claimedBy') IS NULL OR json_extract(data,'$.claimedBy')=?)`)
  .bind(updateId,now,owner,id,now,Number(implicit),now,updateId).run();
 return !!result.meta.changes;
}

export type TelegramImageTransport={getFile:(fileId:string)=>Promise<Data>;download:(path:string,limit:number)=>Promise<Uint8Array>};
/** Verified, bounded download. The file path stays inside this call and is never stored, logged or returned. */
export async function downloadTelegramImage(image:TelegramImage,messageId:number,transport:TelegramImageTransport):Promise<File>{
 if(image.fileSize!==null&&image.fileSize>TELEGRAM_IMAGE_LIMITS.maxBytes)throw new TelegramImageError('too_large');
 const extension=IMAGE_TYPES[image.mimeType];
 if(!extension)throw new TelegramImageError('unsupported');
 let bytes:Uint8Array;
 try{
  const file=await transport.getFile(image.fileId);
  if(file?.file_size===0)throw new TelegramImageError('empty');
  const size=file?.file_size===undefined?image.fileSize:safeSize(file.file_size);
  if(file?.file_unique_id!==image.fileUniqueId||typeof file.file_path!=='string'||!/^([\w-]+\/)+[\w.-]+$/.test(file.file_path)||file.file_size!==undefined&&size===null)throw new TelegramImageError('download');
  if(size!==null&&size>TELEGRAM_IMAGE_LIMITS.maxBytes)throw new TelegramImageError('too_large');
  bytes=await transport.download(file.file_path,TELEGRAM_IMAGE_LIMITS.maxBytes);
  if(size!==null&&bytes.byteLength!==size&&bytes.byteLength>0)throw new TelegramImageError('download');
 }catch(error){
  if(error instanceof TelegramImageError)throw error;
  throw new TelegramImageError(error instanceof HttpError&&error.status===413?'too_large':'download');
 }
 if(!bytes.byteLength)throw new TelegramImageError('empty');
 if(bytes.byteLength>TELEGRAM_IMAGE_LIMITS.maxBytes)throw new TelegramImageError('too_large');
 try{validateChatAttachmentBytes(image.mimeType,bytes);}catch{throw new TelegramImageError('unsupported');}
 return new File([bytes as BlobPart],`telegram-image-${messageId}.${extension}`,{type:image.mimeType});
}
