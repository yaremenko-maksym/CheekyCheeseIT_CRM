import { redactInviteTokenFromUrl } from '../config/http-logger-serializers'
import { toStorableText } from './sanitize'

/**
 * route.ts — task-telemetry-api security fix (review round 1, HIGH).
 *
 * `route`/`request.url` MUST be stored as pathname-only, everywhere it is
 * written to `telemetry_errors`/`telemetry_events`. A raw URL/route can carry
 * a query string (`?code=...&state=...` — an OAuth callback, or any future
 * token-in-URL pattern) or a hash fragment; the digest endpoint later hands
 * this value verbatim to `.github/workflows/telemetry-digest.yml`, which
 * files it into an issue in a PRIVATE repository (PRIVATE_REPO). Storing the full query
 * string would copy that data into that tracker.
 *
 * ONE helper, reused at every write site (`TelemetryErrorsService`,
 * `TelemetryEventsService`, `TelemetryExceptionFilter`) — no second,
 * drifting implementation of "strip the query/hash".
 *
 * The invite link carries its one-time token in the PATH, so that part is redacted as well, with the
 * function the request log uses.
 */
export function toPathname(route: string): string {
  const withoutHash = route.split('#')[0] ?? ''
  return redactInviteTokenFromUrl(toStorableText(withoutHash.split('?')[0] ?? ''))
}
