/**
 * Who is signed in, for code outside React. `createSessionRevalidator` (`context/auth.tsx`) owns the
 * check and hands it over here; without one nothing is ever confirmed.
 */
export interface SessionCheck {
  /** Asks the server now: the user id, `null` for a session that ended, `undefined` without an answer. */
  confirmUserId: () => Promise<string | null | undefined>
  /** What this page last heard; `undefined` before the first answer. */
  knownUserId: () => string | null | undefined
}

let current: SessionCheck = {
  // Stryker disable next-line ArrowFunction: equivalent, it is awaited, and `undefined` awaits to itself
  confirmUserId: () => Promise.resolve(undefined),
  knownUserId: () => undefined,
}

export const setSessionCheck = (check: SessionCheck): void => {
  current = check
}
export const confirmUserId: SessionCheck['confirmUserId'] = () => current.confirmUserId()
export const knownUserId: SessionCheck['knownUserId'] = () => current.knownUserId()
