import { z } from 'zod'
import { INFERENCE_ERROR_CODES } from '../contracts/errors'
import type { ExtractionPort, ExtractionRequest, ExtractionResult } from '../contracts/extraction'
import {
  boundedRequestToExtractionWorker,
  DEFAULT_MAX_BYTES,
  type BoundedResult,
  type FetchLike,
} from '../http/bounded-request'
import { parseJsonOrNull } from '../internal/chat-completions'
import type { RouterReadiness } from '../router/readiness'

const MAX_REPLY_EVENTS = 100
/**
 * One readiness request (ADR §5.3, H.3): a state read on the worker over the internal network, no
 * provider call and no queue behind `extract`, so seconds are ample; past them the worker is
 * `UNREACHABLE`.
 */
export const PREFLIGHT_TIMEOUT_MS = 10_000

// `exactOptional`: JSON has no `undefined`, and the port's types are exact-optional.
const usageSchema = z
  .object({
    totalTokens: z.number().int().nonnegative().exactOptional(),
  })
  .strict()

/**
 * The worker's reply, untrusted (ADR §2.4): the data is parsed again with the caller's schema.
 * Built per adapter, not at load: a broken schema then fails its adapter, not the whole module.
 * The events and the health flags (ADR §5.3) are checked with the rest; nothing here reads them.
 */
const buildReplySchema = () =>
  z
    .object({
      events: z.array(z.looseObject({ type: z.string() })).max(MAX_REPLY_EVENTS),
      health: z
        .object({
          modelListStale: z.boolean(),
          failedJobs: z.array(z.enum(['daily', 'chain'])),
        })
        .strict(),
      result: z.discriminatedUnion('ok', [
        z
          .object({ ok: z.literal(true), data: z.unknown(), usage: usageSchema.exactOptional() })
          .strict(),
        z.object({ ok: z.literal(false), code: z.enum(INFERENCE_ERROR_CODES) }).strict(),
      ]),
    })
    .strict()

export type ExtractionWorkerAdapterConfig = {
  /** The worker on its private network, e.g. `http://crm-extraction-worker:3100`. */
  baseUrl: string
  secret: string
  /** `EXTRACTION_TABLE_VERSION` of this image; a mismatch is refused by the worker. */
  tableVersion: string
  timeoutMs: number
  fetchImpl?: FetchLike
}

/** The worker's routes (ADR §2.4): the seven its server serves. */
export type ExtractionWorkerRoute =
  | '/extract'
  | '/preflight'
  | '/resume-write'
  | '/visual-check'
  | '/classify-roles'
  | '/resume-tailor'
  | '/pick-blocks'
/** Checked at runtime too: a cast or an untyped caller cannot reach another path on the worker host. */
const WORKER_ROUTES: ReadonlySet<string> = new Set<ExtractionWorkerRoute>([
  '/extract',
  '/preflight',
  '/resume-write',
  '/visual-check',
  '/classify-roles',
  '/resume-tailor',
  '/pick-blocks',
])

/**
 * One authenticated POST to the worker: the shared-secret header, the private-host URL rule and the
 * reply size cap. Shared by this adapter and the api's resume-verification clients. Never throws.
 */
export type ExtractionWorkerTransport = (
  route: ExtractionWorkerRoute,
  req: { body?: string; timeoutMs: number; signal?: AbortSignal | undefined },
) => Promise<BoundedResult>

export function createExtractionWorkerTransport(
  config: Pick<ExtractionWorkerAdapterConfig, 'baseUrl' | 'secret' | 'fetchImpl'>,
): ExtractionWorkerTransport {
  const headers = {
    authorization: `Bearer ${config.secret}`,
    'content-type': 'application/json',
  }
  return (route, req) => {
    // Any other route is refused before a request, so only the listed routes are reachable.
    if (!WORKER_ROUTES.has(route)) return Promise.resolve({ kind: 'transport' })
    return boundedRequestToExtractionWorker({
      url: `${config.baseUrl}${route}`,
      method: 'POST',
      headers,
      ...(req.body !== undefined && { body: req.body }),
      timeoutMs: req.timeoutMs,
      maxBytes: DEFAULT_MAX_BYTES,
      signal: req.signal,
      fetchImpl: config.fetchImpl,
    })
  }
}

/** What a `/preflight` call found (H.3): the worker's answer, or `UNREACHABLE` without a valid one. */
export type WorkerReadiness = { readiness: RouterReadiness | 'UNREACHABLE' }

/**
 * The API's `ExtractionPort` over the worker (ADR §2.4): sends the input, the table version and a
 * `background` priority only.
 * The caller's instruction, schema and small dose never cross; the worker builds its own request
 * from the same checked-in module. Any refused, failed or malformed call is `PROVIDER_ERROR`. A
 * failure code the router delivered passes through, because §5.4 decides the record by it; only
 * `RATE_LIMITED`, which §5.4 has no row for, becomes `PROVIDER_ERROR`. The caller's abort closes the
 * connection and answers `TIMEOUT`, as the router does. Never throws.
 */
export function createExtractionWorkerAdapter(
  config: ExtractionWorkerAdapterConfig,
): ExtractionPort {
  const replySchema = buildReplySchema()
  const post = createExtractionWorkerTransport(config)
  return {
    async extract<T>(req: ExtractionRequest<T>): Promise<ExtractionResult<T>> {
      const failed: ExtractionResult<T> = { ok: false, code: 'PROVIDER_ERROR' }
      // `/extract` is text-only: images are never dropped silently, the visual check has its own route.
      if (req.images !== undefined) return { ok: false, code: 'NOT_CONFIGURED' }
      const res = await post('/extract', {
        body: JSON.stringify({
          input: req.input,
          tableVersion: config.tableVersion,
          ...(req.priority === 'background' && { priority: 'background' }),
        }),
        timeoutMs: config.timeoutMs,
        signal: req.signal,
      })
      if (res.kind === 'timeout') return res.aborted ? { ok: false, code: 'TIMEOUT' } : failed
      if (res.kind !== 'ok') return failed
      const parsed = replySchema.safeParse(parseJsonOrNull(res.text))
      if (!parsed.success) return failed
      const { result } = parsed.data
      if (!result.ok) {
        // §5.4 has no row for RATE_LIMITED and the router never answers it publicly.
        return result.code === 'RATE_LIMITED' ? { ...result, code: 'PROVIDER_ERROR' } : result
      }
      const data = req.schema.safeParse(result.data)
      if (!data.success) return failed
      return { ok: true, data: data.data, ...(result.usage && { usage: result.usage }) }
    },
  }
}
