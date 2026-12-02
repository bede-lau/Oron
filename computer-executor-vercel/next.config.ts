import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// The candidate imports the existing executor modules from the repository, unmodified.
const repository = join(dirname(fileURLToPath(import.meta.url)), '..');
const config: NextConfig = {
  poweredByHeader: false,
  outputFileTracingRoot: repository,
  turbopack: { root: repository },
  serverExternalPackages: ['@e2b/desktop', 'e2b', 'playwright', '@libsql/client'],
  // Only the executor's five paths exist. Everything else, including the framework's own endpoints such as
  // /_next/image, goes to a handler that answers 404. A routing rule, not middleware: middleware would make
  // the server read a request body before the handler's own bounds apply.
  async rewrites() {
    return { beforeFiles: [{ source: '/:path((?!health$|jobs$|job$|cancel$|reconcile$|closed$).*)', destination: '/closed' }], afterFiles: [], fallback: [] };
  },
};
export default config;
