/**
 * Composition root for the Vercel production host (docs/vercel-runtime/PRODUCTION.md). Selected at build time by
 * `ORON_HOST_MODE=production` (next.config.ts). It shares nothing with the preview roots: no fixture store, no
 * preview session, no synthetic mode. Everything it does is in `lib/host/production/host.ts`; this file only
 * binds that to the process environment, the hosted store connector and the request.
 */
import { after } from "next/server";
import { headers } from "next/headers";
import { createProductionHost } from "../production/host";
import { connectHostedStores } from "./hosted-connect";
import { hostDatabase } from "../cutover/runtime";
import { storeAccountDirectory } from "../identity-link/sites";

const host = createProductionHost({
  env: process.env,
  connect: connectHostedStores,
  fenced: hostDatabase,
  requestHeaders: () => headers(),
  directory: storeAccountDirectory,
  after: work => after(work),
});

export const HOST_KIND = host.HOST_KIND;
export const PRODUCTION_HOST = host.PRODUCTION_HOST;
export const env = host.env;
export const waitUntil = host.waitUntil;
export const hostAuth = host.hostAuth;
export const identityLink = host.identityLink;
export const trustedIdentityHeaders = host.trustedIdentityHeaders;
export const accessRoute = host.accessRoute;
export const signedLaneOwner = host.signedLaneOwner;
export const applicationDatabase = host.applicationDatabase;
export const outboundCondition = host.outboundCondition;
export const prepareRequest = host.prepareRequest;
