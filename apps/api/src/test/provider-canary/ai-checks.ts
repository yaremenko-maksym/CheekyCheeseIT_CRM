import {
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  InferenceClient,
  fetchOpenRouterCatalog,
  isOpenRouterModerationRefusal,
  readBounded,
  selectModel,
  type FetchLike,
  type InferenceErrorCode,
  type OpenRouterModel,
} from '@crm/inference'
import type { ConfigService } from '@nestjs/config'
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
    // The runner skips a check whose secret is missing, so here it means the provider refused the key.
    case 'NOT_CONFIGURED':
      return 'rejected'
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
      return failed(r.keyRefused === true ? 'rejected' : 'provider_error')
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
 * The limit of the whole attempt, from the start of `run`: the catalog read and two chat calls for every
 * free vendor, as many as the catalogue lists. It is a bound on the total, not a sum of those parts:
 * refusals that come fast cost nothing against it.
 * The runner only races a timer and never cancels `run`, so the loop keeps its own deadline (below) and
 * `run` returns before the timer fires.
 */
const OPENROUTER_TIMEOUT_MS = 440_000
/** The two chat calls one model may need (the client asks again once when the reply fails the schema). */
const MODEL_CALLS_MS = 2 * DEFAULT_TIMEOUT_MS
/** Kept free of the limit when a model is started, for the work that is not a call. */
const DEADLINE_MARGIN_MS = 5_000
/**
 * OpenRouter's 401, 402 (no credit) or 403: a refused key, which every model would refuse the same way.
 * The exception is a 403 from the moderation of one model (`isOpenRouterModerationRefusal`).
 */
const REFUSED_KEY_STATUS: ReadonlySet<number> = new Set([401, 402, 403])

/** The start of the correction the production client sends when a JSON reply fit no schema. */
const SCHEMA_RETRY_HINT = 'The JSON did not match the required schema'

/** The id part before `/`. A leading `~` marks a "latest" alias of the same vendor: `~z-ai/x` is `z-ai`. */
const vendorOf = (id: string): string => id.replace(/^~/, '').split('/')[0] ?? id

/**
 * The free models the canary may use, in order: production's selector over the listed catalog,
 * restricted to `:free` ids and zero prompt and completion prices. One per vendor (the id part before
 * `/`, a leading `~` ignored), because a vendor throttles its models together and the attempts must
 * not share one limit. Every vendor of the catalogue is picked, with no cap: the list of free models changes often,
 * and the check follows it. Fails closed: no free model means no chat call.
 */
export function pickFreeModels(catalog: readonly OpenRouterModel[]): string[] {
  let left = catalog.filter((m) => m.id.endsWith(':free') && m.completionPriceUsdPerMTok === 0)
  const picked: string[] = []
  for (;;) {
    const next = selectModel(left, {
      maxPromptPriceUsdPerMTok: 0,
      minContextTokens: EXTRACTION_MODEL_GUARDRAILS.minContextTokens,
      preferredModelIds: [],
    })
    if (next === null) return picked
    const vendor = vendorOf(next.id)
    picked.push(next.id)
    left = left.filter((m) => vendorOf(m.id) !== vendor)
  }
}

// The text is invented, so the canary allows data collection; production's own `deny` is covered by its adapter spec.
function allowDataCollection(body: string): string {
  const parsed = JSON.parse(body) as { provider?: object }
  return JSON.stringify({ ...parsed, provider: { ...parsed.provider, data_collection: 'allow' } })
}

/**
 * OpenRouter, through the API's production extraction client and the production extraction prompt
 * and reply schema, on free models only. One catalog read, then up to two chat calls a model (the
 * client asks again once when the reply does not fit the schema), for one model of every vendor in
 * the catalogue until one answers. Each chat call allows data collection (`allowDataCollection`),
 * which production does not. Production does not use these models, so any failure of one (gone, 4xx,
 * 5xx, rate limited, a 403 from its moderation, a reply outside the schema, a network error) gives
 * way to the next. Only a refused key (401, 402, any other 403) is `rejected` at once, on the
 * catalog read or a chat call: no other model is asked.
 * When no model gives a valid reply but at least one answered with a JSON object outside the
 * schema, the provider works: the check is ok, with a note in the log. Otherwise it is red with the
 * last class and one step line per model. The whole attempt is bound by OPENROUTER_TIMEOUT_MS:
 * before each model the loop stops, once the two calls it may need no longer fit into what is left,
 * and the answers so far decide as above (`timeout` when none).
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
        const failure: FailureClass = REFUSED_KEY_STATUS.has(catalogStatus)
          ? 'rejected'
          : catalog.code === 'RATE_LIMITED'
            ? 'rate_limited'
            : catalog.code === 'TIMEOUT'
              ? 'timeout'
              : 'provider_error'
        return failed(failure, [{ step: 'catalog', status: catalogStatus, failure }])
      }
      const gate = assertModelAllowed('yes', { onUnspecified: 'block' })
      if (gate === 'BLOCKED_AI_INPUT_NO' || gate === 'BLOCKED_AI_INPUT_UNSPECIFIED') {
        return failed('unexpected')
      }
      const prompt = buildExtractionPrompt(gate, SYNTHETIC_VACANCY)
      const config = buildInferenceConfig({
        OPENROUTER_API_KEY: apiKey,
        INFERENCE_EXTRACTION_PROVIDER: 'openrouter',
      })
      let last = failed('empty', steps)
      // Models that answered with a real completion outside the schema: the provider works.
      let outsideSchema = 0
      for (const modelId of pickFreeModels(catalog.models)) {
        const left = OPENROUTER_TIMEOUT_MS - (Date.now() - startedAt)
        if (left < MODEL_CALLS_MS + DEADLINE_MARGIN_MS) {
          last = failed('timeout', steps)
          break
        }
        // The client reports a 402, a 403, a 5xx and a missing model as one code: tell them apart here.
        const seen = { status: 0, moderated: false, schemaHint: false }
        const client = new InferenceClient(config, {
          resolveOpenRouterModelId: () => modelId,
          fetchImpl: async (url, init) => {
            // The client may ask a model twice: a call with no answer must not keep the first one's status.
            seen.status = 0
            if (init?.body?.includes(SCHEMA_RETRY_HINT) === true) seen.schemaHint = true
            const response = await send(
              url,
              init?.body === undefined ? init : { ...init, body: allowDataCollection(init.body) },
            )
            seen.status = response.status
            if (response.status !== 403) return response
            // The body can be read once: the client gets the text read here.
            const read = await readBounded(response, DEFAULT_MAX_BYTES, init?.signal)
            const text = read.kind === 'text' ? read.text : ''
            seen.moderated = isOpenRouterModerationRefusal(text)
            return {
              status: response.status,
              ...(response.headers !== undefined && { headers: response.headers }),
              body: null,
              text: async () => text,
            }
          },
        })
        const res = await client.extraction.extract({
          input: prompt.user,
          instruction: prompt.system,
          schema: modelReplySchema,
        })
        if (res.ok) return ok(1)
        const refused = !seen.moderated && REFUSED_KEY_STATUS.has(seen.status)
        const failure = refused ? 'rejected' : classOfInferenceCode(res.code)
        steps.push({ step: modelId, status: seen.status, failure })
        last = failed(failure, steps)
        if (refused) return last
        // The hint is sent only after a first reply that was a JSON object outside the schema (an empty,
        // blank or cut-off 200 gets another text), so a 429, 5xx or timeout on the retry does not undo it.
        if (seen.schemaHint) outsideSchema += 1
      }
      return outsideSchema > 0 ? ok(outsideSchema, { steps, outsideSchema }) : last
    },
  }
}
