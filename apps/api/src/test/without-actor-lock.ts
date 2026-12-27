import { lockUserRowsFirst } from '../common/lock-order'

type WriteGates = typeof import('../users/manager-user-writes')

/**
 * `vi.mock('./manager-user-writes', withoutActorLock)`: for a spec that is not about who writes. The
 * other rows are locked and read as in `lockWriteActor`; the operator's rows are left out, and are
 * proven in `users/write-actor-locks.unit.spec.ts`.
 */
export const withoutActorLock = async (original: () => Promise<unknown>): Promise<WriteGates> => ({
  ...((await original()) as WriteGates),
  lockWriteActor: (tx, _actor, others) => lockUserRowsFirst(tx, others),
})
