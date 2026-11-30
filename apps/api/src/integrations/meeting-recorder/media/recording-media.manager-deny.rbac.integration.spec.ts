import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../../../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
} from '../../../test/__test-helpers__/manager-deny-app'

/**
 * The recording-media intake is `@Public()` and authenticates by a connection bearer token only
 * (`RecordingMediaAuthenticationGuard`). A CRM session — MANAGER or ADMIN — is not a credential
 * there: every handler answers 401 to a session cookie without the bearer. The bearer control
 * (a known connection gets 2xx) is `recording-media-guards.spec.ts`.
 */

const NS = 'b2a10008-0008'
const ID = nsId(NS, 1)

const ROUTES: ReadonlyArray<readonly ['GET' | 'POST', string]> = [
  ['POST', '/api/integrations/meeting-recorder/media/v1/uploads'],
  ['GET', `/api/integrations/meeting-recorder/media/v1/uploads/${ID}`],
  ['POST', `/api/integrations/meeting-recorder/media/v1/uploads/${ID}/parts/1`],
  ['POST', `/api/integrations/meeting-recorder/media/v1/uploads/${ID}/complete`],
  ['POST', `/api/integrations/meeting-recorder/media/v1/artifacts/${ID}/playback`],
]

describe.skipIf(!hasDatabaseUrl())('recording media — a session is not a credential', () => {
  let app: ManagerDenyApp

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
  }, 300_000)

  afterAll(async () => {
    await app?.close()
  })

  it.each(ROUTES)(
    '%s %s: MANAGER and ADMIN sessions without the bearer get 401',
    async (method, url) => {
      for (const who of [app.manager, app.admin]) {
        const res = await app.call(who, method, url, method === 'POST' ? {} : undefined)
        expect(res.status, `${who.role} ${method} ${url}`).toBe(401)
      }
    },
  )
})
