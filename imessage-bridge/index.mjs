// Entry point: the only file that imports the Photon Spectrum SDK. Managed cloud iMessage over gRPC, in Node.
// It never imports @spectrum-ts/imessage-local and never reads a Messages database.
import { Spectrum } from "@spectrum-ts/core";
import { imessage } from "@spectrum-ts/imessage";
import { createBridge, readConfig } from "./core.mjs";

const config = readConfig(process.env);
const transport = {
  async start() {
    const app = await Spectrum({ projectId: config.projectId, projectSecret: config.projectSecret, providers: [imessage.config()] });
    return {
      messages: app.messages,
      stop: () => app.stop(),
      async dmSpace(sender, line) { const im = imessage(app); return im.space.create(await im.user(sender), { phone: line }); },
    };
  },
};
const bridge = createBridge({ config, transport, log: entry => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry })) });
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void bridge.stop(); });
bridge.run().then(() => process.exit(0), () => process.exit(1));
