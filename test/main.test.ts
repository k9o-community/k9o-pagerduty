import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";
import { install, uninstall, receiveIncidentWebhook, RETIRED_MESSAGE } from "../src/main.ts";
import { PagerDutyErrorCode } from "../src/error.ts";

describe("pagerduty manifest", () => {
  test("slug is 'pagerduty'", () => {
    expect(manifest.slug).toBe("pagerduty");
  });

  test("attribution.trailblazer is omitted (platform-assigned)", () => {
    expect(manifest.attribution?.trailblazer).toBeUndefined();
  });

  test("declares no webhooks subscribe: nothing receives an event", () => {
    expect(manifest.permissions.find((p) => p.domain === "webhooks")).toBeUndefined();
  });

  test("declares no hooks and no webhookIngress", () => {
    expect(manifest.hooks).toBeUndefined();
    expect((manifest as Record<string, unknown>)["webhookIngress"]).toBeUndefined();
  });

  test("declares the credential roles and the grant, not a key or a header", () => {
    expect((manifest.requires ?? []).map((r) => r.role)).toEqual(["pagerduty-events", "pagerduty-rest"]);
    const text = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(text).not.toContain("PENDING platform support");
  });
});

describe("pagerduty install (retired)", () => {
  test("refuses with PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE whatever it is given", async () => {
    const cases: unknown[][] = [[], [{ config: { PAGERDUTY_INTEGRATION_KEY: "a".repeat(32) } }], [{}, {}]];
    for (const args of cases) {
      let err: unknown;
      try {
        await install(...args);
      } catch (e) {
        err = e;
      }
      expect((err as { code?: string }).code).toBe(PagerDutyErrorCode.CREDENTIAL_BROKER_UNAVAILABLE);
      expect((err as Error).message).toBe(RETIRED_MESSAGE);
    }
  });

  test("uninstall is a harmless no-op", () => {
    expect(uninstall()).toBeUndefined();
  });

  test("main.ts re-exports the outbound seam", () => {
    for (const k of ["triggerIncident", "acknowledgeIncident", "resolveIncident", "refusingSender", "PAGERDUTY_EVENTS_ROLE"]) {
      expect((main as Record<string, unknown>)[k]).toBeDefined();
    }
  });
});

describe("pagerduty receiveIncidentWebhook", () => {
  test("extracts events from PD v3 webhook envelope", () => {
    const payload = {
      messages: [
        {
          event: {
            id: "evt-001",
            event_type: "incident.triggered",
            occurred_at: "2026-05-15T10:00:00Z",
            data: {
              id: "PINCXY",
              incident_number: 42,
              title: "Critical: DB down",
              status: "triggered",
              urgency: "high",
              html_url: "https://acme.pagerduty.com/incidents/PINCXY",
              service: { id: "PSVC123", summary: "Payments API" },
              assignments: [{ assignee: { summary: "alice@acme.com" } }],
            },
          },
        },
      ],
    };

    const events = receiveIncidentWebhook(payload);
    expect(events).toHaveLength(1);
    expect(events[0]?.eventType).toBe("incident.triggered");
    expect(events[0]?.incidentNumber).toBe(42);
    expect(events[0]?.serviceName).toBe("Payments API");
    expect(events[0]?.assignees).toEqual(["alice@acme.com"]);
  });

  test("handles empty messages array", () => {
    const events = receiveIncidentWebhook({ messages: [] });
    expect(events).toHaveLength(0);
  });
});

describe("no vendor-credential custody in src", () => {
  const srcDir = join(import.meta.dir, "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));

  test("src has files to check", () => {
    expect(files).toContain("outbound.ts");
  });

  test("no src file mentions kibo, client_secret, refresh_token, Authorization or process.env", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(srcDir, f), "utf8");
      // route-sender.ts sends the plugin token to the platform's own route as `authorization`; nothing else may name it.
      const needles = f === "route-sender.ts" ? [/kibo/i, /client_secret/i, /refresh_token/i, /process\.env/] : [/kibo/i, /client_secret/i, /refresh_token/i, /authorization/i, /process\.env/];
      for (const needle of needles) {
        if (needle.test(text)) offenders.push(`${f}: ${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("outbound.ts does not import the extension client or call fetch", () => {
    const text = readFileSync(join(srcDir, "outbound.ts"), "utf8");
    expect(text).not.toContain("@k9o/extension-runtime");
    expect(/\bfetch\s*\(/.test(text)).toBe(false);
  });
});
