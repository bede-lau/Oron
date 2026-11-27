// Invented transcripts, not recordings or model outputs. One exact reference row per utterance.
// All relative dates use 2026-11-27T00:15Z, with London selected unless the speaker gives another zone.
import type {CommitmentFields} from '../../../lib/oron/student-commitment-capture.ts';
const london='Europe/London';
type Example={label:string;text:string;expected:CommitmentFields;ready:boolean};
function example(label:string,text:string,task:string,person: string|null, date:string,time:string,timeZone=london):Example{
 const personState=person===null?'unresolved':person?'named':'none';
 return {label,text,expected:{task,person:person??'',personState,date,time,timeZone},ready:!!date&&!!time&&!!timeZone&&person!==null};
}
export const commitmentUtterances:Example[]=[
 example('literal multiword name','I promised Āria Ng I’d send her the diagram by tomorrow at four pm','send her the diagram','Āria Ng','2026-11-28','16:00'),
 example('spoken lead and relative day in explicit zone','Um, I promised Nia I would send her the map by tomorrow at four pm America/Los_Angeles','send her the map','Nia','2026-11-27','16:00','America/Los_Angeles'),
 example('unambiguous UTC and dotted meridiem','Capture a commitment: Email the rota to D’Arcy by tomorrow at 6 p.m. UTC','Email the rota to D’Arcy','D’Arcy','2026-11-28','18:00','UTC'),
 example('hyphenated name and noon','Okay, I told Mina-Lee I’ll bring the sketch by tomorrow at noon','bring the sketch','Mina-Lee','2026-11-28','12:00'),
 example('midnight on specified day','Capture a commitment: Finish the poster by 2026-12-02 at midnight','Finish the poster','','2026-12-02','00:00'),
 example('personal task no invented person','Capture my commitment: Read the play by tomorrow at 09:15','Read the play','','2026-11-28','09:15'),
 example('hedged name','I told Priya I think I would return the coat by tomorrow at 16:00','return the coat',null,'2026-11-28','16:00'),
 example('competing names','I promised Mina or Meena I’d return the atlas by tomorrow at 5pm','return the atlas',null,'2026-11-28','17:00'),
 example('pronoun only','I promised them I would return the atlas by tomorrow at 5pm','return the atlas',null,'2026-11-28','17:00'),
 example('relationship only','I told my tutor I would bring the portfolio by tomorrow at 5pm','bring the portfolio',null,'2026-11-28','17:00'),
 example('uncased spelling needs explicit review','I promised nora I would help by tomorrow at 5pm','help',null,'2026-11-28','17:00'),
 example('ambiguous numeric date','I promised Lai I would send it by 03/04/2027 at noon','send it','Lai','',''),
 example('impossible calendar date','I promised Lai I would send it by 2027-02-31 at noon','send it','Lai','','12:00'),
 example('vague weekday','I promised Tariq I would help by Friday afternoon','help','Tariq','',''),
 example('alternative deadline','I promised Ana I would read by today or by tomorrow at 10:00','read','Ana','',''),
 example('spoken self-correction','I promised Ana I would read by tomorrow at four, actually five pm','read','Ana','',''),
 example('bare ambiguous hour','I promised Mira I would pack by tomorrow at four','pack','Mira','2026-11-28',''),
 example('ambiguous timezone and relative date','I promised Rue I would send it by tomorrow at 4pm CST','send it','Rue','','16:00',''),
 example('lowercase ambiguous timezone','I promised Rue I would send it by tomorrow at 4pm ist','send it','Rue','','16:00',''),
 example('two explicit days','I promised Eli I would pack by today and tomorrow at 16:00','pack','Eli','',''),
 example('lowercase unsupported zone after 24-hour clock','I promised May I would call by tomorrow at 09:00 jst','call','May','','09:00',''),
 example('lowercase opaque zone after meridiem','I promised Jo I would call by 2026-11-28 at four pm hkt','call','Jo','2026-11-28','16:00',''),
 example('unknown IANA zone, absolute date retained','I promised Rue I would send it by 2026-11-29 at 4pm Mars/Olympus','send it','Rue','2026-11-29','16:00',''),
 example('method is not a deadline','Capture a commitment: Deliver the exhibit by hand','Deliver the exhibit by hand','','',''),
 example('location is not a deadline','Capture a commitment: Leave the portfolio by the side entrance','Leave the portfolio by the side entrance','','',''),
 example('method demonstrative after exact recipient','Capture a commitment: send to Maya by this route','send to Maya by this route','Maya','',''),
 example('location with the end of','Capture a commitment: Leave the print by the end of the hall','Leave the print by the end of the hall','','',''),
 example('qualified relative week stays unresolved','Capture a commitment: Write the chapter by next Friday','Write the chapter','','',''),
 example('method plus actual deadline','Capture a commitment: Deliver the exhibit by hand by tomorrow at noon','Deliver the exhibit by hand','','2026-11-28','12:00'),
];
