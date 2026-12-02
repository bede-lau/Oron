import { webhookRequest } from '../lib/oron/telegram';
import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { staticAssetResponse } from './static-assets';
import { fencedApi, retainStarted } from '../lib/host/cutover/runtime';

export default {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    // With the cutover write fence off (the default) this is `webhookRequest(request,ctx)` itself.
    if(new URL(request.url).pathname==='/api/telegram/webhook')return fencedApi(incoming=>webhookRequest(incoming,{waitUntil:work=>ctx.waitUntil(retainStarted(work))}))(request);
    const asset = staticAssetResponse(request, env.ASSETS);
    if (asset) return asset;
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
  },
};
