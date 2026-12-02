// The compiled candidate (`next build`, then two `next start` instances sharing one lease store) against
// synthetic sources, compared with the vendored Railway service run as its own process on the same
// fixtures. No request leaves the machine: tests/intercept.mjs sends every outbound fetch to the fixture
// server. Run `npm run build` first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { FFMPEG, FFPROBE, TOKEN, fixtureServer, link, syntheticMp4 } from './fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const preload = fileURLToPath(new URL('./intercept.mjs', import.meta.url));
const freePort = () => new Promise((resolve, reject) => { const probe = netServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const clip = { withAudio: syntheticMp4(), silent: syntheticMp4({ audio: false }) };
const work = mkdtempSync(join(tmpdir(), 'oron-social-e2e-'));
const leaseFile = join(work, 'leases.sqlite');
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
  const item = { child, output: '', send: client(port) };
  child.stdout.on('data', chunk => { item.output += chunk; }); child.stderr.on('data', chunk => { item.output += chunk; });
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null) throw Error(`process exited:\n${item.output}`);
    try { await item.send('/healthz', { method: 'GET' }); return item; } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
  }
  throw Error(`no answer:\n${item.output}`);
}
const settings = { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', ORON_SOCIAL_READER: 'vercel', ORON_SOCIAL_SERVICE_TOKEN: TOKEN, ORON_SOCIAL_FFMPEG_PATH: FFMPEG, ORON_SOCIAL_FFPROBE_PATH: FFPROBE, ORON_SOCIAL_READER_STORE: 'sqlite-fixture', ORON_SOCIAL_READER_FIXTURE_DB: leaseFile };
async function candidate(env = settings) {
  assert.ok(existsSync(join(root, '.next/BUILD_ID')), 'Run npm run build first.');
  const port = await freePort();
  return launch(['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], [], env, port);
}
async function railway() {
  const port = await freePort();
  // The vendored service finds ffmpeg and ffprobe on PATH, as in its image.
  return launch([fileURLToPath(new URL('../../social-media-service/index.mjs', import.meta.url))], [], { PORT: String(port), ORON_SOCIAL_SERVICE_TOKEN: TOKEN, CWD: fileURLToPath(new URL('../../social-media-service/', import.meta.url)) }, port);
}
const leaseRows = () => { const db = new DatabaseSync(leaseFile, { timeout: 5000 }); try { return db.prepare('SELECT key FROM keys').all().length; } finally { db.close(); } };
const read = (instance, url, options = {}) => instance.send('/v1/read', { body: { url }, ...options });
const requestsTo = host => sources.seen.filter(entry => entry.host === host);
const tmpClips = () => readdirSync(tmpdir()).filter(name => name.startsWith('oron-video-')).length;

const one = await candidate(), two = await candidate(), baseline = await railway();

test('same answers as the Railway service on every synthetic source', async () => {
  const ids = ['clip01', 'mute01', 'big001', 'big002', 'hop001', 'hop002', 'hop003', 'hop004', 'image1', 'text01', 'away01', 'gone01', 'huge01'];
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
  // Leases left by a crashed instance block both instances, and are replaced once expired.
  const db = new DatabaseSync(leaseFile, { timeout: 5000 });
  try {
    for (const slot of [0, 1]) db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?)').run('social-reader:lease:' + slot, 'crashed', Date.now() - 30_000);
    assert.equal((await read(two, link('text01'))).status, 429);
    db.prepare("UPDATE keys SET updated_at=?").run(Date.now() - 60_001);
    assert.equal((await read(two, link('text01'))).status, 200);
    db.prepare('DELETE FROM keys').run();
  } finally { db.close(); }
});

test('the 38 second deadline', { timeout: 60_000 }, async () => {
  const answer = await read(one, link('slow01'));
  assert.deepEqual([answer.status, answer.json], [502, { error: 'source-unavailable' }]);
  assert.ok(answer.ms >= 37_500 && answer.ms < 39_000, `answered after ${answer.ms} ms, inside the app's 39 second wait`);
  assert.equal(leaseRows(), 0);
});

test('credentials and sources stay out of answers, logs and upstream requests', async () => {
  for (const entry of sources.seen) {
    assert.equal(entry.headers.authorization, undefined);
    assert.equal(JSON.stringify(entry.headers).includes(TOKEN), false);
  }
  for (const instance of [one, two]) assert.equal(instance.output.includes(TOKEN), false);
  const refused = await read(one, link('gone01'));
  assert.equal(refused.text, '{"error":"source-unavailable"}');
});

test('off without the approved configuration, and not ready without a store', async () => {
  for (const change of [{ ORON_SOCIAL_READER: '' }, { ORON_SOCIAL_SERVICE_TOKEN: TOKEN.slice(0, 31) }, { ORON_SOCIAL_FFMPEG_PATH: 'ffmpeg' }]) {
    const off = await candidate({ ...settings, ...change });
    for (const [path, method] of [['/healthz', 'GET'], ['/v1/read', 'POST']]) assert.equal((await off.send(path, { method, token: change.ORON_SOCIAL_SERVICE_TOKEN ?? TOKEN, body: method === 'POST' ? { url: link('text01') } : undefined })).status, 404);
    off.child.kill('SIGKILL');
  }
  for (const change of [{ ORON_SOCIAL_READER_STORE: '' }, { VERCEL_ENV: 'production' }]) {
    const storeless = await candidate({ ...settings, ...change });
    assert.equal((await storeless.send('/healthz', { method: 'GET' })).status, 503);
    assert.equal((await read(storeless, link('text01'))).status, 503);
    assert.equal((await read(storeless, link('text01'), { token: 'x' })).status, 401);
    storeless.child.kill('SIGKILL');
  }
});
