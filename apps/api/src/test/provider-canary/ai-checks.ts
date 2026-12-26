import {
  DEFAULT_TIMEOUT_MS,
  InferenceClient,
  boundedRequest,
  fetchOpenRouterCatalog,
  selectModel,
  type FetchLike,
  type InferenceErrorCode,
  type OpenRouterModel,
} from '@crm/inference'
import type { ConfigService } from '@nestjs/config'
import { z } from 'zod'
import type { Env } from '../../config/env'
import { buildInferenceConfig } from '../../inference/build-inference-config'
import { EXTRACTION_MODEL_GUARDRAILS } from '../../inference/extraction-guardrails'
import { VACANCY_QUESTION } from '../../job-sourcing/queue/manual-parse.service'
import { assertModelAllowed } from '../../job-sourcing/structuring/ai-input-gate'
import { modelReplySchema } from '../../job-sourcing/structuring/extraction-result-guard'
import { buildExtractionPrompt } from '../../job-sourcing/structuring/prompt-envelope'
import { ResumeAiDailyBudget } from '../../resumes/resume-ai-daily-budget'
import { ResumeAiService, type ResumeExtractionResult } from '../../resumes/resume-ai.service'
import { failed, ok, type CheckResult, type FailureClass, type StepStatus } from './canary-result'
import type { CanaryCheck, CanaryEnv } from './run-checks'

/** Synthetic, non-personal inputs: no name, no contact, no real employer. */
export const SYNTHETIC_VACANCY =
  'Senior TypeScript Engineer (remote). A product team is hiring a backend engineer to build ' +
  'NestJS services on PostgreSQL. Requirements: 5+ years of TypeScript, experience with REST APIs. ' +
  'Full-time, fully remote within Europe.'
export const SYNTHETIC_RESUME =
  'Backend engineer. Summary: eight years of building web services. Skills: TypeScript, Node.js, ' +
  'PostgreSQL, Docker. Experience: 2018-2024, backend engineer at a software company, built REST ' +
  'APIs and background jobs. Education: 2014-2018, bachelor of computer science. Languages: ' +
  'English (fluent).'

export const JEV_SECRETS = ['JEV_API_KEY'] as const
export const CLOUDFLARE_SECRETS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_AI_TOKEN'] as const
export const OPENROUTER_SECRETS = ['OPENROUTER_API_KEY'] as const

const VACANCY_QUESTION_ID = 'vacancy'

export function classOfInferenceCode(code: InferenceErrorCode): FailureClass {
  switch (code) {
    case 'RATE_LIMITED':
      return 'rate_limited'
    case 'TIMEOUT':
      return 'timeout'
    case 'INVALID_OUTPUT':
      return 'schema_mismatch'
    case 'PROVIDER_ERROR':
      return 'provider_error'
    default:
      return 'unexpected'
  }
}

/** Jev, through the production client and the production vacancy question. */
export function jevCheck(deps: { fetchImpl?: FetchLike } = {}): CanaryCheck {
  return {
    id: 'jev',
    secrets: JEV_SECRETS,
    timeoutMs: 60_000,
    async run(env: CanaryEnv): Promise<CheckResult> {
      const client = new InferenceClient(
        buildInferenceConfig({ JEV_API_KEY: env['JEV_API_KEY'] }),
        deps,
      )
      const res = await client.decision.decide({
        state: { text: SYNTHETIC_VACANCY },
        questions: [{ id: VACANCY_QUESTION_ID, kind: 'noul', instructions: VACANCY_QUESTION }],
      })
      if (!res.ok) return failed(classOfInferenceCode(res.code))
      const answered = res.answers.some((a) => a.kind === 'noul' && a.id === VACANCY_QUESTION_ID)
      return answered ? ok(1) : failed('empty')
    },
  }
}

/**
 * The daily call budget production keeps in Postgres, replaced by an always-yes one: the canary needs
 * no database, and its calls are not booked there. `extractStructure` itself bounds them: two
 * attempts plus one move to the second model, so at most 3 calls.
 */
class InMemoryResumeBudget extends ResumeAiDailyBudget {
  constructor() {
    super(null as never)
  }
  override async reserveCall(): Promise<boolean> {
    return true
  }
  override async releaseCall(): Promise<void> {
    return undefined
  }
}

export function judgeResumeExtraction(r: ResumeExtractionResult): CheckResult {
  if (r.ok) return ok(1)
  switch (r.code) {
    case 'QUOTA_EXCEEDED':
      return failed('rate_limited')
    case 'MODEL_INVALID_JSON':
      return failed('schema_mismatch')
    case 'MODEL_ERROR':
      return failed('provider_error')
    default:
      return failed('unexpected')
  }
}

/** One attempt holds up to 3 production calls (above) of 60 s each. */
const CLOUDFLARE_TIMEOUT_MS = 200_000

/** Cloudflare Workers AI, through the API's resume extraction (its model chain and parser). */
export function cloudflareCheck(): CanaryCheck {
  return {
    id: 'cloudflare-ai',
    secrets: CLOUDFLARE_SECRETS,
    timeoutMs: CLOUDFLARE_TIMEOUT_MS,
    async run(env: CanaryEnv): Promise<CheckResult> {
      const values: Record<string, string | undefined> = {
        CLOUDFLARE_ACCOUNT_ID: env['CLOUDFLARE_ACCOUNT_ID'],
        CLOUDFLARE_AI_TOKEN: env['CLOUDFLARE_AI_TOKEN'],
      }
      const config = { get: (key: string) => values[key] } as unknown as ConfigService<Env, true>
      const service = new ResumeAiService(config, new InMemoryResumeBudget())
      return judgeResumeExtraction(await service.extractStructure(SYNTHETIC_RESUME))
    },
  }
}

/**
 * The limit of the whole attempt, from the start of `run`: the catalog read, the endpoint list read
 * (NO_RETENTION_TIMEOUT_MS) and two chat calls for every free vendor, as many as the catalogue lists. It
 * is a bound on the total, not a sum of those parts: refusals that come fast cost nothing against it.
 * The runner only races a timer and never cancels `run`, so the loop keeps its own deadline (below) and
 * `run` returns before the timer fires.
 */
const OPENROUTER_TIMEOUT_MS = 440_000
/** The two chat calls one model may need (the client asks again once when the reply fails the schema). */
const MODEL_CALLS_MS = 2 * DEFAULT_TIMEOUT_MS
/** Kept free of the limit when a model is started, for the work that is not a call. */
const DEADLINE_MARGIN_MS = 5_000
/** OpenRouter's 401, 402 (no credit) or 403: a refused key, which every model would refuse the same way. */
const REFUSED_KEY_STATUS: ReadonlySet<number> = new Set([401, 402, 403])
/** OpenRouter's public list of the endpoints that keep no data. It takes no key. */
const NO_RETENTION_URL = 'https://openrouter.ai/api/v1/endpoints/zdr'
/** A side input: a list read past this gives up, and the check goes on in the catalogue's order. */
export const NO_RETENTION_TIMEOUT_MS = 15_000
/** The list is about 1.3 MB today (1,189 entries); the cap leaves room for it to grow. */
const NO_RETENTION_MAX_BYTES = 4 * 1024 * 1024
const noRetentionListSchema = z.object({ data: z.array(z.unknown()) })
const noRetentionEntrySchema = z.object({ model_id: z.string(), status: z.number() })

/** The id part before `/`. A leading `~` marks a "latest" alias of the same vendor: `~z-ai/x` is `z-ai`. */
const vendorOf = (id: string): string => id.replace(/^~/, '').split('/')[0] ?? id

/**
 * The free models the canary may use, in order. A model OpenRouter lists as keeping no data
 * (`noRetention`) comes first, the others after: production sends `data_collection: deny`, and a
 * model with no endpoint that accepts it may answer 404. The list covers zero-retention endpoints, a
 * stricter control, so it is an order hint, not a proof. Inside each group: production's selector over the listed catalog, restricted
 * to `:free` ids and a zero prompt price. One per vendor (the id part before `/`, a leading `~` ignored)
 * over both groups, because a vendor throttles its models together and the attempts must not share one
 * limit. Every vendor of the catalogue is picked, with no cap: the list of free models changes often, and
 * the check follows it. Fails closed: no free model means no chat call.
 */
export function pickFreeModels(
  catalog: readonly OpenRouterModel[],
  noRetention: ReadonlySet<string>,
): string[] {
  const free = catalog.filter((m) => m.id.endsWith(':free'))
  const groups = [
    free.filter((m) => noRetention.has(m.id)),
    free.filter((m) => !noRetention.has(m.id)),
  ]
  const picked: string[] = []
  const usedVendors = new Set<string>()
  for (const group of groups) {
    let left = group.filter((m) => !usedVendors.has(vendorOf(m.id)))
    for (;;) {
      const next = selectModel(left, {
        maxPromptPriceUsdPerMTok: 0,
        minContextTokens: EXTRACTION_MODEL_GUARDRAILS.minContextTokens,
        preferredModelIds: [],
      })
      if (next === null) break
      const vendor = vendorOf(next.id)
      picked.push(next.id)
      usedVendors.add(vendor)
      left = left.filter((m) => vendorOf(m.id) !== vendor)
    }
  }
  return picked
}

/**
 * The models OpenRouter lists as keeping no data, whose endpoint is up (status 0 or more; negative is
 * down). No key is sent: the list is public. A malformed entry is skipped; the read fails only when
 * the body is not JSON, `data` is not an array, no entry of a non-empty list fits the shape, or the
 * body is over NO_RETENTION_MAX_BYTES (boundedRequest's `tooLarge`, which arrives with the 2xx status).
 * A failure gives an empty set and the status it failed with (0 for a timeout or a network error), for
 * the log only: a list over the cap is logged as `zdr` with 200.
 */
async function readNoRetentionModels(
  send: FetchLike,
): Promise<{ readonly ids: ReadonlySet<string>; readonly failedStatus?: number }> {
  const res = await boundedRequest({
    url: NO_RETENTION_URL,
    method: 'GET',
    timeoutMs: NO_RETENTION_TIMEOUT_MS,
    maxBytes: NO_RETENTION_MAX_BYTES,
    fetchImpl: send,
  })
  if (res.kind !== 'ok') {
    return { ids: new Set<string>(), failedStatus: res.kind === 'timeout' ? 0 : (res.status ?? 0) }
  }
  let body: unknown
  try {
    body = JSON.parse(res.text)
  } catch {
    return { ids: new Set<string>(), failedStatus: res.status }
  }
  const list = noRetentionListSchema.safeParse(body)
  if (!list.success) return { ids: new Set<string>(), failedStatus: res.status }
  const entries = list.data.data.flatMap((raw) => {
    const entry = noRetentionEntrySchema.safeParse(raw)
    return entry.success ? [entry.data] : []
  })
  if (entries.length === 0 && list.data.data.length > 0) {
    return { ids: new Set<string>(), failedStatus: res.status }
  }
  return { ids: new Set(entries.filter((e) => e.status >= 0).map((e) => e.model_id)) }
}

/**
 * OpenRouter, through the API's production extraction client and the production extraction prompt
 * and reply schema, on free models only. One catalog read, then one read of OpenRouter's list of
 * endpoints that keep no data (its failure only goes to the log), then up to two chat calls a model
 * (the client asks again once when the reply does not fit the schema), for one model of every vendor
 * in the catalogue until one answers. The listed models go first: production sends
 * `data_collection: deny`, and a model with no endpoint that accepts it may answer 404. Production does
 * not use these models, so any failure of one (gone, 4xx, 5xx, rate limited, a reply outside the schema,
 * a network error) gives way to the next. Only a refused key (401, 402, 403) is `rejected` at once, on
 * the catalog read or a chat call: no other model is asked. When every model fails the check is red with
 * the last class and one step line per model. The whole attempt is bound by OPENROUTER_TIMEOUT_MS: before
 * each model the loop stops, as `timeout` with the step lines so far, once the two calls it may need no
 * longer fit into what is left.
 */
export function openRouterCheck(deps: { fetchImpl?: FetchLike } = {}): CanaryCheck {
  return {
    id: 'openrouter',
    secrets: OPENROUTER_SECRETS,
    timeoutMs: OPENROUTER_TIMEOUT_MS,
    async run(env: CanaryEnv): Promise<CheckResult> {
      const startedAt = Date.now()
      const apiKey = env['OPENROUTER_API_KEY']
      const send: FetchLike = deps.fetchImpl ?? ((url, init) => fetch(url, init))
      // The catalog result carries no status: record the last one, as the chat calls do below.
      let catalogStatus = 0
      // Every failed step, for the log only: it changes neither the class nor the verdict.
      const steps: StepStatus[] = []
      const catalog = await fetchOpenRouterCatalog({
        ...(apiKey !== undefined && { apiKey }),
        fetchImpl: async (url, init) => {
          const response = await send(url, init)
          catalogStatus = response.status
          return response
        },
      })
      if (!catalog.ok) {
        steps.push({ step: 'catalog', status: catalogStatus })
        if (REFUSED_KEY_STATUS.has(catalogStatus)) return failed('rejected', steps)
        return failed(
          catalog.code === 'RATE_LIMITED'
            ? 'rate_limited'
            : catalog.code === 'TIMEOUT'
              ? 'timeout'
              : 'provider_error',
          steps,
        )
      }
      const gate = assertModelAllowed('yes', { onUnspecified: 'block' })
      if (gate === 'BLOCKED_AI_INPUT_NO' || gate === 'BLOCKED_AI_INPUT_UNSPECIFIED') {
        return failed('unexpected')
      }
      const noRetention = await readNoRetentionModels(send)
      if (noRetention.failedStatus !== undefined) {
        steps.push({ step: 'zdr', status: noRetention.failedStatus })
      }
      const prompt = buildExtractionPrompt(gate, SYNTHETIC_VACANCY)
      const config = buildInferenceConfig({
        OPENROUTER_API_KEY: apiKey,
        INFERENCE_EXTRACTION_PROVIDER: 'openrouter',
      })
      let last = failed('empty', steps)
      for (const modelId of pickFreeModels(catalog.models, noRetention.ids)) {
        const left = OPENROUTER_TIMEOUT_MS - (Date.now() - startedAt)
        if (left < MODEL_CALLS_MS + DEADLINE_MARGIN_MS) return failed('timeout', steps)
        // The client reports a refused key, a 5xx and a missing model as one code: tell them apart here.
        const seen = { status: 0, modelGone: false }
        const client = new InferenceClient(config, {
          resolveOpenRouterModelId: () => modelId,
          onOpenRouterModelUnavailable: async () => {
            seen.modelGone = true
            return null
          },
          fetchImpl: async (url, init) => {
            // The client may ask a model twice: a call with no answer must not keep the first one's status.
            seen.status = 0
            const response = await send(url, init)
            seen.status = response.status
            return response
          },
        })
        const res = await client.extraction.extract({
          input: prompt.user,
          instruction: prompt.system,
          schema: modelReplySchema,
        })
        if (res.ok) return ok(1)
        steps.push({ step: modelId, status: seen.status })
        last = failed(classOfInferenceCode(res.code), steps)
        if (!seen.modelGone && REFUSED_KEY_STATUS.has(seen.status)) {
          return failed('rejected', steps)
        }
      }
      return last
    },
  }
}
