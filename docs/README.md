# PagerDuty

Triggers, acknowledges and resolves PagerDuty incidents from workflows, and lists who is on call.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

Install the extension and bind its credential ([Install and configure](#4-install-and-configure)), then call it from server code.

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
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
```

Backend functions are called with the server SDK only. Values in angle brackets are listed in [Placeholders](#8-placeholders).

Each function has a Platform SDK sample (`.ts`) and a curl sample (`.sh`) in [snippets/illustrative/](snippets/illustrative/).

## 2. What it does and does not do

Incident functions send Events API v2 requests (`POST /v2/enqueue`). The on-call lookup sends a REST API request. Every request goes through the platform's authenticated-send route, and the platform attaches the credential. The extension never holds, places or sees a key, and accepts no integration key as a parameter.

| Function | What it does | Input |
|---|---|---|
| `trigger_incident` | Opens or updates an incident, keyed by an optional dedup key. | `summary`, `source`; optional `severity` (`critical`, `error` default, `warning`, `info`), `dedupKey`, `component`, `group`, `class`, `customDetails`, `links` |
| `acknowledge_incident` | Acknowledges an incident by dedup key. | `dedupKey` |
| `resolve_incident` | Resolves an incident by dedup key. | `dedupKey` |
| `query_on_call_users` | Lists the users on one schedule (`GET /schedules/{id}/users`). | `scheduleId` |

It does not:

- Receive PagerDuty events. The extension is outbound only and declares no webhook ingress.
- Offer the EU hosts.

## 3. Requirements

Two credential roles, each bound to its own key and host:

| Role | Host | Used by |
|---|---|---|
| `pagerduty-events` | `events.pagerduty.com` | trigger, acknowledge, resolve. The platform adds the integration's `routing_key` to the JSON body. |
| `pagerduty-rest` | `api.pagerduty.com` | the on-call lookup. The platform sets the REST API key in the authorization header. |

The two keys are separate secrets and never travel in one request.

## 4. Install and configure

1. Install the extension in your project.
2. Bind `pagerduty-events` to the Events API v2 integration key and `pagerduty-rest` to a REST API key.

Settings: none.

Permissions: `egress authenticated_send` on the `pagerduty-events` and `pagerduty-rest` roles.

## 5. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `PAGERDUTY_VALIDATION_ERROR` | `summary` or `scheduleId` is empty. | Supply the field. |
| `PAGERDUTY_RATE_LIMITED` | PagerDuty answered 429. The details carry `retryAfter`. | Wait, then call again. |
| `PAGERDUTY_AUTH_FAILED` | The REST API answered 401 or 403. | Check the key bound to `pagerduty-rest`. |
| `PAGERDUTY_NOT_FOUND` | The REST API answered 404. | Check the schedule id. |
| `PAGERDUTY_INTERNAL_ERROR` | `dedupKey` is missing, or PagerDuty answered with another error or an unreadable body. | Read the message and the status. |
| `PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE` | The platform's authenticated send did not complete, and no PagerDuty response was received. The error details carry `platformStatus` and `platformCode`. | Check that the role is bound and that the request's host and path are inside the binding. |

## 6. What it stores and where it sends data

The extension declares no tables.

It sends incident fields to `events.pagerduty.com` and the schedule id to `api.pagerduty.com`. The on-call lookup returns each user's id, name, email and type to the caller.

## 7. Limits

- The Events API error body in an error message is cut at 500 characters.
- Rate limits are PagerDuty's.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| <gateway-url> | Base URL of your platform API, scheme and host only | From the operator of your deployment |
| <org-slug> | Your organization's slug | Your organization settings |
| <project-slug> | The project the extension is installed in | Your project settings |
| <source-name> | The system that raised the incident | Your application |
| <dedup-key> | Your key for one incident; reuse it to acknowledge or resolve | Your application |
| <schedule-id> | The id of an on-call schedule | Your provider account |
| `$K9O_BASE_URL` | Base URL of your platform API (curl samples) | From the operator of your deployment |
| `$K9O_PROJECT` | The slug of your project (curl samples) | Your project settings |
| `$K9O_API_KEY` | Your project API key, read from the environment | Your project settings |

## 9. Where to go next

- [Extension manifest](../manifest.ts): the functions, permissions and credential roles.
- [License](../LICENSE)
