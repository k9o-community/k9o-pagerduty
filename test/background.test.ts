import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import { operations } from "../src/operations.ts";
import { refusingSender, type AuthenticatedSender, type SenderRequest } from "../src/outbound.ts";
import { createRouteSender, PAGERDUTY_ORIGINS } from "../src/route-sender.ts";

const root = join(import.meta.dir, "..");
const bg = readFileSync(join(root, "src", "background.ts"), "utf8");
const declared = (manifest.surfaces.background_logic as { functions: readonly { name: string; runtime: string; tier: string; entry_point: string; description: string }[] }).functions;

describe("pagerduty sandbox functions", () => {
  test("declared function names equal the operations background.ts registers (one loop over every operation)", () => {
    expect(bg).toContain("Object.keys(operations)");
    expect(bg).toContain("registry.functions.handle(name");
    expect(Object.keys(operations).sort()).toEqual(declared.map((f) => f.name).sort());
    expect(declared.map((f) => f.name)).toEqual(["trigger_incident", "acknowledge_incident", "resolve_incident", "query_on_call_users"]);
  });

  test("each entry is a bun sandbox function on src/background.ts with a description", () => {
    for (const f of declared) {
      expect(f).toMatchObject({ runtime: "bun", tier: "sandbox", entry_point: "src/background.ts" });
      expect(f.description.length).toBeGreaterThan(10);
    }
    expect(manifest.surfaces.background_logic?.runtime_tier).toBe("wasm");
  });

  test("package.json has build:function", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts["build:function"]).toContain("src/background.ts");
  });

  test("background.ts builds a route sender per frame and never the refusing sender", () => {
    expect(bg).toContain("createRouteSender");
    expect(bg).not.toContain("refusingSender");
  });

  test("every operation refuses with PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE under refusingSender (no sender, no request)", async () => {
    for (const name of Object.keys(operations) as (keyof typeof operations)[]) {
      await expect(operations[name]({ summary: "s", source: "src", dedupKey: "d", scheduleId: "s1" }, refusingSender)).rejects.toMatchObject({ code: "PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE" });
    }
  });

  test("each operation dispatches to its outbound operation under the right role", async () => {
    const calls: { role: string; request: SenderRequest }[] = [];
    const sender: AuthenticatedSender = {
      async send(role, request) {
        calls.push({ role, request });
        return { status: 200, headers: {}, body: request.url.startsWith("/schedules") ? JSON.stringify({ users: [] }) : JSON.stringify({ status: "success" }) };
      },
    };
    await operations.trigger_incident({ summary: "down", source: "s" }, sender);
    await operations.acknowledge_incident({ dedupKey: "d" }, sender);
    await operations.resolve_incident({ dedupKey: "d" }, sender);
    await operations.query_on_call_users({ scheduleId: "S1" }, sender);
    expect(calls.map((c) => [c.role, c.request.method, c.request.url])).toEqual([
      ["pagerduty-events", "POST", "/v2/enqueue"],
      ["pagerduty-events", "POST", "/v2/enqueue"],
      ["pagerduty-events", "POST", "/v2/enqueue"],
      ["pagerduty-rest", "GET", "/schedules/S1/users"],
    ]);
  });
});

describe("pagerduty credential grants and placement", () => {
  test("requires pins exactly two vendor roles, each on its own issuer and host, with no purpose", () => {
    expect(manifest.requires).toEqual([
      { role: "pagerduty-events", issuer: "pagerduty-events", shape: "bearer", destination_hosts: ["events.pagerduty.com"] },
      { role: "pagerduty-rest", issuer: "pagerduty-rest", shape: "bearer", destination_hosts: ["api.pagerduty.com"] },
    ]);
    for (const r of manifest.requires ?? []) expect((r as Record<string, unknown>).purpose).toBeUndefined();
  });

  test("the permissions are exactly one authenticated_send for the two roles and nothing else", () => {
    expect(manifest.permissions).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["pagerduty-events", "pagerduty-rest"] }]);
  });

  test("every function sends through the route: no request carries a key in the url, a header or a body (the Events body has no routing_key)", async () => {
    const posted: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
      posted.push({ url, headers: init.headers, body: init.body });
      const target = (JSON.parse(init.body) as { url: string }).url;
      const answer = target.includes("/schedules/") ? { users: [] } : { status: "success", dedup_key: "d" };
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { status: 202, headers: {}, body: Buffer.from(JSON.stringify(answer)).toString("base64"), bodyEncoding: "base64" } }) };
    };
    const payloads: Record<string, Record<string, unknown>> = {
      trigger_incident: { summary: "down", source: "s", severity: "critical", dedupKey: "d", customDetails: { a: 1 }, links: [{ href: "https://x.test", text: "x" }] },
      acknowledge_incident: { dedupKey: "d" },
      resolve_incident: { dedupKey: "d" },
      query_on_call_users: { scheduleId: "S1" },
    };
    const sender = createRouteSender({ baseUrl: "https://gw.example.test", projectSlug: "p", extensionSlug: "pagerduty", pluginToken: "tok-plugin" }, fetchImpl);
    for (const [name, op] of Object.entries(operations)) await (op as (p: Record<string, unknown>, s: typeof sender) => Promise<unknown>)(payloads[name]!, sender);

    expect(posted).toHaveLength(4);
    for (const c of posted) {
      const sent = JSON.parse(c.body) as { method: string; url: string; headers?: Record<string, string>; body?: string; path?: string };
      const u = new URL(sent.url);
      expect(["events.pagerduty.com", "api.pagerduty.com"]).toContain(u.host);
      expect(u.search).toBe("");
      expect(sent.path).toBeUndefined();
      const names = Object.keys(sent.headers ?? {}).map((n) => n.toLowerCase());
      expect(names.filter((n) => n !== "accept" && n !== "content-type")).toEqual([]);
      expect(JSON.stringify(sent).toLowerCase()).not.toContain("token=");
      expect(Object.keys(c.headers).sort()).toEqual(["authorization", "content-type"]);
      if (sent.body !== undefined) {
        const body = JSON.parse(sent.body) as Record<string, unknown>;
        expect(Object.keys(body)).not.toContain("routing_key");
        expect(sent.body).not.toContain("routing_key");
      }
    }
    expect(posted.map((c) => /credentials\/([^/]+)\/send$/.exec(c.url)![1])).toEqual(["pagerduty-events", "pagerduty-events", "pagerduty-events", "pagerduty-rest"]);
    expect(posted.map((c) => (JSON.parse(c.body) as { url: string }).url)).toEqual([
      "https://events.pagerduty.com/v2/enqueue",
      "https://events.pagerduty.com/v2/enqueue",
      "https://events.pagerduty.com/v2/enqueue",
      "https://api.pagerduty.com/schedules/S1/users",
    ]);
  });

  test("a role that is not one of the two is refused before any call", async () => {
    let calls = 0;
    const sender = createRouteSender({ baseUrl: "https://gw.example.test", projectSlug: "p", extensionSlug: "pagerduty", pluginToken: "t" }, (async () => {
      calls++;
      return { ok: true, status: 200, text: async () => "{}" };
    }) as never);
    await expect(sender.send("evil-role", { method: "GET", url: "/x" })).rejects.toMatchObject({ code: "PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE" });
    await expect(sender.send("pagerduty-rest", { method: "GET", url: "https://evil.test/x" })).rejects.toMatchObject({ code: "PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE" });
    expect(calls).toBe(0);
    expect(Object.keys(PAGERDUTY_ORIGINS).sort()).toEqual(["pagerduty-events", "pagerduty-rest"]);
  });
});
