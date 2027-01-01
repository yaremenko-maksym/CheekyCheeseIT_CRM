/**
 * A silent stub of `TelemetryErrorsService` for specs that do not care about the
 * telemetry channel.
 *
 * Added together with SR-H-1 (PR #664, round 1): `NotificationsService` got a second
 * constructor parameter, and about thirty specs construct it directly. The stub lives
 * next to the service, following `notifications/__test-helpers__/notifications-stub.ts`
 * and for the same reason: the next change to this surface is fixed in one place, not
 * in thirty.
 *
 * The dependency is NOT made optional (`@Optional()`), by the same argument that the
 * neighbouring stub records: forgotten module wiring would give a silent "errors just
 * never reach telemetry", that is, a failure of the observability channel that nobody
 * would notice. A required parameter breaks loudly — in
 * `app.module.container.spec.ts`, which boots the real graph.
 */
import { vi } from 'vitest'
import type { TelemetryErrorsService } from '../telemetry-errors.service'

export function makeTelemetryErrorsStub(): TelemetryErrorsService {
  return {
    recordError: vi.fn().mockResolvedValue(undefined),
  } as unknown as TelemetryErrorsService
}
