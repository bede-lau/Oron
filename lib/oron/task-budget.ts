import type {Data} from './store';
export type ModelInput={role:string;content:string};
/** Bounds serialized model input before dispatch; never truncates the owner's current request. */
export function boundModelInput(original:ModelInput[],maxChars=64000){
 if(!Number.isInteger(maxChars)||maxChars<12000)throw new TypeError('Input budget must be at least 12,000 characters.');
 const input=original.map(item=>({...item}));let reference:Data|null=null;
 try{reference=JSON.parse(input[0]?.content);}catch{/* Ordinary message-only input. */}
 const measure=()=>JSON.stringify(input).length;
 // The latest question is preserved. Older turns are removed before selected source evidence.
 while(measure()>maxChars&&input.length>2)input.splice(1,1);
 const dropped:Record<string,number>={};
 if(reference)for(const field of ['previousSessions','wiki','memories','sources']){
  while(measure()>maxChars&&Array.isArray(reference[field])&&reference[field].length){reference[field].pop();dropped[field]=(dropped[field]||0)+1;input[0].content=JSON.stringify(reference);}
 }
 if(measure()>maxChars)throw new RangeError('The request exceeds the bounded model input budget.');
 return {input,inputChars:measure(),dropped};
}
