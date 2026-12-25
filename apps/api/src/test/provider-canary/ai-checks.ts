import {
  InferenceClient,
  fetchOpenRouterCatalog,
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

export const MAX_FREE_MODELS = 3
/** One attempt holds the catalog read and two chat calls for each model, of 60 s each. */
const OPENROUTER_TIMEOUT_MS = 440_000
/** OpenRouter's 401, 402 (no credit) or 403: a refused key, which every model would refuse the same way. */
const REFUSED_KEY_STATUS: ReadonlySet<number> = new Set([401, 402, 403])

/**
 * The free models the canary may use, in order: production's selector over the listed catalog,
 * restricted to `:free` ids and a zero prompt price. At most one per vendor (the id part before `/`),
 * because a vendor throttles its models together and the attempts must not share one limit.
 * Fails closed: no free model means no chat call.
 */
export function pickFreeModels(catalog: readonly OpenRouterModel[]): string[] {
  const picked: string[] = []
  let left = catalog.filter((m) => m.id.endsWith(':free'))
  while (picked.length < MAX_FREE_MODELS) {
    const next = selectModel(left, {
      maxPromptPriceUsdPerMTok: 0,
      minContextTokens: EXTRACTION_MODEL_GUARDRAILS.minContextTokens,
      preferredModelIds: [],
    })
    if (next === null) break
    picked.push(next.id)
    const vendor = next.id.split('/')[0]
    left = left.filter((m) => m.id.split('/')[0] !== vendor)
  }
  return picked
}

/**
 * OpenRouter, through the API's production extraction client and the production extraction prompt
 * and reply schema, on free models only. One catalog read, then up to two chat calls a model (the
 * client asks again once when the reply does not fit the schema). Production does not use these
 * models, so one that is gone, answers 5xx or is rate limited gives way to the next. A refused key
 * (401, 402, 403) is `rejected` at once, on the catalog read or a chat call: no other model is asked.
 */
export function openRouterCheck(deps: { fetchImpl?: FetchLike } = {}): CanaryCheck {
  return {
    id: 'openrouter',
    secrets: OPENROUTER_SECRETS,
    timeoutMs: OPENROUTER_TIMEOUT_MS,
    async run(env: CanaryEnv): Promise<CheckResult> {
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
      const prompt = buildExtractionPrompt(gate, SYNTHETIC_VACANCY)
      const config = buildInferenceConfig({
        OPENROUTER_API_KEY: apiKey,
        INFERENCE_EXTRACTION_PROVIDER: 'openrouter',
      })
      let last = failed('empty')
      for (const modelId of pickFreeModels(catalog.models)) {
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
        if (!seen.modelGone && seen.status !== 429 && seen.status < 500) return last
      }
      return last
    },
  }
}
