export function calendarStamp(time:number){return new Date(time).toISOString().slice(0,19).replace(/[-:]/g,'');}
export function venueEvent(post:number,title:string,start:number,created:number,checked:number,extra=''){
  return ['BEGIN:VEVENT','DTSTART;TZID=UTC+0:'+calendarStamp(start),'DTSTAMP:'+calendarStamp(checked),'CREATED:'+calendarStamp(created),'LAST-MODIFIED:'+calendarStamp(checked),
    'UID:'+post+'-'+Math.floor(start/1000)+'-'+Math.floor(start/1000+3600)+'@www.vortexjazz.co.uk','SUMMARY:'+title,
    'URL:https://www.vortexjazz.co.uk/event/event-'+post+'/','LOCATION:11 Gillett Square\\, London\\, N16 8AZ',extra,'END:VEVENT'].filter(Boolean).join('\r\n');
}
export function venueCalendar(events:string[]){
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Vortex Jazz Club - ECPv4.1.3//NONSGML v1.0//EN','X-WR-CALNAME:Vortex Jazz Club',...events,'END:VCALENDAR'].join('\r\n');
}
export const venueResponse=(events:string[])=>new Response(venueCalendar(events),{headers:{'content-type':'text/calendar; charset=UTF-8'}});
