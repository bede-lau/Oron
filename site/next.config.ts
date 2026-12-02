import type { NextConfig } from "next";

// The Sites build (vinext) leaves ORON_HOST unset and resolves `cloudflare:workers` to the platform.
// The native Next.js build for Vercel names its host and gets the Vercel composition root instead.
const vercelHost = process.env.ORON_HOST === "vercel";

const nextConfig: NextConfig = vercelHost
  ? {
      turbopack: {
        // ORON_HOST_AUTH=oidc selects the root that adds provider sign-in (docs/vercel-runtime/OIDC.md).
        // ORON_HOST_MODE=production selects the production root (docs/vercel-runtime/PRODUCTION.md); it wins over the preview roots.
        // ORON_HOST_MODE=production-fixture is test only: the production composition over local fixture stores
        // (tests/fixtures/production-fixture-root.ts). On the platform it selects the real, closed production root.
        resolveAlias: { "cloudflare:workers": process.env.ORON_HOST_MODE === "production-fixture" && !process.env.VERCEL ? "./tests/fixtures/production-fixture-root.ts" : process.env.ORON_HOST_MODE === "production" || process.env.ORON_HOST_MODE === "production-fixture" ? "./lib/host/vercel/production-composition.ts" : process.env.ORON_HOST_AUTH === "oidc" ? "./lib/host/vercel/oidc-composition.ts" : "./lib/host/vercel/composition.ts" },
      },
      async rewrites() {
        return [
          { source: "/signin-with-chatgpt", destination: "/host-access/signin" },
          { source: "/signout-with-chatgpt", destination: "/host-access/signout" },
        ];
      },
    }
  : {
      /* config options here */
    };

export default nextConfig;
