import assert from 'node:assert/strict';
import test from 'node:test';
import {readWordPressPosts} from '../lib/oron/wordpress-posts.ts';
import {readYouTubeUploads} from '../lib/oron/youtube-uploads.ts';
import {readYouTubeAtom} from '../lib/oron/youtube-atom.ts';
import {readVortex} from '../lib/oron/vortex-events.ts';
import {readSportsTeam} from '../lib/oron/openliga-watch.ts';
import {readFxRate} from '../lib/oron/ecb-market.ts';
import {readFilings} from '../lib/oron/sec-filings.ts';
const channel='youtube:UC_x5XG1OV2P6uZZ5FSM9Ttw' as const;
test('public monitor readers reject manual redirects before parsing or following them',async()=>{
 const calls:string[]=[];
 const redirect:typeof fetch=async(input,init)=>{
  calls.push(String(input));assert.equal(init?.redirect,'manual');
  return new Response('{"items":[],"error_code":"ITEM_NOT_FOUND"}',{status:302,headers:{location:'https://other.example/', 'content-type':'application/json','Retry-After':'3600'}});
 };
 const paths=[
  ()=>readWordPressPosts('wpcom:campusjournal',redirect),
  ()=>readYouTubeUploads(channel,'synthetic-key',redirect),
  ()=>readYouTubeAtom(channel,redirect),
  ()=>readVortex(redirect),
  ()=>readSportsTeam('openliga:pl:2026:5996:2617:scores',redirect),
  ()=>readFxRate('GBP',redirect),
  ()=>readFilings('sec:AAPL','fixture@example.invalid',redirect),
 ];
 for(const run of paths)await assert.rejects(run(),/redirect/i);
 assert.equal(calls.length,paths.length);assert.ok(calls.every(url=>!url.includes('other.example')));
});
