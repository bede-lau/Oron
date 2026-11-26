// TfL's verified "tube" mode line IDs and display names.
export const tubeLines={
 bakerloo:'Bakerloo',central:'Central',circle:'Circle',district:'District','hammersmith-city':'Hammersmith & City',
 jubilee:'Jubilee',metropolitan:'Metropolitan',northern:'Northern',piccadilly:'Piccadilly',victoria:'Victoria','waterloo-city':'Waterloo & City',
} as const;
export type TubeLine=keyof typeof tubeLines;
export const tubeStatusPage='https://tfl.gov.uk/tube-dlr-overground/status/';
export const tubeApiUrl=(id:TubeLine)=>'https://api.tfl.gov.uk/Line/'+id+'/Status';
export function exactTubeLine(input:unknown):TubeLine|null {
 if(typeof input!=='string'||input.length>120)return null;
 const value=input.trim();
 for(const id of Object.keys(tubeLines) as TubeLine[]){
  if(value===tubeApiUrl(id)||value.toLowerCase()===id||value.toLowerCase()===tubeLines[id].toLowerCase())return id;
 }
 return null;
}
export function watchInterval(hours:number){
 return hours<1?Math.round(hours*60)+' minutes':hours+' '+(hours===1?'hour':'hours');
}
