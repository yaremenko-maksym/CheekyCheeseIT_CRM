import { vi } from 'vitest'

/**
 * Audit hardening §K: a user-returning write in `UsersController` answers the caller's own read
 * (`findById(caller)` then `buildProfileView(viewer, target)`). Controller specs that only care
 * what a write forwards spread these into their `UsersService` double; the read echoes the id.
 */
export function profileResponseStubs() {
  return {
    findById: vi.fn(async (id: string) => ({ id, role: 'ADMIN' })),
    buildProfileView: vi.fn(async (_viewer: unknown, id: string) => ({ user: { id } })),
  }
}
