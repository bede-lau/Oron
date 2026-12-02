/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  // Only /healthz and /v1/read exist. Everything else, including the framework's own endpoints such as the
  // image optimizer at /_next/image, is sent to a handler that answers 404 before any file or framework
  // route is considered. This is a routing rule, not middleware: middleware makes the server read the whole
  // request body before the handler runs, which would take a stalled upload out of the handler's deadline.
  async rewrites() {
    return { beforeFiles: [{ source: '/:path((?!healthz$|v1/read$|closed$).*)', destination: '/closed' }], afterFiles: [], fallback: [] };
  },
  // When pinned binaries are packaged with the function, list them here so they are traced into it, e.g.
  // outputFileTracingIncludes: { '/v1/read': ['./bin/ffmpeg', './bin/ffprobe'] },
};
