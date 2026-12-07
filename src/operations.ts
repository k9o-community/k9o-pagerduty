/**
 * The sandbox function operations: one entry per function the manifest declares, each dispatching its payload to the
 * matching outbound operation with the sender it is given. Kept apart from background.ts so tests can import it without
 * starting the invoke server.
 */
import {
  acknowledgeIncident,
  queryOnCallUsers,
  resolveIncident,
  triggerIncident,
  type AuthenticatedSender,
  type TriggerOptions,
} from "./outbound.ts";

type Payload = Record<string, unknown>;

export const operations = {
  trigger_incident: (p: Payload, s: AuthenticatedSender) => triggerIncident(p as unknown as TriggerOptions, s),
  acknowledge_incident: (p: Payload, s: AuthenticatedSender) => acknowledgeIncident(p.dedupKey as string, s),
  resolve_incident: (p: Payload, s: AuthenticatedSender) => resolveIncident(p.dedupKey as string, s),
  query_on_call_users: (p: Payload, s: AuthenticatedSender) => queryOnCallUsers(p.scheduleId as string, s),
};
