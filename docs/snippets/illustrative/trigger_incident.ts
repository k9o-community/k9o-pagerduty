// Illustrative: shows the shape of the call. Replace the placeholders for your project.

import { createClient } from "@k9o/core";

const k9o = createClient({
  baseUrl: "<gateway-url>",
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const result = await k9o.extensions.get("pagerduty").functions.triggerIncident({
  summary: "Checkout error rate is high",
  source: "<source-name>",
  severity: "critical",
  dedupKey: "<dedup-key>",
});
console.log(result);
