export const atomChannel='UC_x5XG1OV2P6uZZ5FSM9Ttw';
export const otherAtomChannel='UCsooa4yRKGN_zEE8iknghZA';
export function atomEntry(video:string, title:string, published:string, updated=published, channel=atomChannel, shorts=false) {
  return '<entry><id>yt:video:'+video+'</id><yt:videoId>'+video+'</yt:videoId><yt:channelId>'+channel+'</yt:channelId><title>'+title+'</title>'+
    '<link rel="alternate" href="https://www.youtube.com/'+(shorts?'shorts/':'watch?v=')+video+'"/>'+
    '<author><uri>https://www.youtube.com/channel/'+channel+'</uri></author><published>'+published+'</published><updated>'+updated+'</updated></entry>';
}
export function atomFeed(entries:string[], channel=atomChannel) {
  return '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">'+
    '<id>yt:channel:'+channel.slice(2)+'</id><yt:channelId>'+channel.slice(2)+'</yt:channelId>'+
    '<link rel="alternate" href="https://www.youtube.com/channel/'+channel+'"/>'+entries.join('')+'</feed>';
}
export const atomResponse=(xml:string)=>new Response(xml,{headers:{'Content-Type':'text/xml; charset=UTF-8'}});
