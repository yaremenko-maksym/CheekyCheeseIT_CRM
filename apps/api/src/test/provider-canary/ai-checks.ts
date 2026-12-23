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
import { failed, ok, type CheckResult, type FailureClass } from './canary-result'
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

/** One attempt holds up to 3 production calls (above, and OpenRouter's below) of 60 s each. */
const MULTI_CALL_TIMEOUT_MS = 200_000

/** Cloudflare Workers AI, through the API's resume extraction (its model chain and parser). */
export function cloudflareCheck(): CanaryCheck {
  return {
    id: 'cloudflare-ai',
    secrets: CLOUDFLARE_SECRETS,
    timeoutMs: MULTI_CALL_TIMEOUT_MS,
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
 * The free model the canary may use: production's selector over the listed catalog, restricted to
 * `:free` ids and a zero prompt price. Fails closed: no free model means no request at all.
 */
export function pickFreeModel(catalog: readonly OpenRouterModel[]): string | null {
  const free = catalog.filter((m) => m.id.endsWith(':free'))
  const chosen = selectModel(free, {
    maxPromptPriceUsdPerMTok: 0,
    minContextTokens: EXTRACTION_MODEL_GUARDRAILS.minContextTokens,
    preferredModelIds: [],
  })
  return chosen !== null && chosen.id.endsWith(':free') ? chosen.id : null
}

/**
 * OpenRouter, through the API's production extraction client and the production extraction prompt
 * and reply schema, on a free model only. One catalog read and up to two chat calls an attempt (the
 * client asks again once when the reply does not fit the schema).
 */
export function openRouterCheck(deps: { fetchImpl?: FetchLike } = {}): CanaryCheck {
  return {
    id: 'openrouter',
    secrets: OPENROUTER_SECRETS,
    timeoutMs: MULTI_CALL_TIMEOUT_MS,
    async run(env: CanaryEnv): Promise<CheckResult> {
      const apiKey = env['OPENROUTER_API_KEY']
      const catalog = await fetchOpenRouterCatalog({
        ...(apiKey !== undefined && { apiKey }),
        ...(deps.fetchImpl !== undefined && { fetchImpl: deps.fetchImpl }),
      })
      if (!catalog.ok) {
        return failed(
          catalog.code === 'RATE_LIMITED'
            ? 'rate_limited'
            : catalog.code === 'TIMEOUT'
              ? 'timeout'
              : 'provider_error',
        )
      }
      const modelId = pickFreeModel(catalog.models)
      if (modelId === null) return failed('empty')
      const client = new InferenceClient(
        buildInferenceConfig({
          OPENROUTER_API_KEY: apiKey,
          INFERENCE_EXTRACTION_PROVIDER: 'openrouter',
        }),
        { resolveOpenRouterModelId: () => modelId, ...deps },
      )
      const gate = assertModelAllowed('yes', { onUnspecified: 'block' })
      if (gate === 'BLOCKED_AI_INPUT_NO' || gate === 'BLOCKED_AI_INPUT_UNSPECIFIED') {
        return failed('unexpected')
      }
      const prompt = buildExtractionPrompt(gate, SYNTHETIC_VACANCY)
      const res = await client.extraction.extract({
        input: prompt.user,
        instruction: prompt.system,
        schema: modelReplySchema,
      })
      if (!res.ok) return failed(classOfInferenceCode(res.code))
      return ok(1)
    },
  }
}
