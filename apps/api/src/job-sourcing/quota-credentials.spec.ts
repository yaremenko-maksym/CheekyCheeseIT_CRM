import { describe, expect, it } from 'vitest'
import {
  hasKeyedCredential,
  keyProvisioned,
  QUOTA_PROVIDER_COMPANION_ENV_KEY,
  QUOTA_PROVIDER_ENV_KEY,
  readQuotaCredential,
  type QuotaEnvKey,
} from './quota-credentials'

/**
 * r5 Task 3.5a AC8. The env reader is a recording function, so "nothing reads CLOUDFLARE_*" is
 * asserted by what was actually asked for, not by searching the source text.
 */
function recordingEnv(values: Record<string, string | undefined>) {
  const asked: string[] = []
  const read = (key: QuotaEnvKey) => {
    asked.push(key)
    return values[key]
  }
  return { read, asked }
}

const CLOUDFLARE = { CLOUDFLARE_ACCOUNT_ID: 'cf-account', CLOUDFLARE_AI_TOKEN: 'cf-token' }

describe('readQuotaCredential', () => {
  it('maps each keyed provider to its own env key', () => {
    expect(QUOTA_PROVIDER_ENV_KEY).toEqual({
      jooble: 'JOOBLE_API_KEY',
      jsearch: 'RAPIDAPI_KEY',
      theirstack: 'THEIRSTACK_API_KEY',
      reed: 'REED_API_KEY',
      web3career: 'WEB3CAREER_API_TOKEN',
      findwork: 'FINDWORK_API_TOKEN',
      adzuna: 'ADZUNA_APP_KEY',
      careerjet: 'CAREERJET_AFFID',
    })
    expect(QUOTA_PROVIDER_COMPANION_ENV_KEY).toEqual({
      adzuna: 'ADZUNA_APP_ID',
      careerjet: 'CAREERJET_USER_IP',
    })
  })

  /**
   * SPEC-L-1 — THE BLIND SPOT OF THE ASSERTION BELOW, stated beside it rather than left for a
   * reader to discover. What is proven here is that `readQuotaCredential` RETURNS the key in its
   * `secrets` list. What is NOT proven, and cannot be from this seam, is that the key reaches
   * `CollectionContext.secrets` and so the redactor: nothing in the repository constructs a
   * `CollectionContext` yet, so there is no context builder to assert against and no end-to-end
   * path from this return value to a redacted report. The AC ("a configured key appears in
   * `secrets`") is met on the reader's contract only.
   *
   * Consequence to carry forward: a caller that takes `apiKey` and ignores `secrets` would pass
   * every test in this file and leak the key into reports.
   *
   * OWNER, corrected (R2-SPEC-M-1): the step that CONSTRUCTS the context, which is plan Task 2.5 —
   * not the adapter task, whose own text names `secrets` only as a port and therefore never held
   * this item. Tracked as BACKLOG-followups 308, "The account meter's spend record depends on six
   * things no code does yet", in the bullet beginning "Nothing proves a quota key reaches the
   * redaction list". An earlier edition of this comment named the adapter task, which was a
   * deferral to a destination that did not contain the item — the habit that prevents it is to open
   * the destination and find the item there before committing a sentence that says "tracked as".
   */
  it.each([
    ['jooble', 'JOOBLE_API_KEY'],
    ['jsearch', 'RAPIDAPI_KEY'],
    ['theirstack', 'THEIRSTACK_API_KEY'],
    ['reed', 'REED_API_KEY'],
    ['web3career', 'WEB3CAREER_API_TOKEN'],
    ['findwork', 'FINDWORK_API_TOKEN'],
  ] as const)(
    '%s configured: the key is returned AND registered as a secret',
    (provider, envKey) => {
      const env = recordingEnv({ ...CLOUDFLARE, [envKey]: `secret-for-${provider}` })
      expect(readQuotaCredential(provider, env.read)).toEqual({
        configured: true,
        apiKey: `secret-for-${provider}`,
        secrets: [`secret-for-${provider}`],
      })
      expect(env.asked).toEqual([envKey])
    },
  )

  it.each(['jooble', 'jsearch', 'theirstack', 'reed', 'web3career', 'findwork'] as const)(
    '%s unconfigured (absent) even with Cloudflare credentials present: nothing borrowed',
    (provider) => {
      const env = recordingEnv({ ...CLOUDFLARE })
      expect(readQuotaCredential(provider, env.read)).toEqual({
        configured: false,
        apiKey: null,
        secrets: [],
      })
      expect(env.asked.some((k) => k.startsWith('CLOUDFLARE'))).toBe(false)
      expect(env.asked).toHaveLength(1)
    },
  )

  it('an empty string that reached the reader is still unconfigured, never an empty secret', () => {
    const env = recordingEnv({ REED_API_KEY: '' })
    expect(readQuotaCredential('reed', env.read)).toEqual({
      configured: false,
      apiKey: null,
      secrets: [],
    })
  })
})

describe('a provider with a companion value (Adzuna app_id, Careerjet user_ip)', () => {
  it.each([
    ['adzuna', 'ADZUNA_APP_KEY', 'ADZUNA_APP_ID'],
    ['careerjet', 'CAREERJET_AFFID', 'CAREERJET_USER_IP'],
  ] as const)('%s: both set is configured, and BOTH are secrets', (provider, key, companion) => {
    const env = recordingEnv({ ...CLOUDFLARE, [key]: 'the-key', [companion]: 'the-companion' })
    expect(readQuotaCredential(provider, env.read)).toEqual({
      configured: true,
      apiKey: 'the-key',
      secrets: ['the-key', 'the-companion'],
      companion: 'the-companion',
    })
    expect(env.asked).toEqual([key, companion])
  })

  it.each([
    ['only the key', { ADZUNA_APP_KEY: 'k' }, null],
    ['only the companion', { ADZUNA_APP_ID: 'id' }, 'id'],
    ['an empty companion', { ADZUNA_APP_KEY: 'k', ADZUNA_APP_ID: '' }, null],
    ['an empty key', { ADZUNA_APP_KEY: '', ADZUNA_APP_ID: 'id' }, 'id'],
    ['neither', {}, null],
  ] as const)('%s: unconfigured, nothing registered', (_label, values, companion) => {
    expect(readQuotaCredential('adzuna', recordingEnv(values).read)).toEqual({
      configured: false,
      apiKey: null,
      secrets: [],
      companion,
    })
  })

  it('a provider without a companion never reads one and carries no companion field', () => {
    const env = recordingEnv({ REED_API_KEY: 'k', ADZUNA_APP_ID: 'id' })
    expect(readQuotaCredential('reed', env.read)).not.toHaveProperty('companion')
    expect(env.asked).toEqual(['REED_API_KEY'])
  })

  it('keyProvisioned needs both values', () => {
    const env = (values: Record<string, string>) => (k: QuotaEnvKey) => values[k]
    expect(keyProvisioned('ADZUNA_API', env({ ADZUNA_APP_KEY: 'k', ADZUNA_APP_ID: 'id' }))).toBe(
      true,
    )
    expect(keyProvisioned('ADZUNA_API', env({ ADZUNA_APP_KEY: 'k' }))).toBe(false)
    expect(keyProvisioned('CAREERJET_API', env({ CAREERJET_AFFID: 'k' }))).toBe(false)
    expect(
      keyProvisioned(
        'CAREERJET_API',
        env({ CAREERJET_AFFID: 'k', CAREERJET_USER_IP: '192.0.2.1' }),
      ),
    ).toBe(true)
  })
})

describe('hasKeyedCredential / keyProvisioned (task key-sources-smoke)', () => {
  it.each([
    ['JOOBLE_API', true],
    ['ADZUNA_API', true],
    ['CAREERJET_API', true],
    ['JSEARCH_API', true],
    ['THEIRSTACK_API', true],
    ['REED_API', true],
    ['WEB3CAREER_API', true],
    ['FINDWORK_API', true],
    // A type without a quota provider (WTTJ has no adapter yet) has no key to provision.
    ['WTTJ_HTML', false],
    ['REMOTEOK_API', false],
  ] as const)('%s has a keyed credential: %s', (type, keyed) => {
    expect(hasKeyedCredential(type)).toBe(keyed)
  })

  it('a keyed type is provisioned only when its own key is set and not empty', () => {
    const only = (key: QuotaEnvKey, value: string) => (k: QuotaEnvKey) =>
      k === key ? value : undefined
    expect(keyProvisioned('JSEARCH_API', only('RAPIDAPI_KEY', 'k'))).toBe(true)
    expect(keyProvisioned('JSEARCH_API', only('RAPIDAPI_KEY', ''))).toBe(false)
    expect(keyProvisioned('JOOBLE_API', only('RAPIDAPI_KEY', 'k'))).toBe(false)
    // Each type reads its OWN key: the type-to-provider map is what routes it there.
    expect(keyProvisioned('WEB3CAREER_API', only('WEB3CAREER_API_TOKEN', 'k'))).toBe(true)
    expect(keyProvisioned('WEB3CAREER_API', only('FINDWORK_API_TOKEN', 'k'))).toBe(false)
    expect(keyProvisioned('FINDWORK_API', only('FINDWORK_API_TOKEN', 'k'))).toBe(true)
    expect(keyProvisioned('FINDWORK_API', only('WEB3CAREER_API_TOKEN', 'k'))).toBe(false)
  })

  it('a keyless type is never provisioned, whatever the env holds', () => {
    expect(keyProvisioned('WTTJ_HTML', () => 'k')).toBe(false)
    expect(keyProvisioned('REMOTEOK_API', () => 'k')).toBe(false)
  })
})
