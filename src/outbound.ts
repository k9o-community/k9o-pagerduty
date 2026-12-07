/**
 * k9o-pagerduty — outbound Events API v2 and REST operations behind the credential seam.
 *
 * No code in this file reads, stores, decrypts or forwards a vendor credential. Every request is handed to an injected
 * `AuthenticatedSender` which mirrors the platform's `authenticated_send(role, request)`: the extension builds the canonical
 * request (method, path, headers, body); the platform places the credential inside its own boundary, sends the request to the
 * role's host (the route sender adds it, src/route-sender.ts) and returns only the downstream response.
 *
 * With no sender supplied the default (`refusingSender`) refuses every call with PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE and
 * makes no request.
 *
 * Events API v2 (role `pagerduty-events`): the integration's `routing_key` is a top-level JSON body field. The body built here
 * deliberately OMITS it, it is not accepted as a parameter, and the platform adds it (and refuses a body that already has it).
 * Operations: triggerIncident, acknowledgeIncident, resolveIncident (all POST /v2/enqueue, differing by event_action).
 *
 * REST API (role `pagerduty-rest`, ported from root B): queryOnCallUsers (GET /schedules/{id}/users) talks to a DIFFERENT host
 * (the REST API, not the events host) with a different key, so it uses its own role. The platform sets that key; it is not a
 * parameter here.
 */

import { ExtensionError, PagerDutyErrorCode } from "./error.ts";

// ---------------------------------------------------------------------------
// Seam
// ---------------------------------------------------------------------------

/** Credential role name the install descriptor binds for Events API calls. */
export const PAGERDUTY_EVENTS_ROLE = "pagerduty-events";

/**
 * Credential role name for the PagerDuty REST API host (a different host
 * from the events role; one binding names exactly one host).
 */
export const PAGERDUTY_REST_ROLE = "pagerduty-rest";

export type SenderRequest = {
  method: string;
  /** Path-relative request target (e.g. `/v2/enqueue`). No host, no key. */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** The default when no sender is supplied: refuses, makes no request. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ExtensionError(
      PagerDutyErrorCode.CREDENTIAL_BROKER_UNAVAILABLE,
      "No authenticated sender was supplied. No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IncidentSeverity = "critical" | "error" | "warning" | "info";

export type TriggerOptions = {
  summary: string;
  source: string;
  severity?: IncidentSeverity;
  /** Stable dedup key — same key collapses to a single incident in PD. */
  dedupKey?: string;
  component?: string;
  group?: string;
  class?: string;
  customDetails?: Record<string, unknown>;
  links?: { href: string; text: string }[];
};

export type OnCallUser = {
  id: string;
  name: string;
  email: string;
  type: string;
};

export type ActionResult = {
  status: "success" | string;
  message?: string;
  dedup_key?: string;
};

// ---------------------------------------------------------------------------
// Request helper
// ---------------------------------------------------------------------------

const EVENTS_PATH = "/v2/enqueue";
const MAX_ERROR_BODY = 500;

function truncate(text: string): string {
  return text.length > MAX_ERROR_BODY ? `${text.slice(0, MAX_ERROR_BODY)}...` : text;
}

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === want) return v;
  }
  return undefined;
}

async function sendEvent(
  eventAction: "trigger" | "acknowledge" | "resolve",
  body: Record<string, unknown>,
  sender: AuthenticatedSender,
): Promise<ActionResult> {
  // routing_key is intentionally absent: the platform adds it inside its boundary.
  const res = await sender.send(PAGERDUTY_EVENTS_ROLE, {
    method: "POST",
    url: EVENTS_PATH,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ event_action: eventAction, ...body }),
  });

  const status = res.status;
  if (status === 429) {
    const retryAfter = header(res.headers, "retry-after");
    throw new ExtensionError(
      PagerDutyErrorCode.RATE_LIMITED,
      `PagerDuty rate limit reached; retry after ${retryAfter ?? "unknown"}`,
      { status, retryAfter: retryAfter ?? null },
    );
  }
  if (status !== 202 && (status < 200 || status >= 300)) {
    throw new ExtensionError(
      PagerDutyErrorCode.INTERNAL_ERROR,
      `PagerDuty Events API error ${status}: ${truncate(res.body ?? "")}`,
      { status },
    );
  }

  try {
    return JSON.parse(res.body) as ActionResult;
  } catch {
    throw new ExtensionError(
      PagerDutyErrorCode.INTERNAL_ERROR,
      `PagerDuty Events API returned a non-JSON response (${status}).`,
      { status },
    );
  }
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/**
 * triggerIncident — open or update a PagerDuty incident.
 */
export async function triggerIncident(
  opts: TriggerOptions,
  sender: AuthenticatedSender = refusingSender,
): Promise<ActionResult> {
  if (!opts.summary || opts.summary.trim() === "") {
    throw new ExtensionError(
      PagerDutyErrorCode.VALIDATION_ERROR,
      "triggerIncident requires a non-empty summary.",
    );
  }
  return sendEvent(
    "trigger",
    {
      ...(opts.dedupKey ? { dedup_key: opts.dedupKey } : {}),
      payload: {
        summary: opts.summary,
        source: opts.source,
        severity: opts.severity ?? "error",
        ...(opts.component ? { component: opts.component } : {}),
        ...(opts.group ? { group: opts.group } : {}),
        ...(opts.class ? { class: opts.class } : {}),
        ...(opts.customDetails ? { custom_details: opts.customDetails } : {}),
      },
      ...(opts.links ? { links: opts.links } : {}),
    },
    sender,
  );
}

/**
 * acknowledgeIncident — acknowledge an existing incident by dedup_key.
 */
export async function acknowledgeIncident(
  dedupKey: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<ActionResult> {
  if (!dedupKey) {
    throw new ExtensionError(PagerDutyErrorCode.INTERNAL_ERROR, "acknowledgeIncident requires dedupKey.");
  }
  return sendEvent("acknowledge", { dedup_key: dedupKey }, sender);
}

/**
 * resolveIncident — resolve an existing incident by dedup_key.
 */
export async function resolveIncident(
  dedupKey: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<ActionResult> {
  if (!dedupKey) {
    throw new ExtensionError(PagerDutyErrorCode.INTERNAL_ERROR, "resolveIncident requires dedupKey.");
  }
  return sendEvent("resolve", { dedup_key: dedupKey }, sender);
}

// ---------------------------------------------------------------------------
// REST API: on-call schedule queries
// ---------------------------------------------------------------------------

/** PagerDuty REST API v2 content negotiation (vendor version, not a secret). */
const REST_ACCEPT = "application/vnd.pagerduty+json;version=2";

function restError(status: number, body: string, headers: Record<string, string>): ExtensionError {
  let msg = "unknown";
  try {
    const json = JSON.parse(body) as { error?: { message?: unknown } };
    const m = json?.error?.message;
    if (typeof m === "string" && m !== "") msg = truncate(m);
  } catch {
    // keep "unknown"
  }
  if (status === 429) {
    const retryAfter = header(headers, "retry-after");
    return new ExtensionError(
      PagerDutyErrorCode.RATE_LIMITED,
      `PagerDuty rate limit reached; retry after ${retryAfter ?? "unknown"}`,
      { status, retryAfter: retryAfter ?? null },
    );
  }
  if (status === 401 || status === 403) {
    return new ExtensionError(
      PagerDutyErrorCode.AUTH_FAILED,
      `PagerDuty REST API rejected the credential (HTTP ${status}): ${msg}`,
      { status },
    );
  }
  if (status === 404) {
    return new ExtensionError(
      PagerDutyErrorCode.NOT_FOUND,
      `PagerDuty REST API resource not found (HTTP 404): ${msg}`,
      { status },
    );
  }
  return new ExtensionError(
    PagerDutyErrorCode.INTERNAL_ERROR,
    `PagerDuty REST API error ${status}: ${msg}`,
    { status },
  );
}

/**
 * queryOnCallUsers — list the users on a schedule (GET /schedules/{id}/users).
 * Uses the REST role `pagerduty-rest`, not the events role.
 */
export async function queryOnCallUsers(
  scheduleId: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<readonly OnCallUser[]> {
  if (typeof scheduleId !== "string" || scheduleId.trim() === "") {
    throw new ExtensionError(
      PagerDutyErrorCode.VALIDATION_ERROR,
      "queryOnCallUsers requires a non-empty scheduleId.",
    );
  }

  const res = await sender.send(PAGERDUTY_REST_ROLE, {
    method: "GET",
    url: `/schedules/${encodeURIComponent(scheduleId)}/users`,
    headers: { "Content-Type": "application/json", Accept: REST_ACCEPT },
  });

  if (res.status < 200 || res.status >= 300) {
    throw restError(res.status, res.body ?? "", res.headers);
  }

  let json: { users?: unknown };
  try {
    json = JSON.parse(res.body) as { users?: unknown };
  } catch {
    throw new ExtensionError(
      PagerDutyErrorCode.INTERNAL_ERROR,
      `PagerDuty REST API returned a non-JSON response (${res.status}).`,
      { status: res.status },
    );
  }
  if (json === null || typeof json !== "object" || !Array.isArray(json.users)) {
    throw new ExtensionError(
      PagerDutyErrorCode.INTERNAL_ERROR,
      `PagerDuty REST API response had no users array (${res.status}).`,
      { status: res.status },
    );
  }
  return json.users as readonly OnCallUser[];
}
