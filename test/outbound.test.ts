import { describe, expect, test } from "bun:test";
import {
  triggerIncident,
  acknowledgeIncident,
  resolveIncident,
  queryOnCallUsers,
  refusingSender,
  PAGERDUTY_EVENTS_ROLE,
  PAGERDUTY_REST_ROLE,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import { ExtensionError, PagerDutyErrorCode } from "../src/error.ts";

type Call = { role: string; request: SenderRequest };

const OK = { status: 202, body: JSON.stringify({ status: "success", message: "Event processed", dedup_key: "k1" }) };

function fakeSender(res: Partial<SenderResponse> = OK): { sender: AuthenticatedSender; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sender: {
      async send(role, request) {
        calls.push({ role, request });
        return { status: 200, headers: {}, body: "{}", ...res };
      },
    },
  };
}

async function code(p: Promise<unknown>): Promise<ExtensionError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExtensionError);
    return e as ExtensionError;
  }
  throw new Error("expected rejection");
}

function assertNoCredential(r: SenderRequest) {
  expect(r.method).toBe("POST");
  expect(r.url).toBe("/v2/enqueue");
  expect(r.url.includes("://")).toBe(false);
  expect(r.headers).toEqual({ "Content-Type": "application/json", Accept: "application/json" });
  const names = Object.keys(r.headers!).map((h) => h.toLowerCase());
  expect(names).not.toContain("authorization");
  expect(names.some((n) => n.includes("token") || n.includes("key"))).toBe(false);
  const body = JSON.parse(r.body!) as Record<string, unknown>;
  expect("routing_key" in body).toBe(false);
  expect(r.body).not.toContain("routing_key");
}

describe("request shape", () => {
  test("triggerIncident: POST /v2/enqueue, event_action=trigger, no routing_key", async () => {
    const { sender, calls } = fakeSender();
    const out = await triggerIncident(
      {
        summary: "DB connection failure",
        source: "api-1",
        severity: "critical",
        dedupKey: "db-conn-fail",
        component: "db",
        group: "prod",
        class: "conn",
        customDetails: { a: 1 },
        links: [{ href: "https://x.test", text: "runbook" }],
      },
      sender,
    );
    expect(out).toEqual({ status: "success", message: "Event processed", dedup_key: "k1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe(PAGERDUTY_EVENTS_ROLE);
    expect(PAGERDUTY_EVENTS_ROLE).toBe("pagerduty-events");
    assertNoCredential(calls[0]!.request);
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({
      event_action: "trigger",
      dedup_key: "db-conn-fail",
      payload: {
        summary: "DB connection failure",
        source: "api-1",
        severity: "critical",
        component: "db",
        group: "prod",
        class: "conn",
        custom_details: { a: 1 },
      },
      links: [{ href: "https://x.test", text: "runbook" }],
    });
  });

  test("triggerIncident defaults severity to error and omits optional fields", async () => {
    const { sender, calls } = fakeSender();
    await triggerIncident({ summary: "s", source: "src" }, sender);
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({
      event_action: "trigger",
      payload: { summary: "s", source: "src", severity: "error" },
    });
  });

  test("acknowledgeIncident / resolveIncident send event_action + dedup_key only", async () => {
    const { sender, calls } = fakeSender();
    await acknowledgeIncident("d1", sender);
    await resolveIncident("d2", sender);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.role).toBe(PAGERDUTY_EVENTS_ROLE);
      assertNoCredential(c.request);
    }
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ event_action: "acknowledge", dedup_key: "d1" });
    expect(JSON.parse(calls[1]!.request.body!)).toEqual({ event_action: "resolve", dedup_key: "d2" });
  });
});

describe("validation (no call made)", () => {
  test("empty summary and missing dedup keys are rejected", async () => {
    const { sender, calls } = fakeSender();
    const e1 = await code(triggerIncident({ summary: "  ", source: "x" }, sender));
    expect(e1.code).toBe("PAGERDUTY_VALIDATION_ERROR");
    expect(e1.message).toContain("non-empty summary");
    expect((await code(acknowledgeIncident("", sender))).code).toBe("PAGERDUTY_INTERNAL_ERROR");
    expect((await code(resolveIncident("", sender))).code).toBe("PAGERDUTY_INTERNAL_ERROR");
    expect(calls).toHaveLength(0);
  });
});

describe("response and error mapping", () => {
  const run = (res: Partial<SenderResponse>) => triggerIncident({ summary: "s", source: "x" }, fakeSender(res).sender);

  test("2xx returns parsed result; 200 accepted as well as 202", async () => {
    expect((await run({ status: 200, body: '{"status":"success"}' })).status).toBe("success");
  });

  test("429 -> rate limited with retry-after (case-insensitive)", async () => {
    const e = await code(run({ status: 429, headers: { "Retry-After": "9" } }));
    expect(e.code).toBe("PAGERDUTY_RATE_LIMITED");
    expect(e.details?.["retryAfter"]).toBe("9");
  });

  test("400, 403 and 500 -> internal error keeping the legacy message shape", async () => {
    for (const status of [400, 403, 500]) {
      const e = await code(run({ status, body: "x".repeat(5000) }));
      expect(e.code).toBe("PAGERDUTY_INTERNAL_ERROR");
      expect(e.message.startsWith(`PagerDuty Events API error ${status}: `)).toBe(true);
      expect(e.message.length).toBeLessThan(600);
    }
  });

  test("199 and 300 are errors", async () => {
    for (const status of [199, 300]) {
      expect((await code(run({ status }))).code).toBe("PAGERDUTY_INTERNAL_ERROR");
    }
  });

  test("non-JSON success body -> internal error", async () => {
    expect((await code(run({ status: 202, body: "<html>" }))).code).toBe("PAGERDUTY_INTERNAL_ERROR");
    expect((await code(run({ status: 202, body: "" }))).code).toBe("PAGERDUTY_INTERNAL_ERROR");
  });
});

describe("refusingSender (production default)", () => {
  test("rejects with PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE and makes no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    try {
      const direct = await code(refusingSender.send(PAGERDUTY_EVENTS_ROLE, { method: "POST", url: "/v2/enqueue" }));
      expect(direct.code).toBe("PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(direct.message).toContain("authenticated sender");
      const want = "PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE";
      expect((await code(triggerIncident({ summary: "s", source: "x" }, refusingSender))).code).toBe(want);
      expect((await code(acknowledgeIncident("d", refusingSender))).code).toBe(want);
      expect((await code(resolveIncident("d", refusingSender))).code).toBe(want);
      // Default argument is the refusing sender too.
      expect((await code(triggerIncident({ summary: "s", source: "x" }))).code).toBe(want);
      expect((await code(acknowledgeIncident("d"))).code).toBe(want);
      expect((await code(resolveIncident("d"))).code).toBe(want);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("queryOnCallUsers (REST role)", () => {
  const USERS = [{ id: "P1", name: "Ann", email: "ann@example.com", type: "user_reference" }];
  const ok = { status: 200, body: JSON.stringify({ users: USERS }) };

  test("uses its own role, not the events role", () => {
    expect(PAGERDUTY_REST_ROLE).toBe("pagerduty-rest");
    expect(PAGERDUTY_REST_ROLE).not.toBe(PAGERDUTY_EVENTS_ROLE);
  });

  test("GET /schedules/{id}/users with encoded id, vendor Accept, no credential", async () => {
    const { sender, calls } = fakeSender(ok);
    const out = await queryOnCallUsers("PSCH/1 x", sender);
    expect(out).toEqual(USERS);
    expect(calls).toHaveLength(1);
    const { role, request } = calls[0]!;
    expect(role).toBe("pagerduty-rest");
    expect(request.method).toBe("GET");
    expect(request.url).toBe("/schedules/PSCH%2F1%20x/users");
    expect(request.url.includes("://")).toBe(false);
    expect(request.body).toBeUndefined();
    expect(request.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "application/vnd.pagerduty+json;version=2",
    });
    const names = Object.keys(request.headers!).map((h) => h.toLowerCase());
    expect(names).not.toContain("authorization");
    expect(names.some((n) => n.includes("token") || n.includes("key"))).toBe(false);
    expect(JSON.stringify(request.headers)).not.toMatch(/token=/i);
  });

  test("empty / non-string scheduleId is rejected before any request", async () => {
    const { sender, calls } = fakeSender(ok);
    for (const bad of ["", "   ", undefined as unknown as string, 7 as unknown as string]) {
      expect((await code(queryOnCallUsers(bad, sender))).code).toBe(PagerDutyErrorCode.VALIDATION_ERROR);
    }
    expect(calls).toHaveLength(0);
  });

  test("status mapping", async () => {
    const body = JSON.stringify({ error: { message: "nope" } });
    const cases: [number, string][] = [
      [401, PagerDutyErrorCode.AUTH_FAILED],
      [403, PagerDutyErrorCode.AUTH_FAILED],
      [404, PagerDutyErrorCode.NOT_FOUND],
      [429, PagerDutyErrorCode.RATE_LIMITED],
      [400, PagerDutyErrorCode.INTERNAL_ERROR],
      [500, PagerDutyErrorCode.INTERNAL_ERROR],
    ];
    for (const [status, want] of cases) {
      const { sender } = fakeSender({ status, body });
      const e = await code(queryOnCallUsers("S", sender));
      expect(e.code).toBe(want);
      expect(e.details).toMatchObject({ status });
    }
  });

  test("429 carries retry-after; error message includes vendor message", async () => {
    const { sender } = fakeSender({ status: 429, headers: { "Retry-After": "7" }, body: "" });
    const e = await code(queryOnCallUsers("S", sender));
    expect(e.message).toContain("retry after 7");
    expect(e.details).toEqual({ status: 429, retryAfter: "7" });
    const { sender: s2 } = fakeSender({ status: 404, body: JSON.stringify({ error: { message: "Schedule Not Found" } }) });
    expect((await code(queryOnCallUsers("S", s2))).message).toContain("Schedule Not Found");
  });

  test("only 2xx succeeds; non-JSON and missing users are INTERNAL_ERROR", async () => {
    for (const status of [199, 300, 399]) {
      const { sender } = fakeSender({ status, body: JSON.stringify({ users: [] }) });
      expect((await code(queryOnCallUsers("S", sender))).code).toBe(PagerDutyErrorCode.INTERNAL_ERROR);
    }
    for (const status of [200, 299]) {
      const { sender } = fakeSender({ status, body: JSON.stringify({ users: [] }) });
      expect(await queryOnCallUsers("S", sender)).toEqual([]);
    }
    const bad = fakeSender({ status: 200, body: "<html>" }).sender;
    const e = await code(queryOnCallUsers("S", bad));
    expect(e.code).toBe(PagerDutyErrorCode.INTERNAL_ERROR);
    expect(e.message).toContain("non-JSON");
    for (const b of ["{}", '{"users":"x"}', "null"]) {
      const { sender } = fakeSender({ status: 200, body: b });
      expect((await code(queryOnCallUsers("S", sender))).code).toBe(PagerDutyErrorCode.INTERNAL_ERROR);
    }
  });

  test("default refusingSender rejects with the typed error and no fetch", async () => {
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (() => {
      fetched++;
      return Promise.reject(new Error("no network"));
    }) as unknown as typeof fetch;
    try {
      const e = await code(queryOnCallUsers("S"));
      expect(e.code).toBe("PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE");
      expect((await code(queryOnCallUsers("S", refusingSender))).code).toBe(
        PagerDutyErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      );
      expect(fetched).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
