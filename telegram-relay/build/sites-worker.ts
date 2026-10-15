import { relayTelegram } from '../lib/telegram-relay.mjs';

// Sites owns the external access policy. Only Telegram's authenticated path is served here.
export default {
  fetch(request: Request, env: Cloudflare.Env) {
    return relayTelegram(request, env);
  },
};
