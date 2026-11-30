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

/**
 * One exact branch whose official page Oron cannot always read (it answers bots with 403, or is larger than the
 * page cap). The record repeats what that branch's own page declares, checked by hand: its address, its canonical
 * page, its menu page and its own photo in the brand's pinned image store. It is used only when the owner or the
 * reply names that exact branch, the brand's own site is in the search results, and the page read gave nothing; a
 * page that was read and declares a place always wins, and a page that answered "not found" is never replaced.
 */
const PINNED_BRANCHES: ReadonlyArray<{ site: string; branch: string; label: string; address: string; website: string; menu: string; photo: string }> = [
  { site: 'dishoom.com', branch: 'kingscross', label: 'King’s Cross', address: '5 Stable Street, London, N1C 4AB', website: 'https://www.dishoom.com/kings-cross/', menu: 'https://www.dishoom.com/menu/kings-cross-all-day/', photo: 'https://cdn.sanity.io/images/daku84np/production/41b3db5e44ed4caf35ec7d050df139c49d1fc0cd-1200x800.jpg' },
];

/** `named` is asked about each recorded branch of the site, written with only a-z and 0-9 kept ("kingscross"). */
export function pinnedBranch(siteHost: string, named: (branch: string) => boolean): { label: string; address: string; website: string; menu: string; photo: string } | null {
  const site = bareHost(siteHost);
  const record = PINNED_BRANCHES.find(entry => entry.site === site && named(entry.branch) && isVenueOwnedImage(entry.photo, entry.website));
  return record ? { label: record.label, address: record.address, website: record.website, menu: record.menu, photo: record.photo } : null;
}

/** The canonical pages of the pinned branches `named` accepts: Oron may read one as that branch's official page. */
export function pinnedBranchPages(named: (site: string, branch: string, website: string) => boolean): string[] {
  return PINNED_BRANCHES.filter(entry => named(entry.site, entry.branch, entry.website)).map(entry => entry.website);
}
