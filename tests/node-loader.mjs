import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const workersShim = `data:text/javascript,export const env = {}; export const waitUntil = (promise) => { void promise; };`;
const headersShim = `data:text/javascript,export const headers = async () => new Headers();`;
const navigationShim = `data:text/javascript,export const redirect = (location) => { throw new Error('redirect:'+location); };`;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") return { url: workersShim, shortCircuit: true };
  if (specifier === "next/headers") return { url: headersShim, shortCircuit: true };
  if (specifier === "next/navigation") return { url: navigationShim, shortCircuit: true };
  let base;
  if (specifier.startsWith("@/")) base = new URL(specifier.slice(2), root);
  else if (specifier.startsWith(".")) base = new URL(specifier, context.parentURL);
  if (base && !/\.[cm]?[jt]sx?$/.test(base.pathname)) {
    for (const extension of [".ts", ".tsx", ".mts", ".js"]) {
      const candidate = new URL(`${base.pathname}${extension}`, base);
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
  }
  return nextResolve(specifier, context);
}
