import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
// Agent integration tests exercise the established deterministic executors by
// default. Model-first routing is covered explicitly by turn-router and the
// calendar follow-up acceptance tests, which remove this rollback flag.
// Production envs leave the variable unset, so model-first remains the default.
const workersShim = `data:text/javascript,export const env = { MODEL_FIRST_ROUTER: 'false' }; export const waitUntil = (promise) => { void promise; };`;
const headersShim = `data:text/javascript,export const headers = async () => new Headers();`;
const navigationShim = `data:text/javascript,export const redirect = (location) => { throw new Error('redirect:'+location); };`;

export async function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.includes('/node_modules/') && /\.[cm]?js\.ts$/.test(specifier)) {
    const original = specifier.slice(0, -3);
    if (existsSync(new URL(original, context.parentURL))) return nextResolve(original, context);
  }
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
