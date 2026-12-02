// The compiled candidate (`next build`, then two `next start` instances sharing one lease store) against
// synthetic sources, compared with the vendored Railway service run as its own process on the same
// fixtures. No request leaves the machine: tests/intercept.mjs sends every outbound fetch to the fixture
// server. Run `npm run build` first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FFMPEG, FFPROBE, GENERATOR, LEASE_HOST, LEASE_TOKEN, TOKEN, fixtureServer, link, syntheticMp4 } from './fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const preload = fileURLToPath(new URL('./intercept.mjs', import.meta.url));
const freePort = () => new Promise((resolve, reject) => { const probe = netServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const clip = { withAudio: syntheticMp4(), silent: syntheticMp4({ audio: false }), h264: syntheticMp4({ h264: true }) };
const work = mkdtempSync(join(tmpdir(), 'oron-social-e2e-'));
const sources = await fixtureServer(clip);
const children = [];
test.after(async () => { for (const child of children) child.kill('SIGKILL'); await sources.close(); rmSync(work, { recursive: true, force: true }); });

function client(port) {
  return (path, { method = 'POST', token = TOKEN, body, signal } = {}) => new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const started = Date.now();
    const outgoing = httpRequest({ host: '127.0.0.1', port, method, path, signal, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}) } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: response.statusCode, headers: response.headers, text, json, ms: Date.now() - started }); });
    });
    outgoing.on('error', reject); outgoing.end(bytes);
  });
}
async function launch(command, args, env, port) {
  const child = spawn(process.execPath, [...command, ...args], { cwd: env.CWD ?? root, env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_OPTIONS: `--import ${preload}`, SOCIAL_FIXTURE_ORIGIN: sources.origin, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const item = { child, port, output: '', send: client(port) };
  child.stdout.on('data', chunk => { item.output += chunk; }); child.stderr.on('data', chunk => { item.output += chunk; });
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null) throw Error(`process exited:\n${item.output}`);
    try { await item.send('/healthz', { method: 'GET' }); return item; } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  throw Error(`no answer:\n${item.output}`);
}
const settings = { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ORON_SOCIAL_READER: 'vercel', ORON_SOCIAL_SERVICE_TOKEN: TOKEN, ORON_SOCIAL_FFMPEG_PATH: FFMPEG, ORON_SOCIAL_FFPROBE_PATH: FFPROBE, ORON_SOCIAL_READER_LEASE_URL: `https://${LEASE_HOST}`, ORON_SOCIAL_READER_LEASE_TOKEN: LEASE_TOKEN };
async function candidate(env = settings) {
  assert.ok(existsSync(join(root, '.next/BUILD_ID')), 'Run npm run build first.');
  const port = await freePort();
  return launch(['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], [], env, port);
}
async function railway() {
  const port = await freePort();
  // The vendored service finds ffmpeg and ffprobe on PATH, as in its image.
  return launch([fileURLToPath(new URL('../../social-media-service/index.mjs', import.meta.url))], [], { PORT: String(port), ORON_SOCIAL_SERVICE_TOKEN: TOKEN, PATH: `${dirname(FFMPEG)}:${process.env.PATH}`, CWD: fileURLToPath(new URL('../../social-media-service/', import.meta.url)) }, port);
}
const leaseTable = () => sources.leases.prepare("SELECT name FROM sqlite_master WHERE name='social_reader_leases'").get() !== undefined;
const leaseRows = () => leaseTable() ? sources.leases.prepare('SELECT COUNT(*) AS n FROM social_reader_leases').get().n : 0;
const storeNow = () => sources.leases.prepare("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS at").get().at;
/** Mean absolute difference, in grey levels, between a JPEG and the source clip at `seconds` (both via the full FFmpeg, 64x48 grey). */
function pictureDifference(jpeg, source, seconds) {
  const picture = join(work, 'frame.jpg'), video = join(work, 'source.mp4');
  writeFileSync(picture, jpeg); writeFileSync(video, source);
  const grey = args => execFileSync(GENERATOR, ['-v', 'error', ...args, '-frames:v', '1', '-vf', 'scale=64:48,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 });
  const got = grey(['-i', picture]), want = grey(['-ss', String(seconds), '-i', video]);
  let total = 0;
  for (let index = 0; index < want.length; index += 1) total += Math.abs(got[index] - want[index]);
  return total / want.length;
}
/** The MP3 decoded by the full FFmpeg: its length in seconds, tone frequency (from zero crossings) and RMS level. */
function soundOf(mp3) {
  const file = join(work, 'sound.mp3');
  writeFileSync(file, mp3);
  const pcm = execFileSync(GENERATOR, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'], { maxBuffer: 1 << 24 });
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
  let crossings = 0, energy = 0;
  for (let index = 1; index < samples.length; index += 1) { if ((samples[index - 1] < 0) !== (samples[index] < 0)) crossings += 1; energy += samples[index] * samples[index]; }
  const seconds = samples.length / 16000;
  return { seconds, hertz: crossings / 2 / seconds, rms: Math.sqrt(energy / samples.length) };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** A request whose body is written by hand, so it can stall, dribble or never end. */
function upload(instance, { declared, write }) {
  return new Promise(resolve => {
    const started = Date.now();
    const outgoing = httpRequest({ host: '127.0.0.1', port: instance.port, method: 'POST', path: '/v1/read', headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json', ...(declared ? { 'content-length': declared } : { 'transfer-encoding': 'chunked' }) } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { stop(); let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* not JSON */ } resolve({ status: response.statusCode, json, ms: Date.now() - started }); });
    });
    const stop = write(outgoing) ?? (() => {});
    outgoing.on('error', error => { stop(); resolve({ error, ms: Date.now() - started }); });
  });
}
const read = (instance, url, options = {}) => instance.send('/v1/read', { body: { url }, ...options });
const requestsTo = host => sources.seen.filter(entry => entry.host === host);
const tmpClips = () => readdirSync(tmpdir()).filter(name => name.startsWith('oron-video-')).length;

const one = await candidate(), two = await candidate(), baseline = await railway();

test('same answers as the Railway service on every synthetic source', async () => {
  const ids = ['clip01', 'mute01', 'h26401', 'big001', 'big002', 'hop001', 'hop002', 'hop003', 'hop004', 'image1', 'text01', 'away01', 'gone01', 'huge01'];
  const urls = [...ids.map(link), 'https://www.instagram.com/reel/SYNTH123/', 'https://evil.invalid/post', 'http://www.reddit.com/r/synthetic/comments/clip01/'];
  const timings = [];
  for (const url of urls) {
    const expected = await read(baseline, url), actual = await read(one, url);
    assert.deepEqual([actual.status, actual.json], [expected.status, expected.json], url);
    assert.equal(actual.headers['cache-control'], 'no-store');
    assert.match(actual.headers['content-type'], /^application\/json/);
    timings.push(`${url.split('/').at(-2) || url}: ${actual.status} ${actual.ms} ms (Railway process ${expected.ms} ms)`);
  }
  console.log(timings.join('\n'));
  for (const request of [{ method: 'GET' }, { token: null, body: { url: link('clip01') } }, { token: TOKEN + 'x', body: { url: link('clip01') } }, { body: 'x'.repeat(2049) }, { body: '{' }]) {
    const expected = await baseline.send('/v1/read', request), actual = await one.send('/v1/read', request);
    assert.deepEqual([actual.status, actual.json], [expected.status, expected.json]);
  }
  for (const path of ['/healthz', '/v1/other', '/']) {
    const expected = await baseline.send(path, { method: 'GET' }), actual = await one.send(path, { method: 'GET' });
    assert.equal(actual.status, expected.status, path);
    if (path === '/healthz') assert.deepEqual(actual.json, expected.json);
  }
});

test('a small MP4 gives frames and audio within the output bounds', async () => {
  const answer = await read(one, link('clip01'));
  assert.equal(answer.status, 200);
  const out = answer.json;
  assert.equal(out.platform, 'reddit');
  assert.equal(out.hasAudio, true);
  assert.ok(out.duration > 1.5 && out.duration < 2.6, `duration ${out.duration}`);
  assert.ok(out.frames.length >= 3 && out.frames.length <= 5, `${out.frames.length} frames`);
  for (const frame of out.frames) { const jpeg = Buffer.from(frame.jpeg, 'base64'); assert.deepEqual([jpeg[0], jpeg[1]], [0xff, 0xd8]); assert.ok(jpeg.length <= 220_000); }
  // The pictures are the clip's pictures: each frame, decoded by the full FFmpeg, is close to the same instant
  // of the source decoded and scaled by the full FFmpeg. A build that scales wrongly fails here.
  for (const frame of out.frames) {
    const difference = pictureDifference(Buffer.from(frame.jpeg, 'base64'), clip.withAudio, frame.seconds);
    assert.ok(difference < 6, `frame at ${frame.seconds}s differs from the source by ${difference.toFixed(1)} grey levels on average`);
  }
  // An H.264 clip with AAC audio, the usual form of a social video.
  const h264 = (await read(one, link('h26401'))).json;
  assert.ok(h264.frames.length >= 3 && h264.hasAudio === true && Buffer.from(h264.audio, 'base64').length > 200);
  for (const frame of h264.frames) assert.ok(pictureDifference(Buffer.from(frame.jpeg, 'base64'), clip.h264, frame.seconds) < 6);
  // The sound is the clip's sound: decoded, both MP3s are two seconds of the 440 Hz tone the clips were made with.
  for (const [name, answer] of [['mpeg4 with aac', out], ['h264 with aac', h264]]) {
    const sound = soundOf(Buffer.from(answer.audio, 'base64'));
    assert.ok(sound.seconds > 1.9 && sound.seconds < 2.3, `${name}: ${sound.seconds.toFixed(2)} s of audio`);
    assert.ok(Math.abs(sound.hertz - 440) < 15, `${name}: tone at ${sound.hertz.toFixed(1)} Hz`);
    assert.ok(sound.rms > 1000, `${name}: level ${sound.rms.toFixed(0)}`);
    console.log(`${name}: decoded audio ${sound.seconds.toFixed(2)} s, ${sound.hertz.toFixed(1)} Hz, rms ${sound.rms.toFixed(0)}`);
  }
  const again = await read(two, link('clip01'));
  assert.deepEqual(again.json, out, 'the same clip gives the same answer, byte for byte, on the other instance');
  const audio = Buffer.from(out.audio, 'base64');
  assert.ok(audio.length > 200 && audio.length <= 450_000);
  assert.equal(out.caption.includes('example.invalid'), false, 'links in captions are replaced');
  assert.match(out.caption, /\[link\]/);
  assert.equal((await read(one, link('mute01'))).json.hasAudio, false);
  const reel = (await read(two, 'https://www.instagram.com/reel/SYNTH123/')).json;
  assert.deepEqual([reel.author, reel.caption, reel.frames.length > 0], ['synthetic_maker', 'A synthetic reel', true]);
  assert.equal(tmpClips(), 0, 'no clip is left on disk');
  console.log(`clip ${clip.withAudio.length} bytes -> ${answer.text.length} byte answer in ${answer.ms} ms`);
});

test('size and redirect refusals', async () => {
  assert.equal((await read(one, link('big001'))).json.mediaError, 'size');
  const streamed = await read(one, link('big002'));
  assert.equal(streamed.json.mediaError, 'size');
  assert.ok(sources.state.closed.includes('stream-big'), 'the oversized download was cut off, not drained');
  assert.equal((await read(one, link('hop001'))).json.frames.length > 0, true, 'one hop inside the allowed media hosts');
  const loops = () => requestsTo('v.redd.it').filter(entry => entry.path.startsWith('/hop-loop/')).length, loopsBefore = loops();
  for (const id of ['hop002', 'hop003', 'hop004']) { const out = (await read(one, link(id))).json; assert.deepEqual([out.mediaError, out.frames.length], ['unavailable', 0], id); }
  assert.equal((await read(one, link('away01'))).status, 502);
  assert.equal((await read(one, link('huge01'))).status, 502, 'a post document over 2.5 MB');
  assert.equal(requestsTo('evil.invalid').length, 0, 'a refused destination is never contacted');
  assert.equal(sources.seen.filter(entry => entry.scheme !== 'https:').length, 0, 'nothing is fetched over plain http');
  assert.equal(loops() - loopsBefore, 3, 'three requests, then the redirect chain is refused');
});

test('two instances share the limit of two; a cancelled read stops its work and frees its slot', async () => {
  assert.equal(leaseRows(), 0);
  const a = new AbortController(), b = new AbortController();
  const first = read(one, link('slow01'), { signal: a.signal }).catch(error => error);
  const second = read(two, link('slow02'), { signal: b.signal }).catch(error => error);
  for (let attempt = 0; attempt < 100 && leaseRows() < 2; attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(leaseRows(), 2);
  for (const instance of [one, two]) { const busy = await read(instance, link('text01')); assert.deepEqual([busy.status, busy.json], [429, { error: 'busy' }]); }
  const before = sources.seen.length;
  a.abort(); b.abort();
  await Promise.all([first, second]);
  for (let attempt = 0; attempt < 100 && (leaseRows() > 0 || !sources.state.closed.includes('post') || !sources.state.closed.includes('media')); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(leaseRows(), 0, 'both slots are free again');
  assert.ok(sources.state.closed.includes('post') && sources.state.closed.includes('media'), 'the upstream requests were aborted');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sources.seen.length, before, 'nothing more was fetched after the caller left');
  assert.equal(tmpClips(), 0);
  for (const instance of [one, two]) assert.equal((await read(instance, link('text01'))).status, 200);
  // Stale rows are judged by the store's clock: 30 seconds old still blocks, 60 seconds old is replaced.
  for (const slot of [0, 1]) sources.leases.prepare('INSERT INTO social_reader_leases (slot,holder,taken_at) VALUES (?,?,?)').run(slot, 'crashed', storeNow() - 30_000);
  assert.equal((await read(two, link('text01'))).status, 429);
  sources.leases.prepare('UPDATE social_reader_leases SET taken_at=?').run(storeNow() - 60_001);
  assert.equal((await read(two, link('text01'))).status, 200);
  sources.leases.prepare('DELETE FROM social_reader_leases').run();
});

test('an upload that stalls, dribbles, never ends or is abandoned does not keep a lease', { timeout: 60_000 }, async () => {
  const before = sources.seen.length;
  const endless = await upload(one, { write: outgoing => { const timer = setInterval(() => outgoing.write(Buffer.alloc(600, 0x20)), 50); return () => clearInterval(timer); } });
  const [stalled, dribbled, third] = await Promise.all([
    upload(one, { declared: 100, write: outgoing => { outgoing.write('{"url":'); } }),
    upload(two, { write: outgoing => { const timer = setInterval(() => outgoing.write(' '), 500); return () => clearInterval(timer); } }),
    // Both slots are held by the two uploads above for as long as they are allowed to stall.
    (async () => { await pause(2000); return read(two, link('text01')); })(),
  ]);
  assert.deepEqual([third.status, third.json], [429, { error: 'busy' }]);
  assert.deepEqual([stalled.status, stalled.json], [408, { error: 'timeout' }]);
  assert.ok(stalled.ms >= 7_500 && stalled.ms < 10_000, `stalled upload answered after ${stalled.ms} ms`);
  assert.deepEqual([dribbled.status, dribbled.json], [408, { error: 'timeout' }]);
  assert.ok(dribbled.ms >= 7_500 && dribbled.ms < 10_000, `dribbled upload answered after ${dribbled.ms} ms`);
  assert.deepEqual([endless.status, endless.json], [413, { error: 'size' }]);
  const abandoned = upload(two, { declared: 100, write: outgoing => { outgoing.write('{'); setTimeout(() => outgoing.destroy(), 500); } });
  for (let attempt = 0; attempt < 40 && leaseRows() < 1; attempt += 1) await pause(25);
  assert.equal(leaseRows(), 1, 'the abandoned upload held a slot while it was open');
  await abandoned;
  for (let attempt = 0; attempt < 80 && leaseRows() > 0; attempt += 1) await pause(25);
  assert.equal(leaseRows(), 0, 'and released it when the caller left');
  assert.equal(sources.seen.length, before, 'no source was contacted for any of them');
  console.log(`stalled upload: 408 after ${stalled.ms} ms; dribbled: 408 after ${dribbled.ms} ms; endless: 413 after ${endless.ms} ms`);
});

test('the 38 second deadline: both reads end, their slots are free and nothing is fetched afterwards', { timeout: 60_000 }, async () => {
  const taken = storeNow();
  const [post, media] = await Promise.all([read(one, link('slow01')), read(two, link('slow02'))]);
  assert.deepEqual([post.status, post.json], [502, { error: 'source-unavailable' }]);
  assert.ok(post.ms >= 37_500 && post.ms < 39_000, `answered after ${post.ms} ms, inside the app's 39 second wait`);
  // A media download still open at the deadline is cut and reported, as on Railway.
  assert.deepEqual([media.status, media.json.mediaError, media.json.frames.length], [200, 'unavailable', 0]);
  assert.ok(media.ms >= 37_500 && media.ms < 39_000, `answered after ${media.ms} ms`);
  assert.equal(leaseRows(), 0);
  assert.ok(storeNow() - taken < 45_000, 'both leases were given back well inside the 60 second expiry');
  const after = sources.seen.length;
  await pause(3000);
  assert.equal(sources.seen.length, after, 'no request to any source after the deadline');
  assert.ok(sources.state.closed.filter(key => key === 'post').length >= 2 && sources.state.closed.filter(key => key === 'media').length >= 2, 'the open upstream requests were closed');
  assert.equal(tmpClips(), 0);
});

test('an instance killed while holding both slots: nobody gets a slot before the store clock passes the expiry', { timeout: 120_000 }, async () => {
  const doomed = await candidate();
  const hanging = [read(doomed, link('slow01')).catch(() => null), read(doomed, link('slow01')).catch(() => null)];
  for (let attempt = 0; attempt < 100 && leaseRows() < 2; attempt += 1) await pause(50);
  assert.equal(leaseRows(), 2);
  const takenAt = sources.leases.prepare('SELECT MAX(taken_at) AS at FROM social_reader_leases').get().at;
  const holders = sources.leases.prepare('SELECT holder FROM social_reader_leases ORDER BY slot').all().map(row => row.holder);
  doomed.child.kill('SIGKILL');
  await Promise.all(hanging);
  let granted = null, refusals = 0;
  while (granted === null) {
    const answer = await read(refusals % 2 ? one : two, link('text01'));
    if (answer.status === 200) granted = storeNow(); else { assert.equal(answer.status, 429); refusals += 1; await pause(1500); }
    assert.ok(storeNow() - takenAt < 70_000, 'the slot was never re-issued');
  }
  assert.ok(granted - takenAt >= 60_000, `first grant ${granted - takenAt} ms after the dead holder's lease began`);
  assert.ok(refusals >= 30, `${refusals} refusals while the dead instance's leases were live`);
  // The granted read replaced one dead row and removed its own; the other dead row stays until it is replaced.
  const left = sources.leases.prepare('SELECT holder,taken_at FROM social_reader_leases').all();
  assert.ok(left.length <= 1 && left.every(row => holders.includes(row.holder) && row.taken_at <= storeNow() - 60_000));
  const [a, b] = await Promise.all([read(one, link('text01')), read(two, link('text01'))]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  // Whether the second dead row was replaced depends on whether those two reads overlapped; a row that is
  // still there is the dead holder's and is expired. No live lease remains.
  const stale = sources.leases.prepare('SELECT holder,taken_at FROM social_reader_leases').all();
  assert.ok(stale.length <= 1 && stale.every(row => holders.includes(row.holder) && row.taken_at <= storeNow() - 60_000));
  sources.leases.prepare('DELETE FROM social_reader_leases').run();
  console.log(`dead instance: ${refusals} refusals, first grant ${granted - takenAt} ms after its lease began`);
});

test('credentials and sources stay out of answers, logs and upstream requests', async () => {
  for (const entry of sources.seen) {
    assert.equal(entry.headers.authorization, undefined);
    assert.equal(JSON.stringify(entry.headers).includes(TOKEN), false);
    assert.equal(JSON.stringify(entry.headers).includes(LEASE_TOKEN), false);
  }
  // The lease database sees only its own token, on the one pipeline path, and never the caller's bearer.
  assert.ok(sources.leaseCalls.length > 0);
  for (const call of sources.leaseCalls) assert.deepEqual([call.path, call.authorization], ['/v2/pipeline', 'Bearer ' + LEASE_TOKEN]);
  for (const instance of [one, two]) assert.equal(instance.output.includes(LEASE_TOKEN), false);
  assert.deepEqual(sources.leases.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name), ['social_reader_leases'], 'the only thing the reader ever created');
  for (const instance of [one, two]) assert.equal(instance.output.includes(TOKEN), false);
  const refused = await read(one, link('gone01'));
  assert.equal(refused.text, '{"error":"source-unavailable"}');
});

test('nothing but the two reader paths is served, including the framework\'s own endpoints', async () => {
  // Next serves an image optimizer and a Server Action entry by default, used or not. The rewrite in next.config.mjs closes them.
  for (const [path, options] of [['/_next/image?url=%2Fx.png&w=64&q=75', { method: 'GET' }], ['/_next/image?url=https%3A%2F%2Fevil.invalid%2Fx.png&w=64&q=75', { method: 'GET' }], ['/_next/image', { method: 'GET' }], ['/_next/static/chunks/x.js', { method: 'GET' }], ['/favicon.ico', { method: 'GET' }], ['/', { method: 'GET' }], ['/', { body: 'x' }], ['/v1/read/extra', { body: {} }]]) {
    const answer = await one.send(path, options);
    assert.deepEqual([answer.status, answer.text], [404, '{"error":"route"}'], path);
  }
  const action = await new Promise((resolve, reject) => { const outgoing = httpRequest({ host: '127.0.0.1', port: one.port, method: 'POST', path: '/', headers: { 'next-action': 'abc', 'content-type': 'text/plain', 'content-length': 1 } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }); outgoing.on('error', reject); outgoing.end('x'); });
  assert.equal(action, 404);
  // Path matching is case-insensitive in the rewrite and case-sensitive in routing: this one falls to the framework's plain 404.
  assert.equal((await one.send('/V1/READ', { body: {} })).status, 404);
  assert.equal((await one.send('/healthz', { method: 'GET' })).status, 200);
  assert.equal(requestsTo('evil.invalid').length, 0);
});

test('off without the approved configuration, and not ready without a store', async () => {
  for (const change of [{ ORON_SOCIAL_READER: '' }, { ORON_SOCIAL_SERVICE_TOKEN: TOKEN.slice(0, 31) }, { ORON_SOCIAL_FFMPEG_PATH: 'ffmpeg' }]) {
    const off = await candidate({ ...settings, ...change });
    for (const [path, method] of [['/healthz', 'GET'], ['/v1/read', 'POST']]) assert.equal((await off.send(path, { method, token: change.ORON_SOCIAL_SERVICE_TOKEN ?? TOKEN, body: method === 'POST' ? { url: link('text01') } : undefined })).status, 404);
    off.child.kill('SIGKILL');
  }
  for (const change of [{ ORON_SOCIAL_READER_LEASE_URL: '' }, { ORON_SOCIAL_READER_LEASE_TOKEN: 'short' }, { ORON_SOCIAL_READER_LEASE_URL: 'http://' + LEASE_HOST }, { ORON_PERSISTENCE_DATABASE_URL: `libsql://${LEASE_HOST}` },
    { ORON_SOCIAL_READER_LEASE_URL: '', ORON_SOCIAL_READER_STORE: 'sqlite-fixture', ORON_SOCIAL_READER_FIXTURE_DB: join(work, 'fixture.sqlite'), VERCEL_ENV: 'production' }]) {
    const storeless = await candidate({ ...settings, ...change });
    assert.equal((await storeless.send('/healthz', { method: 'GET' })).status, 503);
    assert.equal((await read(storeless, link('text01'))).status, 503);
    assert.equal((await read(storeless, link('text01'), { token: 'x' })).status, 401);
    storeless.child.kill('SIGKILL');
  }
  // A wrong database token, or a database that is down at first use: closed, and open again once it answers.
  const denied = await candidate({ ...settings, ORON_SOCIAL_READER_LEASE_TOKEN: LEASE_TOKEN + 'x' });
  assert.equal((await read(denied, link('text01'))).status, 503);
  denied.child.kill('SIGKILL');
  sources.state.leaseDown = true;
  const late = await candidate();
  try { assert.equal((await read(late, link('text01'))).status, 503); } finally { sources.state.leaseDown = false; }
  assert.equal((await read(late, link('text01'))).status, 200);
  // A database that goes away later: reads are refused, not run without a lease.
  sources.state.leaseDown = true;
  const seen = sources.seen.length;
  try { assert.equal((await read(late, link('text01'))).status, 503); } finally { sources.state.leaseDown = false; }
  assert.equal(sources.seen.length, seen);
  late.child.kill('SIGKILL');
});
