import type { lockSessionActor as real } from '../lock-session-actor'

/**
 * `lockSessionActor` for a spec whose subject is not the locked caller: no lock, the caller passes
 * and every other row is an active JUNIOR. Ids come back in lower case, as Postgres answers them.
 */
export const lockSessionActor: typeof real = async (_tx, _actor, others) =>
  Array.from(others, ([id]) => ({ id: id.toLowerCase(), role: 'JUNIOR', archivedAt: null }))
