/**
 * k9o-pagerduty: PagerDuty incident-management connector.
 *
 * Pattern F: Observability. Outbound only in this version.
 *   Outbound: triggerIncident / acknowledgeIncident / resolveIncident build an Events API v2 request (POST /v2/enqueue) and
 *             queryOnCallUsers a REST request (GET /schedules/{id}/users); each is handed to an injected AuthenticatedSender
 *             (src/outbound.ts). In the deployed functions that is the route sender (src/route-sender.ts), which asks the platform
 *             to send the request with the credential bound to the role.
 *   Inbound:  none served. receiveIncidentWebhook() (src/) normalises a PagerDuty v3 webhook payload but no function receives an
 *             event and the manifest declares no `webhookIngress` and no `webhooks subscribe` grant; both return together, for review,
 *             when an inbound arm ships.
 *
 * This package holds NO vendor credential. The extension never holds, places or sees a key: no
 * request carries one in a header, a query value or a body, and no integration key is accepted or taken as a parameter. No inbound
 * verification secret is stored.
 *
 * CONNECTION: two roles, one per credential, each a vendor issuer on its own host (shape bearer):
 *   pagerduty-events  issuer `pagerduty-events`, events.pagerduty.com. The platform adds the integration's `routing_key` to the
 *                     JSON body as a top-level field, next to `event_action`; the body built here has none, and the platform
 *                     refuses a body that already names it. triggerIncident, acknowledgeIncident, resolveIncident.
 *   pagerduty-rest    issuer `pagerduty-rest`, api.pagerduty.com. The platform sets the REST API key in the authorization header
 *                     (the scheme PagerDuty names, not Bearer). queryOnCallUsers.
 * The two keys are separate secrets that never travel in one request. The EU hosts are not offered: the registry waits until
 * PagerDuty's page names them.
 *
 * No `hooks` declared: the validator refuses hooks without surfaces.runtime_api.function, which this package does not have.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const manifest: Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "pagerduty",
  name: "PagerDuty",
  version: "1.0.2",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Trigger, acknowledge and resolve PagerDuty incidents from Pathmaker Workflows, and query who is on call. Events API v2 deduplication via dedup_key.",
  permissions: [
    { domain: "egress", action: "authenticated_send", qualifier: ["pagerduty-events", "pagerduty-rest"] },
  ],
  requires: [
    { role: "pagerduty-events", issuer: "pagerduty-events", shape: "bearer", destination_hosts: ["events.pagerduty.com"] },
    { role: "pagerduty-rest", issuer: "pagerduty-rest", shape: "bearer", destination_hosts: ["api.pagerduty.com"] },
  ],
  surfaces: {
    console: null,
    runtime_api: { spec: "./openapi.yaml" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        { name: "trigger_incident", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Opens or updates one PagerDuty incident through the Events API v2 (trigger), keyed by an optional dedup key." },
        { name: "acknowledge_incident", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Acknowledges one PagerDuty incident by dedup key through the Events API v2." },
        { name: "resolve_incident", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Resolves one PagerDuty incident by dedup key through the Events API v2." },
        { name: "query_on_call_users", runtime: "bun", tier: "sandbox", entry_point: "src/background.ts", description: "Lists the users on one PagerDuty schedule through the REST API." },
      ],
    },
  },
  attribution: {
    built_by: "Kilimanjaro",
    function_category: "observability-monitoring",
  },
};
