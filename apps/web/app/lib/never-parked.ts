/**
 * Options of a write that must not be sent later on its own: offline the library parks a mutation
 * and sends it after a reconnect, maybe for someone else. With this it fails at once.
 */
export const NEVER_PARKED = { networkMode: 'always' } as const
