import {
  createExtractionWorkerAdapter,
  createExtractionWorkerTransport,
  INFERENCE_ERROR_CODES,
  MAX_HOSTED_BUDGET_MS,
  routerCallCeilingMs,
  routerInputCeilingChars,
  type ExtractionWorkerAdapterConfig,
} from '@crm/inference'
import { z } from 'zod'
import {
  blockPickReplySchema,
  EXTRACTION_TABLE_VERSION,
  isUsableWorkerSecret,
  type BlockPickReply,
  type PickBlocksBody,
} from '../../extraction-worker/link-contract'
import { InMemoryModelBudget } from './model-budget.port'
import { ModelStructurer } from './model-structurer'
import { EXTRACTION_SYSTEM_PROMPT } from './prompt-envelope'

/**
 * The collection side never sees the worker's router config, so it takes the package maxima: no
 * configured router call outlasts this (ADR §5.5 item 2).
 */
const CALL_CEILING_MS = routerCallCeilingMs({ hostedBudgetMs: MAX_HOSTED_BUDGET_MS })
const MARGIN_MS = 10_000
/** The ceiling plus two margins: the caller's own timeout ends a call before the transport does. */
export const WORKER_ADAPTER_TIMEOUT_MS = CALL_CEILING_MS + 2 * MARGIN_MS

const positiveInt = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive())

const workerEnvSchema = z.object({
  EXTRACTION_WORKER_URL: z
    .url({ protocol: /^https?$/ })
    .refine((u) => {
      const url = new URL(u)
      return url.username === '' && url.password === ''
    })
    // The adapter appends `/extract` and `/preflight` to it.
    .transform((u) => u.replace(/\/+$/, '')),
  EXTRACTION_WORKER_SECRET: z.string().refine(isUsableWorkerSecret),
})

const envSchema = z.object({
  // The input window the page is cut to before it leaves (§2.1, H.4): the smallest hosted window.
  EXTRACTION_INPUT_CONTEXT_TOKENS: positiveInt,
  EXTRACTION_INPUT_MAX_ANSWER_TOKENS: positiveInt,
})

/** The smallest hosted input window as deploy writes it; null when unset or malformed. */
export function readExtractionInputWindow(
  rawEnv: Readonly<Record<string, string | undefined>>,
): { contextTokens: number; maxAnswerTokens: number } | null {
  const w = envSchema.safeParse({
    EXTRACTION_INPUT_CONTEXT_TOKENS: rawEnv['EXTRACTION_INPUT_CONTEXT_TOKENS'],
    EXTRACTION_INPUT_MAX_ANSWER_TOKENS: rawEnv['EXTRACTION_INPUT_MAX_ANSWER_TOKENS'],
  })
  return w.success
    ? {
        contextTokens: w.data.EXTRACTION_INPUT_CONTEXT_TOKENS,
        maxAnswerTokens: w.data.EXTRACTION_INPUT_MAX_ANSWER_TOKENS,
      }
    : null
}

export type ExtractionWorkerEnv =
  | { kind: 'unset' }
  | { kind: 'invalid'; keys: string[] }
  | { kind: 'ok'; url: string; secret: string }

const issueKeys = (e: z.ZodError) => e.issues.map((i) => String(i.path[0]))

/**
 * The extraction worker's address and secret, read from the two named keys only. Neither set is no
 * worker; the empty value `.env.example` ships counts as unset. A refusal names keys, never values.
 */
export function readExtractionWorkerEnv(
  rawEnv: Readonly<Record<string, string | undefined>>,
): ExtractionWorkerEnv {
  const env = {
    EXTRACTION_WORKER_URL: rawEnv.EXTRACTION_WORKER_URL || undefined,
    EXTRACTION_WORKER_SECRET: rawEnv.EXTRACTION_WORKER_SECRET || undefined,
  }
  if (env.EXTRACTION_WORKER_URL === undefined && env.EXTRACTION_WORKER_SECRET === undefined) {
    return { kind: 'unset' }
  }
  const parsed = workerEnvSchema.safeParse(env)
  if (!parsed.success) return { kind: 'invalid', keys: [...new Set(issueKeys(parsed.error))] }
  return {
    kind: 'ok',
    url: parsed.data.EXTRACTION_WORKER_URL,
    secret: parsed.data.EXTRACTION_WORKER_SECRET,
  }
}

/**
 * External vacancy intake (spec §D): a fresh structurer per manual parse, over the same worker
 * adapter the collection side uses. Each one has its own one-call budget, never a cycle's, and the
 * caller's short timeout; the transport outlives it by a margin, as above. There is no preflight
 * and no health record: a manual parse stores nothing, so the reply's events are dropped.
 * `undefined` when the worker env is unset or invalid (the caller answers its outage). The input
 * window is optional here: unset, the text is cut by the caller's own cap only.
 */
export function buildManualStructurer(
  rawEnv: Readonly<Record<string, string | undefined>>,
  opts: { timeoutMs: number } & Pick<ExtractionWorkerAdapterConfig, 'fetchImpl'>,
): (() => ModelStructurer) | undefined {
  const worker = readExtractionWorkerEnv(rawEnv)
  if (worker.kind !== 'ok') return undefined
  const window = readExtractionInputWindow(rawEnv)
  const inputCeilingChars = window && routerInputCeilingChars(window, EXTRACTION_SYSTEM_PROMPT)
  const port = createExtractionWorkerAdapter({
    baseUrl: worker.url,
    secret: worker.secret,
    tableVersion: EXTRACTION_TABLE_VERSION,
    timeoutMs: opts.timeoutMs + MARGIN_MS,
    // Stryker disable next-line BlockStatement: equivalent — the sink is a no-op on purpose
    onReply: () => {},
    ...(opts.fetchImpl && { fetchImpl: opts.fetchImpl }),
  })
  return () =>
    new ModelStructurer({
      port,
      budget: new InMemoryModelBudget(1),
      timeoutMs: opts.timeoutMs,
      ...(inputCeilingChars && { inputCeilingChars }),
    })
}

/** A pick's block ids, or a value-free reason it failed (a transport kind, a worker code, `INVALID_REPLY`). */
export type BlockPickOutcome = { ok: true; reply: BlockPickReply } | { ok: false; reason: string }
/** One `/pick-blocks` call; the table version is the picker's own. Never throws. */
export type BlockPicker = (body: Omit<PickBlocksBody, 'tableVersion'>) => Promise<BlockPickOutcome>

/** The worker's reply envelope; the events and health it also carries are not recorded here. */
const pickEnvelopeSchema = z.object({
  result: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data: blockPickReplySchema }),
    z.object({ ok: z.literal(false), code: z.enum(INFERENCE_ERROR_CODES) }),
  ]),
})

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    // not JSON: it fails the envelope schema
  }
  return undefined
}

/**
 * Bookmarklet block map: the worker's `/pick-blocks` over its private transport, in the caller's
 * timeout. Like a manual parse it stores nothing, so there is no preflight and no health record.
 * `undefined` when the worker env is unset or invalid (the caller answers its outage).
 */
export function buildBlockPicker(
  rawEnv: Readonly<Record<string, string | undefined>>,
  opts: { timeoutMs: number } & Pick<ExtractionWorkerAdapterConfig, 'fetchImpl'>,
): BlockPicker | undefined {
  const worker = readExtractionWorkerEnv(rawEnv)
  if (worker.kind !== 'ok') return undefined
  const post = createExtractionWorkerTransport({
    baseUrl: worker.url,
    secret: worker.secret,
    ...(opts.fetchImpl && { fetchImpl: opts.fetchImpl }),
  })
  return async (body) => {
    const res = await post('/pick-blocks', {
      body: JSON.stringify({ ...body, tableVersion: EXTRACTION_TABLE_VERSION }),
      timeoutMs: opts.timeoutMs,
    })
    if (res.kind !== 'ok') return { ok: false, reason: res.kind }
    const parsed = pickEnvelopeSchema.safeParse(parseJson(res.text))
    if (!parsed.success) return { ok: false, reason: 'INVALID_REPLY' }
    const { result } = parsed.data
    return result.ok ? { ok: true, reply: result.data } : { ok: false, reason: result.code }
  }
}
