/**
 * Reads that show what was written before, like the server: «Скасувати» first asks whether the
 * value of its save is still there. Register them after `mockAuthAs`; the write itself is answered
 * by the common mock.
 */
import type { Page, Route } from '@playwright/test'
import { teamSchema } from '../../../../packages/shared/src/schemas/teams'
import { userWithPermissionsResponseSchema } from '../../../../packages/shared/src/schemas/users'
import type { MockUser, TEAMS } from './mock-data'
import { API_GLOB, jsonValid } from './route-helpers'
import { buildSelfView } from './view-builders'

async function keepWrites(page: Page, path: string, read: (r: Route, saved: object) => unknown) {
  let saved = {}
  await page.route(`${API_GLOB}${path}`, async (r) => {
    if (r.request().method() === 'GET') {
      await read(r, saved)
      return
    }
    saved = { ...saved, ...(r.request().postDataJSON() as object) }
    await r.fallback()
  })
}

export const keepSelfWrites = (page: Page, user: MockUser) =>
  keepWrites(page, '/users/me', (r, saved) => {
    const view = buildSelfView(user) as { user: object }
    return jsonValid(r, userWithPermissionsResponseSchema, {
      ...view,
      user: { ...view.user, ...saved },
    })
  })

export const keepTeamWrites = (page: Page, team: (typeof TEAMS)[number]) =>
  keepWrites(page, `/teams/${team.id}`, (r, saved) =>
    jsonValid(r, teamSchema, { ...team, ...saved }),
  )
