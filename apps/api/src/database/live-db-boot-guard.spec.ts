import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_LIVE_DB_CONFIRM_ENV, decideLiveDbBoot } from './live-db-boot-guard'

// Backlog 247: the decision is pure, so every branch is pinned here without a database.
describe('decideLiveDbBoot', () => {
  const refuses = (decision: ReturnType<typeof decideLiveDbBoot>): string => {
    if (decision === 'ok') throw new Error('expected a refusal, got ok')
    return decision.refuse
  }

  it('refuses the live database outside production and says how to proceed', () => {
    const message = refuses(
      decideLiveDbBoot({
        currentDatabase: 'crm_db',
        nodeEnv: 'development',
        confirmEnv: undefined,
      }),
    )
    expect(message).toContain("'crm_db'")
    expect(message).toContain('NODE_ENV=development')
    // CR-M-2: the named command must deliver the inline variables; turbo (root `pnpm dev`) drops them.
    expect(message).toContain(
      "Point DATABASE_URL, inline, at a scratch database (for example crm_scratch_<name>) and start with 'pnpm --filter @crm/api dev': root 'pnpm dev' goes through turbo, which drops inline variables. ",
    )
    expect(message).toContain(
      `To serve the live database on purpose for this run, type ${API_LIVE_DB_CONFIRM_ENV}=crm_db inline`,
    )
    expect(message).toContain('CRM_ALLOW_LIVE_DB_DEV=crm_db')
  })

  it('allows the live database in production', () => {
    expect(
      decideLiveDbBoot({ currentDatabase: 'crm_db', nodeEnv: 'production', confirmEnv: undefined }),
    ).toBe('ok')
  })

  it('allows the live database when the hatch names it exactly', () => {
    expect(
      decideLiveDbBoot({ currentDatabase: 'crm_db', nodeEnv: 'development', confirmEnv: 'crm_db' }),
    ).toBe('ok')
  })

  it('allows the CI database', () => {
    expect(
      decideLiveDbBoot({ currentDatabase: 'crm_ci', nodeEnv: 'test', confirmEnv: undefined }),
    ).toBe('ok')
  })

  it.each(['1', 'true', 'CRM_DB', ' crm_db', 'crm_db ', ''])(
    'refuses when the hatch holds %j instead of exactly crm_db',
    (confirmEnv) => {
      expect(
        refuses(
          decideLiveDbBoot({ currentDatabase: 'crm_db', nodeEnv: 'development', confirmEnv }),
        ),
      ).toContain('REFUSED')
    },
  )

  it('refuses the live database when NODE_ENV is unset', () => {
    const message = refuses(
      decideLiveDbBoot({ currentDatabase: 'crm_db', nodeEnv: undefined, confirmEnv: undefined }),
    )
    expect(message).toContain('NODE_ENV=<unset>')
  })
})

describe('SHELL_API_LIVE_DB_CONFIRM', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('is captured at import, so a value written into process.env later (apps/api/.env via ConfigModule) is not seen', async () => {
    vi.stubEnv(API_LIVE_DB_CONFIRM_ENV, 'from_shell')
    vi.resetModules()
    const mod = await import('./live-db-boot-guard')
    vi.stubEnv(API_LIVE_DB_CONFIRM_ENV, 'from_dotenv')
    expect(mod.SHELL_API_LIVE_DB_CONFIRM).toBe('from_shell')
  })
})
