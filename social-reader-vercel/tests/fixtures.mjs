// Synthetic sources: a local server standing in for the allowed public hosts, and a small MP4 made locally.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const FFMPEG = process.env.ORON_SOCIAL_FFMPEG_PATH || '/usr/bin/ffmpeg';
export const FFPROBE = process.env.ORON_SOCIAL_FFPROBE_PATH || '/usr/bin/ffprobe';
export const TOKEN = 'synthetic-social-reader-token-0123456789abcdef';

export function syntheticMp4({ audio = true, seconds = 2 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oron-social-fixture-'));
  try {
    const file = join(dir, 'clip.mp4');
    const inputs = ['-f', 'lavfi', '-i', `testsrc=size=320x240:rate=10:duration=${seconds}`];
    if (audio) inputs.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`);
    execFileSync(FFMPEG, ['-v', 'error', '-y', ...inputs, '-c:v', 'mpeg4', '-q:v', '8', ...(audio ? ['-c:a', 'aac', '-b:a', '48k'] : []), '-movflags', '+faststart', file]);
    return readFileSync(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const post = (id, data) => JSON.stringify([{ data: { children: [{ data: { id, author: 'synthetic_author', title: 'Synthetic post', selftext: '', ...data } }] } }]);

/** `routes`: (host, path, request, response, state) => true when it answered. Every request is recorded. */
export async function fixtureServer(clip) {
  const seen = [], open = new Set(), state = { closed: [] };
  const hang = (key, request) => { request.on('close', () => state.closed.push(key)); };
  const server = createServer((request, response) => {
    const host = request.headers['x-fixture-host'] || '', path = request.url;
    seen.push({ host, scheme: request.headers['x-fixture-scheme'], path, headers: request.headers });
    const json = body => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(body); };
    const media = body => { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length }); response.end(body); };
    const redirect = location => { response.writeHead(302, { location }); response.end(); };
    const reddit = /^\/r\/synthetic\/comments\/([a-z0-9]+)\.json/.exec(path);
    if (host === 'www.reddit.com' && reddit) {
      const id = reddit[1], video = name => ({ secure_media: { reddit_video: { fallback_url: `https://v.redd.it/${name}/clip.mp4` } } });
      if (id === 'clip01') return json(post(id, { title: 'Synthetic clip https://example.invalid/track?token=abc and more', ...video('ok') }));
      if (id === 'mute01') return json(post(id, video('mute')));
      if (id === 'big001') return json(post(id, video('declared-big')));
      if (id === 'big002') return json(post(id, video('stream-big')));
      if (id === 'hop001') return json(post(id, video('hop-allowed')));
      if (id === 'hop002') return json(post(id, video('hop-outside')));
      if (id === 'hop003') return json(post(id, video('hop-loop')));
      if (id === 'hop004') return json(post(id, video('hop-http')));
      if (id === 'image1') return json(post(id, { url: 'https://i.redd.it/picture.png' }));
      if (id === 'text01') return json(post(id, { selftext: 'Body text' }));
      if (id === 'slow01') return hang('post', request);
      if (id === 'slow02') return json(post(id, video('slow')));
      if (id === 'away01') return redirect('https://evil.invalid/r/synthetic/comments/away01.json');
      if (id === 'gone01') { response.writeHead(404); return response.end('gone'); }
      if (id === 'huge01') { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(Buffer.alloc(2_600_000, 0x20)); }
    }
    if (host === 'v.redd.it') {
      if (path === '/ok/clip.mp4') return media(clip.withAudio);
      if (path === '/mute/clip.mp4') return media(clip.silent);
      if (path === '/declared-big/clip.mp4') { response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 25_000_001 }); return response.end(); }
      if (path === '/stream-big/clip.mp4') {
        response.writeHead(200, { 'content-type': 'video/mp4' });
        let sent = 0; const chunk = Buffer.alloc(1_000_000);
        const push = () => { while (sent < 26_000_000) { sent += chunk.length; if (!response.write(chunk)) return response.once('drain', push); } response.end(); };
        response.on('error', () => {}); request.on('close', () => { sent = Infinity; state.closed.push('stream-big'); });
        return push();
      }
      if (path === '/hop-allowed/clip.mp4') return redirect('https://cdn.v.redd.it/ok/clip.mp4');
      if (path === '/hop-outside/clip.mp4') return redirect('https://evil.invalid/ok/clip.mp4');
      if (path === '/hop-http/clip.mp4') return redirect('http://v.redd.it/ok/clip.mp4');
      if (path.startsWith('/hop-loop/')) return redirect('https://v.redd.it/hop-loop/again.mp4');
      if (path === '/slow/clip.mp4') return hang('media', request);
    }
    if (host === 'cdn.v.redd.it' && path === '/ok/clip.mp4') return media(clip.withAudio);
    if (host === 'i.redd.it' && path === '/picture.png') { response.writeHead(200, { 'content-type': 'image/png' }); return response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')); }
    if (host === 'www.instagram.com' && path === '/reel/SYNTH123/embed/captioned/') {
      const context = JSON.stringify({ context: { shortcode: 'SYNTH123' }, gql_data: { shortcode_media: { shortcode: 'SYNTH123', owner: { username: 'synthetic_maker' }, edge_media_to_caption: { edges: [{ node: { text: 'A synthetic reel' } }] }, video_url: 'https://scontent.cdninstagram.com/ok/clip.mp4' } } });
      response.writeHead(200, { 'content-type': 'text/html' });
      return response.end(`<html><body><div class="Caption"><a class="CaptionUsername">synthetic_maker</a> A synthetic reel</div><script>window.x={"contextJSON":${JSON.stringify(context)}}</script></body></html>`);
    }
    if (host === 'scontent.cdninstagram.com' && path === '/ok/clip.mp4') return media(clip.withAudio);
    response.writeHead(404); response.end('no fixture');
  });
  server.on('connection', socket => { open.add(socket); socket.on('close', () => open.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, state, close: () => new Promise(resolve => { for (const socket of open) socket.destroy(); server.close(resolve); }) };
}
export const link = id => `https://www.reddit.com/r/synthetic/comments/${id}/`;
