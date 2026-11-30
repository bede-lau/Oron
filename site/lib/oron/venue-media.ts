/**
 * First-party venue media that is not on the venue's own host. Each entry is one publisher's own image store, pinned
 * to an exact host and path prefix: never a general CDN allowance. An image is accepted only with the page evidence
 * the caller already requires (the branch's own page declares it), and Oron never fetches it: Telegram does.
 */
const OWNED_MEDIA: ReadonlyArray<{ site: string; host: string; file: RegExp }> = [
  // dishoom.com serves every restaurant image from its own Sanity project and dataset. The file name carries the
  // asset hash and its pixel size; a query (crop, resize, signature) is never accepted.
  { site: 'dishoom.com', host: 'cdn.sanity.io', file: /^\/images\/daku84np\/production\/[a-f0-9]{40}-(\d{2,5})x(\d{2,5})\.(?:jpe?g|png|webp)$/ },
];

const bareHost = (value: string) => value.toLowerCase().replace(/^www\./, '');

/** The image is on the venue's own site, or in that venue's pinned image store. Query, port and credentials are refused. */
export function isVenueOwnedImage(image: string, siteUrl: string): boolean {
  let url: URL, site: string;
  try { url = new URL(image); site = bareHost(new URL(siteUrl).hostname); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return false;
  if (!site) return false;
  if (url.hostname === site || url.hostname.endsWith(`.${site}`)) return /\.(?:jpe?g|png|webp)$/i.test(url.pathname);
  return OWNED_MEDIA.some(entry => {
    if (entry.site !== site || entry.host !== url.hostname) return false;
    const size = entry.file.exec(url.pathname);
    if (!size) return false;
    const width = Number(size[1]), height = Number(size[2]);
    return width + height <= 10000 && Math.max(width, height) / Math.min(width, height) <= 20;
  });
}

/**
 * A branch photo whose official page is gone. The record is one exact image on the brand's own site that the
 * brand's own branch page linked in that branch's gallery (archived copy of the page, checked by hand: the shop
 * front with its sign). It is used only when the owner asks for a photo of that exact branch and no live page
 * declares the place, and it says nothing about opening hours or whether the branch is open. No dead page is linked.
 */
const ARCHIVED_BRANCH_PHOTOS: ReadonlyArray<{ site: string; branch: string; label: string; website: string; photo: string }> = [
  { site: 'francomanca.co.uk', branch: 'canarywharf', label: 'Canary Wharf', website: 'https://www.francomanca.co.uk/', photo: 'https://www.francomanca.co.uk/wp-content/uploads/2023/06/Canary-Wharf-moodboard-3.jpg' },
];

/** `named` is asked about each recorded branch of the site, written with only a-z and 0-9 kept ("canarywharf"). */
export function archivedBranchPhoto(siteHost: string, named: (branch: string) => boolean): { label: string; website: string; photo: string } | null {
  const site = bareHost(siteHost);
  const record = ARCHIVED_BRANCH_PHOTOS.find(entry => entry.site === site && named(entry.branch));
  return record ? { label: record.label, website: record.website, photo: record.photo } : null;
}
