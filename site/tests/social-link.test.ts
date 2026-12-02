import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const env = {
  ORON_SOCIAL_SERVICE_URL: 'https://social-test.up.railway.app',
  ORON_SOCIAL_SERVICE_TOKEN: 'local-fixture-only',
  OPENAI_API_KEY: 'local-fixture-only',
};
Object.assign(globalThis,{__socialTestEnv:env});
registerHooks({ resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'data:text/javascript,export const env=globalThis.__socialTestEnv',shortCircuit:true};
  if(specifier.startsWith('./')&&!/\.[a-z]+$/i.test(specifier))return next(specifier+'.ts',context);
  return next(specifier,context);
}});
const {socialLinkTurn,summarizeSocialLink}=await import('../lib/oron/social-link.ts');
const post='https://www.instagram.com/reel/DfF3eqGSKKc/';

test('a bare or explicit social read strips tracking and keeps required IDs',()=>{
  assert.deepEqual(socialLinkTurn(post+'?igsh=private-tracking'),{url:post,platform:'Instagram',prompt:''});
  assert.equal(socialLinkTurn('What’s said in '+post+'?')?.platform,'Instagram');
  assert.equal(socialLinkTurn('https://www.facebook.com/watch?v=1134423309335584&tracking=ignore')?.url,'https://www.facebook.com/watch?v=1134423309335584');
  assert.equal(socialLinkTurn('https://x.com/NASA/status/2045196611173671319')?.platform,'X');
  for(const input of ['Monitor '+post,'Send '+post+' to Jess and tell me what she says','Do not open '+post,post+' '+post,'https://instagram.com.local/reel/DfF3eqGSKKc/','https://you:secret@www.instagram.com/reel/DfF3eqGSKKc/','https://www.youtube.com/watch']) {
    assert.equal(socialLinkTurn(input),null,input);
  }
});

const encoded = btoa('fixture-not-real-media-more-than-24-characters');
const output = (fields:Record<string,string>)=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}]});

test('frames and an actual audio transcript are separately available to synthesis',async t=>{
  const observed:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:URL|string,init:RequestInit)=>{
    const url=new URL(input);
    assert.equal(init.redirect,'manual','Cloudflare Workers requires manual mode to reject redirects');
    observed.push(url.pathname);
    if(url.pathname==='/v1/read'){
      assert.deepEqual(JSON.parse(String(init.body)),{url:post});
      return Response.json({caption:'Post text',author:'NASA',frames:[{seconds:5,jpeg:encoded}],audio:encoded,hasAudio:true,duration:150});
    }
    if(url.pathname==='/v1/audio/transcriptions'){
      assert.equal((init.body as FormData).get('file') instanceof Blob,true);
      return Response.json({text:'This is the audio transcript'});
    }
    const body=JSON.parse(String(init.body));
    assert.equal(JSON.parse(body.input[0].content[0].text).currentDate,new Date().toISOString().slice(0,10));
    assert.match(body.input[0].content[0].text,/This is the audio transcript/);
    assert.equal(body.input[0].content[2].type,'input_image');
    return output({summary:'Sample summary',shown:'Capsule at 0:05',said:'Spoken words',caption:'Post text'});
  });
  const outcome=await summarizeSocialLink(socialLinkTurn(post)!);
  assert.deepEqual(observed,['/v1/read','/v1/audio/transcriptions','/v1/responses']);
  assert.equal(outcome.reply.sources[0].url,post);
  assert.deepEqual(outcome.reply.sections.map(item=>item.title),['What’s shown','What’s said','Post text','What I could verify']);
  assert.match(outcome.limitations.join(' '),/first 90 seconds/);
});

test('caption-only results never render hallucinated visual or audio sections',async t=>{
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{
    if(++requests===1)return Response.json({caption:'A caption',hasAudio:false});
    return output({summary:'Source caption',shown:'Invented scene',said:'Invented speech',caption:'Caption only'});
  });
  const outcome=await summarizeSocialLink(socialLinkTurn(post)!);
  assert.deepEqual(outcome.reply.sections.map(item=>item.title),['Post text','What I could verify']);
  assert.equal(requests,2);
});

test('title-only public metadata answers with exact title and creator without model calls',async t=>{
  const link = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:URL|string,init:RequestInit)=>{
    const pathname=new URL(input).pathname;
    requests.push(pathname);
    assert.equal(pathname,'/v1/read');
    assert.deepEqual(JSON.parse(String(init.body)),{url:link});
    return Response.json({caption:'Me at the zoo',author:'jawed',titleOnly:true,frames:[{seconds:0,jpeg:encoded}],audio:encoded});
  });
  const outcome=await summarizeSocialLink(socialLinkTurn('What’s shown and said in '+link+'?')!);
  assert.equal(outcome.read,true);
  assert.match(outcome.reply.summary,/metadata only.*couldn’t verify what’s shown or said/);
  assert.deepEqual(outcome.reply.sections,[{title:'Post title',items:['Me at the zoo']}]);
  assert.deepEqual(outcome.reply.sources,[{title:'jawed on YouTube',url:link}]);
  assert.deepEqual(outcome.stages,[]);
  assert.deepEqual(requests,['/v1/read']);
});

test('malformed evidence cannot trigger a summary model',async t=>{
  const requests:string[]=[];
  let current:unknown;
  t.mock.method(globalThis,'fetch',async(input:URL|string)=>{
    requests.push(new URL(input).pathname);
    return Response.json(current);
  });
  for(const payload of [null,[],{frames:[{}],images:[{}],audio:'not playable'}]){
    current=payload;
    const outcome=await summarizeSocialLink(socialLinkTurn(post)!);
    assert.equal(outcome.read,false);
    assert.deepEqual(outcome.reply.sections,[]);
    assert.deepEqual(outcome.stages,[]);
  }
  assert.deepEqual(requests,['/v1/read','/v1/read','/v1/read']);
});

test('unavailable provider never triggers OpenAI synthesis or substitutes a similar post',async t=>{
  let requests=0;
  t.mock.method(globalThis,'fetch',async()=>{ requests++; return new Response(null,{status:502}); });
  const outcome=await summarizeSocialLink(socialLinkTurn(post)!);
  assert.equal(outcome.read,false);
  assert.equal(requests,1);
  assert.match(outcome.reply.summary,/couldn’t open/);
});

test('a redirect is rejected without forwarding the authenticated request',async t=>{
  const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:URL|string,init:RequestInit)=>{
    requests.push(String(input));
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:302,headers:{location:'https://example.org/' }});
  });
  const outcome=await summarizeSocialLink(socialLinkTurn(post)!);
  assert.equal(outcome.read,false);
  assert.deepEqual(requests,['https://social-test.up.railway.app/v1/read']);
});

test('the reader origin is Railway, or one other origin named exactly twice',async t=>{
  const requests:string[]=[],settings=env as Record<string,string|undefined>,railway=env.ORON_SOCIAL_SERVICE_URL;
  t.after(()=>{settings.ORON_SOCIAL_SERVICE_URL=railway;delete settings.ORON_SOCIAL_SERVICE_APPROVED_ORIGIN;});
  t.mock.method(globalThis,'fetch',async(input:URL|string,init:RequestInit)=>{
    requests.push(String(input));
    assert.equal(init.redirect,'manual');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer local-fixture-only');
    return new Response(null,{status:502});
  });
  const attempt=async(url:string,approved?:string)=>{
    settings.ORON_SOCIAL_SERVICE_URL=url;
    if(approved===undefined)delete settings.ORON_SOCIAL_SERVICE_APPROVED_ORIGIN;else settings.ORON_SOCIAL_SERVICE_APPROVED_ORIGIN=approved;
    const before=requests.length;await summarizeSocialLink(socialLinkTurn(post)!);
    return requests.slice(before);
  };
  const reader='https://oron-social-reader.invalid';
  assert.deepEqual(await attempt(reader),[],'another origin alone is refused and never receives the token');
  assert.deepEqual(await attempt(reader,reader),[reader+'/v1/read']);
  for(const [url,approved] of [[reader,'https://other.invalid'],[reader+'/',reader],[reader,reader+'/'],[reader+'/path',reader+'/path'],['http://oron-social-reader.invalid','http://oron-social-reader.invalid'],[reader+':8443',reader+':8443'],['https://user@oron-social-reader.invalid','https://user@oron-social-reader.invalid'],[reader.toUpperCase(),reader.toUpperCase()]])
    assert.deepEqual(await attempt(url,approved),[],url+' with '+approved);
  // Going back to Railway needs only the URL; a leftover approved origin opens nothing else.
  assert.deepEqual(await attempt(railway,reader),[railway+'/v1/read']);
  assert.deepEqual(await attempt('https://evil.invalid',reader),[]);
});
