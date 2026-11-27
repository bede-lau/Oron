import {HttpError} from './auth';
import {readFilings,secContactReady,secIssuerPage,type SecIssuer} from './sec-filings';
import {runtime} from './store';
import {studentGrantCurrent,studentMutationGuard,studentSecFilingsEnabled,type StudentGrant} from './student-workspace';

export type StudentSecFilingsResult=
  |{kind:'available';issuer:SecIssuer;checkedAt:number;items:{form:string;acceptedAt:string;url:string}[];sourceUrl:string}
  |{kind:'unavailable';issuer:SecIssuer;reason:'configuration'|'provider';sourceUrl:string};

export async function studentSecFilings(grant:StudentGrant,input:unknown):Promise<StudentSecFilingsResult>{
  async function requireAccess(){
    if(!await studentGrantCurrent(grant)||!studentSecFilingsEnabled(grant.actor))
      throw new HttpError(404,'Student filing lookups are unavailable.');
  }
  await requireAccess();
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||!Object.hasOwn(input,'issuer'))
    throw new HttpError(400,'Choose Apple or Microsoft.');
  const {issuer}=input as {issuer:unknown};
  if(issuer!=='AAPL'&&issuer!=='MSFT')throw new HttpError(400,'Choose Apple or Microsoft.');
  const sourceUrl=secIssuerPage(issuer),contact=runtime().SEC_CONTACT_EMAIL;
  if(!secContactReady(contact)){
    await requireAccess();
    return {kind:'unavailable',issuer,reason:'configuration',sourceUrl};
  }
  let result:StudentSecFilingsResult;
  try{
    const guard={...studentMutationGuard(grant),stillEnrolled:()=>studentSecFilingsEnabled(grant.actor)};
    const filings=await readFilings(`sec:${issuer}`,contact,undefined,Date.now(),guard);
    result={kind:'available',issuer,checkedAt:Date.now(),sourceUrl:filings.feedUrl,items:filings.items.slice(0,5).map(item=>({form:item.form,acceptedAt:item.publishedAt,url:item.url}))};
  }catch(error){
    if(error instanceof HttpError&&error.status===404)throw error;
    result={kind:'unavailable',issuer,reason:'provider',sourceUrl};
  }
  await requireAccess();
  return result;
}
