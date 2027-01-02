export const INFERENCE_ERROR_CODES = [
  /** No key or endpoint is set, or the provider refused the key (HTTP 401): the operator must act. */
  'NOT_CONFIGURED',
  'PROVIDER_ERROR',
  'INVALID_OUTPUT',
  'RATE_LIMITED',
  'TIMEOUT',
  /**
   * No answer, and every available hosted route is limit-blocked for the provider day (own cap,
   * spent models, the CREDIT bit). Carries no reset time (ADR Amendment 2026-11-08, H.2).
   */
  'LIMITS_EXHAUSTED',
  /**
   * A background call (`priority: 'background'`) got no answer, and at least one limit-blocked route
   * was held back only by the interactive reserve: interactive calls still have requests there. The
   * caller defers to its next cycle; it is no limit and never a health flag.
   */
  'RESERVED_FOR_INTERACTIVE',
] as const
export type InferenceErrorCode = (typeof INFERENCE_ERROR_CODES)[number]
