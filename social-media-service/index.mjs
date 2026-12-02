import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseFragment } from 'parse5';

const run = promisify(execFile);
const DOM_BYTES = 2_500_000;
const VIDEO_BYTES = 25_000_000;
const AUDIO_SECONDS = 90;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const sites = {
  instagram: ['www.instagram.com'],
  facebook: ['www.facebook.com', 'm.facebook.com'],
  x: ['cdn.syndication.twimg.com', 'publish.twitter.com'],
  youtube: ['www.youtube.com'],
  tiktok: ['www.tiktok.com'],
  reddit: ['www.reddit.com'],
  bluesky: ['public.api.bsky.app'],
};
const assets = {
  instagram: ['cdninstagram.com', 'fbcdn.net'],
  facebook: ['fbcdn.net'],
  x: ['video.twimg.com', 'pbs.twimg.com'],
  reddit: ['v.redd.it', 'i.redd.it'],
  bluesky: ['video.bsky.app', 'cdn.bsky.app'],
};

function allowed(url, hosts, subdomains = false) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    hosts.some(host => url.hostname === host || (subdomains && url.hostname.endsWith('.' + host)));
}

async function publicFetch(input, hosts, signal, { media = false } = {}) {
  let url = new URL(input);
  for (let hop = 0; hop <= 2; hop++) {
    if (!allowed(url, hosts, media)) throw Error('destination');
    const result = await fetch(url, {
      redirect: 'manual', signal,
      headers: media ? { 'User-Agent': USER_AGENT } : {
        'User-Agent': USER_AGENT, 'Accept-Language': 'en-GB,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none',
        'Sec-Fetch-User': '?1', 'Upgrade-Insecure-Requests': '1',
      },
    });
    if (result.status >= 300 && result.status < 400 && result.headers.has('location')) {
      url = new URL(result.headers.get('location'), url);
      await result.body?.cancel();
      continue;
    }
    if (!result.ok) { await result.body?.cancel(); throw Error('source-unavailable'); }
    return { result, url };
  }
  throw Error('redirect');
}

async function limited(response, max) {
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    throw Error('size');
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error('body');
  const parts = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); throw Error('size'); }
    parts.push(value);
  }
  return Buffer.concat(parts, size);
}

const attr = (node, key) => node.attrs?.find(item => item.name === key)?.value || '';
function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.childNodes || []) {
    const hit = find(child, predicate);
    if (hit) return hit;
  }
}
function textOf(node) {
  if (!node || ['script', 'style', 'noscript'].includes(node.nodeName)) return '';
  return node.value ?? (node.childNodes || []).map(textOf).join(' ');
}
const clean = (value, limit = 3200) => typeof value === 'string'
  ? value.replace(/https?:\/\/[^\s<>]+/giu, '[link]').replace(/\s+/gu, ' ').trim().slice(0, limit)
  : '';
function fromField(html, key) {
  const match = new RegExp('"' + key + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")').exec(html);
  try { return match ? JSON.parse(match[1]) : null; } catch { return null; }
}
function mediaUrl(candidate, platform) {
  try { const url = new URL(candidate); return allowed(url, assets[platform] || [], true) ? url.href : null; }
  catch { return null; }
}
const validId = /^[0-9]{5,25}$/;
const embedId = /^[A-Za-z0-9_-]{4,40}$/;

export function parseTarget(raw) {
  if (typeof raw !== 'string' || raw.length > 900) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname;
  const bits = url.pathname.split('/').filter(Boolean);
  if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(host) && bits.length === 2 && ['reel','p','tv','reels'].includes(bits[0]) && embedId.test(bits[1])) {
    const kind = bits[0] === 'reels' ? 'reel' : bits[0];
    return { platform: 'instagram', id: bits[1], url: `https://www.instagram.com/${kind}/${bits[1]}/` };
  }
  if (['facebook.com','www.facebook.com','m.facebook.com'].includes(host)) {
    const id = bits[0] === 'reel' ? bits[1] : bits[0] === 'watch' ? url.searchParams.get('v') : bits.length === 3 && bits[1] === 'videos' ? bits[2] : null;
    if (id && validId.test(id)) return { platform: 'facebook', id, url: `https://www.facebook.com/reel/${id}/` };
    if (bits.length === 3 && bits[0] === 'share' && ['r','v'].includes(bits[1]) && embedId.test(bits[2])) return { platform: 'facebook-share', url: `https://www.facebook.com/share/${bits[1]}/${bits[2]}/` };
  }
  if (['x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com'].includes(host)) {
    const match = /^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/(\d{5,25})(?:\/(?:photo|video)\/[1-4])?\/?$/.exec(url.pathname);
    if (match) return { platform: 'x', id: match[1], url: `https://x.com/i/web/status/${match[1]}` };
  }
  if (['youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(host)) {
    const id = host === 'youtu.be' && bits.length === 1 ? bits[0] : bits[0] === 'shorts' && bits.length === 2 ? bits[1] : bits[0] === 'watch' ? url.searchParams.get('v') : null;
    if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return { platform: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` };
  }
  if (['tiktok.com','www.tiktok.com'].includes(host) && /^\/@[A-Za-z0-9_.]{1,40}\/video\/\d{5,25}\/?$/.test(url.pathname)) return { platform: 'tiktok', url: url.origin.replace(/^https:\/\/tiktok.com$/, 'https://www.tiktok.com') + url.pathname };
  if (['reddit.com','www.reddit.com','old.reddit.com'].includes(host)) {
    const match = /^\/r\/([A-Za-z0-9_]{1,40})\/comments\/([a-z0-9]{4,12})(?:\/[A-Za-z0-9_-]+)?\/?$/.exec(url.pathname);
    if (match) return { platform: 'reddit', id: match[2], url: `https://www.reddit.com/r/${match[1]}/comments/${match[2]}/` };
  }
  if (host === 'bsky.app' && bits.length === 4 && bits[0] === 'profile' && bits[2] === 'post' && /^[A-Za-z0-9.:-]{3,253}$/.test(bits[1]) && /^[a-z0-9]{5,30}$/.test(bits[3])) {
    return { platform: 'bluesky', actor: bits[1], id: bits[3], url: `https://bsky.app/profile/${bits[1]}/post/${bits[3]}` };
  }
  return null;
}

async function get(target, input, signal) {
  const { result } = await publicFetch(input, sites[target.platform], signal);
  return (await limited(result, DOM_BYTES)).toString('utf8');
}

async function readPost(target, signal) {
  if (target.platform === 'instagram') {
    const html = await get(target, target.url + 'embed/captioned/', signal);
    const dom = parseFragment(html);
    const caption = find(dom, n => attr(n, 'class').split(' ').includes('Caption'));
    const author = textOf(find(caption || dom, n => attr(n, 'class').split(' ').includes('CaptionUsername')));
    let context, media;
    try {
      const payload = JSON.parse(fromField(html, 'contextJSON'));
      context = payload.context;
      media = payload.gql_data?.shortcode_media;
    } catch { /* The visible post may still have a caption. */ }
    if (context?.shortcode && context.shortcode !== target.id) throw Error('wrong-post');
    const bound = media?.shortcode === target.id ? media : null;
    return { author: clean(bound?.owner?.username || author, 120),
      caption: clean(bound?.edge_media_to_caption?.edges?.[0]?.node?.text || textOf(caption).trim().replace(author.trim(), '').trim()),
      video: mediaUrl(bound?.video_url, target.platform),
      images: [mediaUrl(bound?.display_url, target.platform)].filter(Boolean) };
  }
  if (target.platform === 'facebook') {
    const endpoint = new URL('https://www.facebook.com/plugins/video.php');
    endpoint.searchParams.set('href', target.url);
    endpoint.searchParams.set('show_text', 'true');
    const html = await get(target, endpoint, signal);
    const dom = parseFragment(html);
    const caption = find(dom, n => attr(n, 'data-testid') === 'post_message');
    const player = find(dom, n => n.nodeName === 'video');
    const videoId = fromField(html, 'video_id');
    const bound = videoId === target.id && Boolean(player);
    const author = find(dom, n => attr(n, 'class').split(' ').includes('_90h_'));
    return { author: clean(textOf(author),120), caption: clean(textOf(caption)),
      video: bound ? mediaUrl(fromField(html, 'sd_src') || fromField(html, 'hd_src'), target.platform) : null, images: [] };
  }
  if (target.platform === 'x') {
    const url = new URL('https://cdn.syndication.twimg.com/tweet-result');
    url.searchParams.set('id', target.id);
    url.searchParams.set('lang', 'en');
    url.searchParams.set('token', '0');
    let post;
    try { post = JSON.parse(await get(target, url, signal)); } catch { /* Try public oEmbed below. */ }
    if (post?.id_str === target.id && typeof post.text === 'string') {
      const media = Array.isArray(post.mediaDetails) ? post.mediaDetails.slice(0, 4) : [];
      const candidate = media.flatMap(item => Array.isArray(item.video_info?.variants) ? item.video_info.variants : [])
        .filter(item => item.content_type === 'video/mp4' && mediaUrl(item.url, 'x'))
        .sort((a,b) => (a.bitrate || 0)-(b.bitrate || 0))[0];
      const images = media.filter(item => item.type === 'photo').map(item => mediaUrl(item.media_url_https, 'x')).filter(Boolean);
      return { author: clean(post.user?.name, 120), caption: clean(textOf(parseFragment(post.text.replace(/</g,'&lt;')))), video: candidate?.url, images };
    }
    const embed = new URL('https://publish.twitter.com/oembed');
    embed.searchParams.set('url', target.url);
    embed.searchParams.set('omit_script', 'true');
    const data = JSON.parse(await get(target, embed, signal));
    const dom = parseFragment(data.html || '');
    return { author: clean(data.author_name, 120), caption: clean(textOf(find(dom, n => n.nodeName === 'p'))), images: [] };
  }
  if (target.platform === 'youtube' || target.platform === 'tiktok') {
    const endpoint = new URL(target.platform === 'youtube' ? 'https://www.youtube.com/oembed' : 'https://www.tiktok.com/oembed');
    endpoint.searchParams.set('url', target.url);
    endpoint.searchParams.set('format', 'json');
    const data = JSON.parse(await get(target, endpoint, signal));
    return { author: clean(data.author_name, 120), caption: clean(data.title), titleOnly: true, images: [] };
  }
  if (target.platform === 'reddit') {
    const data = JSON.parse(await get(target, target.url.slice(0,-1) + '.json?raw_json=1&limit=1', signal));
    const item = data?.[0]?.data?.children?.[0]?.data;
    if (item?.id !== target.id || item.over_18 || item.removed_by_category) return {images: []};
    return { author: clean(item.author, 120), caption: clean([item.title,item.selftext].filter(Boolean).join('\n')), video: mediaUrl(item.secure_media?.reddit_video?.fallback_url, 'reddit'), images: [mediaUrl(item.url, 'reddit')].filter(value => value?.includes('i.redd.it/')) };
  }
  let actor = target.actor;
  if (!actor.startsWith('did:')) {
    const endpoint = new URL('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle');
    endpoint.searchParams.set('handle', actor);
    actor = JSON.parse(await get(target, endpoint, signal)).did;
  }
  if (typeof actor !== 'string' || !/^did:[a-z0-9:.-]+$/.test(actor)) return { images: [] };
  const endpoint = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread');
  endpoint.searchParams.set('uri', `at://${actor}/app.bsky.feed.post/${target.id}`);
  endpoint.searchParams.set('depth', '0');
  const item = JSON.parse(await get(target, endpoint, signal)).thread?.post;
  if (item?.uri !== endpoint.searchParams.get('uri')) return {images: []};
  return {author: clean(item.author?.displayName || item.author?.handle,120), caption: clean(item.record?.text),
    images: (Array.isArray(item.embed?.images) ? item.embed.images.slice(0, 3) : []).map(img => mediaUrl(img.fullsize,'bluesky')).filter(Boolean)};
}

const ffEnv = { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C', AV_LOG_FORCE_NOCOLOR: '1' };
async function ff(executable, args, signal) {
  return run(executable, args, { signal, timeout: 14_000, maxBuffer: 160_000, env: ffEnv, killSignal: 'SIGKILL' });
}
const prefix = ['-hide_banner', '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1'];
async function readVideo(bytes, signal) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw Error('format');
  const dir = await mkdtemp(join(tmpdir(), 'oron-video-'));
  try {
    const source = join(dir, 'clip.mp4');
    await writeFile(source, bytes, { mode: 0o600 });
    const { stdout } = await ff('ffprobe', ['-v','error','-protocol_whitelist','file,pipe','-f','mov','-show_entries','format=duration:stream=codec_type','-of','json',source], signal);
    const probe = JSON.parse(stdout);
    const duration = Number(probe.format?.duration);
    if (!Number.isFinite(duration) || duration < 0.15 || duration > 1800) throw Error('duration');
    const frames = [];
    const shownUntil = Math.min(duration, AUDIO_SECONDS);
    const times = [...new Set([0.05, 0.2, 0.5, 0.78, 0.94].map(fraction => Math.round(fraction * shownUntil * 10) / 10))];
    for (const seconds of times) {
      const file = join(dir, 'frame.jpg');
      try {
        await ff('ffmpeg', [...prefix,'-y','-protocol_whitelist','file,pipe','-ss',String(seconds),'-f','mov','-i',source,'-an','-frames:v','1','-vf','scale=640:640:force_original_aspect_ratio=decrease','-q:v','5','-threads','1',file], signal);
        if ((await stat(file)).size <= 220_000) frames.push({seconds, jpeg: (await readFile(file)).toString('base64')});
      } catch { if (signal.aborted) break; }
      await rm(file, {force: true});
    }
    let audio = null;
    const hasAudio = probe.streams?.some(stream => stream.codec_type === 'audio') === true;
    if (hasAudio && !signal.aborted) {
      const file = join(dir, 'clip.mp3');
      try {
        await ff('ffmpeg', [...prefix,'-protocol_whitelist','file,pipe','-f','mov','-i',source,'-t',String(AUDIO_SECONDS),'-vn','-ac','1','-ar','16000','-b:a','32k',file], signal);
        const sound = await readFile(file);
        if (sound.length > 200 && sound.length <= 450_000) audio = sound.toString('base64');
      } catch { /* The response reports audio extraction separately. */ }
    }
    return { frames, audio, hasAudio, duration, sampledUntil: shownUntil };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function evidence(target, signal) {
  if (target.platform === 'facebook-share') {
    const { result, url } = await publicFetch(target.url, sites.facebook, signal);
    await result.body?.cancel();
    target = parseTarget(url.href);
    if (target?.platform !== 'facebook') throw Error('source-unavailable');
  }
  const post = await readPost(target, signal);
  const output = { platform: target.platform, author: post.author || '', caption: post.caption || '',
    titleOnly: post.titleOnly === true, frames: [], images: [], audio: null, hasAudio: null,
    duration: null, sampledUntil: null, mediaError: null };
  if (post.video) {
    try {
      const { result } = await publicFetch(post.video, assets[target.platform], signal, {media: true});
      Object.assign(output, await readVideo(await limited(result, VIDEO_BYTES), signal));
    } catch (error) { output.mediaError = error.message === 'size' ? 'size' : 'unavailable'; }
  }
  if (!output.frames.length) {
    for (const image of (post.images || []).slice(0, 3)) {
      try {
        const { result } = await publicFetch(image, assets[target.platform], signal, {media: true});
        const mime = result.headers.get('content-type')?.split(';')[0];
        if (!['image/jpeg','image/png','image/webp'].includes(mime)) { await result.body?.cancel(); continue; }
        output.images.push({ mime, base64: (await limited(result, 400_000)).toString('base64') });
      } catch { /* Partial post evidence remains useful. */ }
    }
  }
  return output;
}

function respond(response, status, body) {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
let active = 0;
const secret = process.env.ORON_SOCIAL_SERVICE_TOKEN || '';
const authorized = supplied => {
  const a = Buffer.from(typeof supplied === 'string' ? supplied : '');
  const b = Buffer.from('Bearer ' + secret);
  return secret.length >= 32 && a.length === b.length && timingSafeEqual(a, b);
};
const server = createServer({ requestTimeout: 8_000, headersTimeout: 4_000 }, async (request, response) => {
  if (request.method === 'GET' && request.url === '/healthz') return respond(response, secret.length >= 32 ? 200 : 503, { service: 'oron-social-media', ready: secret.length >= 32 });
  if (request.method !== 'POST' || request.url !== '/v1/read') return respond(response, 404, {error:'route'});
  if (!authorized(request.headers.authorization)) return respond(response, 401, {error:'auth'});
  if (active >= 2) return respond(response, 429, {error:'busy'});
  active++;
  const caller = new AbortController();
  response.on('close', () => caller.abort());
  const signal = AbortSignal.any([caller.signal, AbortSignal.timeout(38_000)]);
  try {
    let data = '';
    for await (const chunk of request) {
      data += chunk;
      if (Buffer.byteLength(data) > 2048) { respond(response, 413, {error:'size'}); return; }
    }
    let target;
    try { target = parseTarget(JSON.parse(data).url); } catch { /* Invalid input. */ }
    if (!target) return respond(response, 400, {error:'link'});
    const output = await evidence(target, signal);
    return respond(response, 200, output);
  } catch { return respond(response, 502, {error:'source-unavailable'}); }
  finally { active--; }
});
if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  server.listen(Number(process.env.PORT || 8080), '0.0.0.0');
}
