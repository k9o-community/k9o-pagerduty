/**
 * k9o-pagerduty — core connector logic.
 *
 * Outbound (outbound.ts): PagerDuty Events API v2 — single endpoint for
 * trigger/ack/resolve keyed by event_action. The request is built WITHOUT the
 * routing key and handed to an injected AuthenticatedSender; the default
 * refuses (PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE) until the platform's
 * authenticated-send verb exists and can inject the key into the body.
 *
 * Inbound: PagerDuty v3 webhook payload normaliser — handles the
 * messages[].event-shaped envelope from PD's modern webhook subscriptions.
 * Signature verification is done by the gateway at runtime; no verification
 * secret is stored here.
 *
 * Install is not handled here: an extension holds no vendor
 * credential, so no integration key is accepted or stored.
 */

import { ExtensionError, PagerDutyErrorCode } from "./error.ts";

// Outbound operations (behind the authenticated-send seam; refuse by default).
export {
  triggerIncident,
  acknowledgeIncident,
  resolveIncident,
  queryOnCallUsers,
  refusingSender,
  PAGERDUTY_EVENTS_ROLE,
  PAGERDUTY_REST_ROLE,
  type OnCallUser,
  type IncidentSeverity,
  type TriggerOptions,
  type ActionResult,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "./outbound.ts";

export type PagerDutyWebhookEvent = {
  eventId: string;
  eventType:
    | "incident.triggered"
    | "incident.acknowledged"
    | "incident.resolved"
    | "incident.escalated"
    | string;
  occurredAt: string;
  incidentId: string;
  incidentNumber: number;
  title: string;
  status: string;
  urgency: "high" | "low" | string;
  htmlUrl: string;
  serviceId?: string;
  serviceName?: string;
  assignees?: string[];
};

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "PagerDuty install is retired until the platform's credential service is available. An extension may not hold an integration key, so the key is bound and injected by the platform, which does not offer authenticated send to extensions yet (ruling 2026-10-10).";

/** Retired: refuses. See RETIRED_MESSAGE. */
export async function install(..._args: unknown[]): Promise<never> {
  throw new ExtensionError(PagerDutyErrorCode.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: nothing is held, so there is nothing to clear. */
export function uninstall(): void {}

// ---------------------------------------------------------------------------
// Inbound: receiveIncidentWebhook
// ---------------------------------------------------------------------------

/**
 * receiveIncidentWebhook — normalise PagerDuty v3 webhook payload.
 *
 * PD v3 webhooks deliver one or more events in `messages[].event`. This
 * function extracts a single canonical event per message and returns
 * the array. Workflow steps iterate over the returned events.
 */
export function receiveIncidentWebhook(
  rawPayload: Record<string, unknown>,
): PagerDutyWebhookEvent[] {
  const messages = (rawPayload["messages"] as Record<string, unknown>[] | undefined) ?? [];
  return messages.map((msg) => {
    const ev = (msg["event"] as Record<string, unknown> | undefined) ?? msg;
    const data = (ev["data"] as Record<string, unknown> | undefined) ?? {};
    const service = data["service"] as Record<string, unknown> | undefined;
    const assignments = (data["assignments"] as { assignee?: { summary?: string } }[] | undefined) ?? [];

    return {
      eventId: String(ev["id"] ?? ""),
      eventType: String(ev["event_type"] ?? ""),
      occurredAt: String(ev["occurred_at"] ?? ""),
      incidentId: String(data["id"] ?? ""),
      incidentNumber: Number(data["incident_number"] ?? 0),
      title: String(data["title"] ?? data["summary"] ?? ""),
      status: String(data["status"] ?? ""),
      urgency: String(data["urgency"] ?? "high") as PagerDutyWebhookEvent["urgency"],
      htmlUrl: String(data["html_url"] ?? ""),
      ...(service ? { serviceId: String(service["id"] ?? ""), serviceName: String(service["summary"] ?? "") } : {}),
      ...(assignments.length > 0
        ? { assignees: assignments.map((a) => a.assignee?.summary ?? "").filter(Boolean) }
        : {}),
    };
  });
}
