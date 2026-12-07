/**
 * The packaged sandbox function for pagerduty: one invoke server serving the four operations in src/operations.ts.
 * `bun run build:function` bundles it to dist/function/background.js.
 *
 * The plugin token rides each frame, so each call builds its own route sender; the registry client is built from an inert boot
 * context and does no I/O. The Events routing key is bound to the `pagerduty-events` role and the REST API key to the
 * `pagerduty-rest` role by the platform, which places each inside its own boundary; this code never holds either, and the
 * Events body it builds carries no `routing_key`.
 */
import { createExtensionClient, dispatchContextFromFrame, startInvokeServer } from "@k9o/extension-runtime";
import { operations } from "./operations.ts";
import { createRouteSender } from "./route-sender.ts";

const EXTENSION_SLUG = "pagerduty";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

for (const name of Object.keys(operations) as (keyof typeof operations)[]) {
  registry.functions.handle(name, async (req) => {
    const ctx = dispatchContextFromFrame(req.context).client;
    const { baseUrl, projectSlug, pluginToken } = ctx;
    if (baseUrl === undefined || projectSlug === undefined || pluginToken === undefined) {
      throw new Error("dispatch context incomplete: the frame carries no baseUrl, projectSlug or pluginToken");
    }
    const sender = createRouteSender({ baseUrl, projectSlug, extensionSlug: ctx.extensionSlug ?? EXTENSION_SLUG, pluginToken });
    return operations[name]((req.payload ?? {}) as Record<string, unknown>, sender);
  });
}

startInvokeServer(registry.functions, { bff: registry.bff, hooks: registry.hooks });
