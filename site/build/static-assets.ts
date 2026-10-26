/** The private dispatch path can enter the Worker before Cloudflare's asset router. */
export function staticAssetResponse(request: Request, assets?: Pick<Fetcher, 'fetch'>): Promise<Response> | null {
  if (!assets || !['GET', 'HEAD'].includes(request.method) || !new URL(request.url).pathname.startsWith('/_next/static/')) return null;
  return assets.fetch(request);
}
