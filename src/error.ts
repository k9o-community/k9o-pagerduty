/**
 * ExtensionError — typed error envelope per broadcast-011 Rule 2 cement.
 *
 * Extension-emitted errors carry a typed `<SLUG_SCREAMING>_*` code via the
 * envelope shape declared in openapi.yaml K9oErrorEnvelope component.
 * Tests using `.rejects.toThrow("<message>")` continue to pass because
 * ExtensionError extends Error and preserves the original message.
 *
 *
 *  - Extension errors use `<SLUG_SCREAMING_CASE>_*` prefix in code field
 *  - Gateway-substrate errors use `K9O_*` prefix (extension correctly doesn't emit those)
 */

export class ExtensionError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
    this.name = "ExtensionError";
  }
}

/**
 * PAGERDUTY_* codes emitted by the outbound operations (src/outbound.ts) and
 * the retired entry points (src/main.ts). VALIDATION_ERROR and INTERNAL_ERROR
 * keep the values used before the credential seam; RATE_LIMITED is already
 * declared in openapi.yaml.
 */
export const PagerDutyErrorCode = {
  VALIDATION_ERROR: "PAGERDUTY_VALIDATION_ERROR",
  INTERNAL_ERROR: "PAGERDUTY_INTERNAL_ERROR",
  RATE_LIMITED: "PAGERDUTY_RATE_LIMITED",
  /** REST API HTTP 401/403. */
  AUTH_FAILED: "PAGERDUTY_AUTH_FAILED",
  /** REST API HTTP 404. */
  NOT_FOUND: "PAGERDUTY_NOT_FOUND",
  CREDENTIAL_BROKER_UNAVAILABLE: "PAGERDUTY_CREDENTIAL_BROKER_UNAVAILABLE",
} as const;
