/**
 * TEST ONLY. The production composition with one port replaced: the stores are a libSQL file and a directory on
 * this machine instead of the hosted connector. Everything else is `lib/host/production/host.ts` as the real root
 * `lib/host/vercel/production-composition.ts` binds it. Built only by `ORON_HOST_MODE=production-fixture`, never
 * on the platform (`next.config.ts` and the check below), and it refuses to load without its fixture directory.
 */
import { headers } from "next/headers";
import { after } from "next/server";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { createProductionHost } from "../../lib/host/production/host";
import { createLibsqlD1, type SqlPort } from "../../lib/host/persistence/libsql-d1";
import { createBlobR2 } from "../../lib/host/persistence/blob-r2";
import { hostDatabase } from "../../lib/host/cutover/runtime";
import { storeAccountDirectory } from "../../lib/host/identity-link/sites";
import { createFileBlobPort } from "./file-blob-port";

const directory = process.env.ORON_FIXTURE_STORE_DIR;
const usable = Boolean(directory) && !process.env.VERCEL;
const host = createProductionHost({
  // On the platform, or without a fixture directory, there are no settings and the host is closed.
  env: usable ? process.env : {},
  connect: () => ({ db: createLibsqlD1(createClient({ url: `file:${join(directory!, "store.db")}` }) as unknown as SqlPort), bucket: createBlobR2(createFileBlobPort(join(directory!, "blob"))) }),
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
