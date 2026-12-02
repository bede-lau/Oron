import { fileURLToPath } from "node:url";

// The service modules live one directory up and are shared with the Railway server.
const serviceRoot = fileURLToPath(new URL("../", import.meta.url));

/** @type {import("next").NextConfig} */
export default {
  poweredByHeader: false,
  outputFileTracingRoot: serviceRoot,
  turbopack: { root: serviceRoot },
  serverExternalPackages: ["@libsql/client", "@vercel/sandbox"],
};
