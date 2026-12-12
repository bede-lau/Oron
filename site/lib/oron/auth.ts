import { getChatGPTUser, type ChatGPTUser } from '@/app/chatgpt-auth';
import {db,keyGet,runtime} from './store';
import {studentEnrolled} from './student-workspace';
import {previouslyAdmittedStudent} from './student-admission';
import {PRIVACY_REVISION_KIND, privacyRevisionId} from './turn-guard';
import {workspaceProjectionRevisionSql} from './workspace-privacy';
export class HttpError extends Error {status:number;code?:string;constructor(status:number,message:string,code?:string){super(message);this.status=status;this.code=code;}}
type OwnerAccess = { owner: string; privacyRevision: number | null };
/** Enforces the same pinned owner for both API handlers and server rendering. */
async function ownerAccess(user: ChatGPTUser, includePrivacy: boolean): Promise<OwnerAccess> {
 const lookup = async (): Promise<OwnerAccess | null> => {
  if (!includePrivacy) {
   const owner = await keyGet('owner');
   return owner ? {owner,privacyRevision:0} : null;
  }
  return db().prepare(`SELECT k.value AS owner, CASE WHEN k.value=? THEN ${workspaceProjectionRevisionSql('k.value',"json_extract(p.data,'$.revision')")} ELSE NULL END AS privacyRevision
    FROM keys k LEFT JOIN records p ON p.id=? AND p.owner=k.value AND p.kind='${PRIVACY_REVISION_KIND}'
    WHERE k.key='owner'`).bind(user.userId,privacyRevisionId(user.userId)).first<OwnerAccess>();
 };
 let access = await lookup();
 if (!access?.owner) {
  if(studentEnrolled(user.userId)||await previouslyAdmittedStudent(user.userId))throw new HttpError(403,'The student workspace requires a linked Site owner.');
  if(runtime().SITE_OWNER_PRIVATE!=='true')throw new HttpError(503,'The owner account needs to be linked.');
  // Only Sites owner-private publication may bootstrap the first identity.
  await db().prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind('owner',user.userId,Date.now()).run();
  access = await lookup();
 }
 if (access?.owner !== user.userId) throw new HttpError(403,'This assistant belongs to another account.');
 return access;
}
export async function ownerForUser(user: ChatGPTUser) {
 return (await ownerAccess(user, false)).owner;
}
export function ownerWorkspaceAccess(user: ChatGPTUser) {
 return ownerAccess(user, true);
}
export async function authenticatedRequest(request:Request, allowMultipart=false, allowForm=false){
 const user=await getChatGPTUser();if(!user)throw new HttpError(401,'Sign in to Oron to continue.');
 if(!['GET','HEAD','OPTIONS'].includes(request.method)){
  const origin=request.headers.get('origin');const expected=new URL(request.url).origin;
  if(origin&&origin!==expected&&origin!==runtime().SITE_ORIGIN)throw new HttpError(403,'Open Oron and try again.');
  if(request.headers.get('sec-fetch-site')==='cross-site')throw new HttpError(403,'Open Oron and try again.');
  const contentType=request.headers.get('content-type')||'';
  // The simulated shop is plain HTML, so its own forms post like any shop's. A form post must name this site as its origin.
  const ownForm=allowForm&&contentType.includes('application/x-www-form-urlencoded')&&!!origin&&request.headers.get('sec-fetch-site')!=='same-site';
  if(!contentType.includes('application/json')&&!(allowMultipart&&contentType.includes('multipart/form-data'))&&!ownForm&&request.method!=='DELETE')throw new HttpError(415,'Use a JSON request.');
 }
 return user;
}
export async function ownerUser(request:Request, allowMultipart=false, allowForm=false){
 const user=await authenticatedRequest(request,allowMultipart,allowForm);
 // A rejected HTTP request must not perform the first-owner transition.
 await ownerForUser(user);
 return user;
}
export async function jsonBody(request:Request){
 if(Number(request.headers.get('content-length'))>150000)throw new HttpError(413,'Please use a shorter request.');
 const text=await request.text();if(text.length>150000)throw new HttpError(413,'Please use a shorter request.');
 try{return JSON.parse(text);}catch{throw new HttpError(400,'The request could not be read.');}
}
export function constantTimeEqual(a:string,b:string){if(!a||!b||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
