import { Agent } from 'undici'
import { guardedLookup } from './egress-lookup'

/** `guardedLookup` answers for the socket itself, so the vetted address is the one it connects to. */
const dispatcher = new Agent({
  connect: { lookup: (...args) => guardedLookup(...args) },
  // The types of the built-in fetch describe undici 6; its `Dispatcher` differs only in `FormData`.
}) as unknown as NonNullable<RequestInit['dispatcher']>

/**
 * The global `fetch` for third-party sources, on connections that can only reach a public address: a
 * DNS answer that turns private after `assertEgressAllowed` is refused too. That refusal is rethrown as
 * the `EGRESS_FORBIDDEN_ADDRESS` error itself, not as fetch's "fetch failed" around it.
 *
 * A URL whose host is an IP literal needs no lookup, so it is NOT checked here. `boundedFetchText`
 * refuses such hosts: call through it, or pass a host fixed in the code.
 */
export async function guardedFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, dispatcher })
  } catch (error) {
    const { cause } = error as { cause?: NodeJS.ErrnoException }
    throw cause?.code === 'EGRESS_FORBIDDEN_ADDRESS' ? cause : error
  }
}
