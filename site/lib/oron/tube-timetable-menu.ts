import {tubeLines} from './tube-lines';

export const timetableLines = {bakerloo:tubeLines.bakerloo, jubilee:tubeLines.jubilee};
export type TimetableLine = keyof typeof timetableLines;
export const timetableStations: Record<string,string> = {
  '940GZZLUWLO':'Waterloo', '940GZZLUCHX':'Charing Cross', '940GZZLUOXC':'Oxford Circus',
  '940GZZLUBST':'Baker Street', '940GZZLUWSM':'Westminster', '940GZZLUGPK':'Green Park',
};
// Central section only, ordered in TfL's published direction for each line.
const corridors = {
  bakerloo:{direction:'outbound',stops:['940GZZLUWLO','940GZZLUCHX','940GZZLUOXC','940GZZLUBST']},
  jubilee:{direction:'inbound',stops:['940GZZLUWLO','940GZZLUWSM','940GZZLUGPK','940GZZLUBST']},
};
export const timetablePlanner='https://tfl.gov.uk/plan-a-journey/';
export function directionFor(line:TimetableLine,from:string,to:string){
  const route=corridors[line],start=route.stops.indexOf(from),end=route.stops.indexOf(to);
  if(start<0||end<0||start===end)return null;
  return start<end?route.direction:route.direction==='inbound'?'outbound':'inbound';
}
export function directLines(from:string,to:string){
  return (Object.keys(timetableLines) as TimetableLine[]).filter(line=>directionFor(line,from,to));
}
export type TimetableResult = {
  date:string; from:string; to:string; line:TimetableLine; checkedAt:number; pattern?:string;
  rows:{depart:string;arrive:string}[]; message:string; source?:string;
};
