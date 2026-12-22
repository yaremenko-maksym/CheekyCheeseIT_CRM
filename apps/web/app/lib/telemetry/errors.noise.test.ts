import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handlePreloadError } from '../preload-error'
import { reportClientError } from './errors'
import { sendErrorImmediate } from './transport'

vi.mock('./config', () => ({
  isTelemetryEnabled: vi.fn(() => true),
  currentAppVersion: vi.fn(() => undefined),
}))
vi.mock('./transport', () => ({ sendErrorImmediate: vi.fn() }))

// Telemetry #54, verbatim.
const WALLET_STACK = [
  'i: Failed to connect to MetaMask',
  '    at Object.connect (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:7:84292)',
].join('\n')

const sent = () => vi.mocked(sendErrorImmediate).mock.calls.length

beforeEach(() => vi.mocked(sendErrorImmediate).mockClear())

describe('extension errors', () => {
  it('drops an error whose frames are all extension code (#54)', () => {
    reportClientError('Unhandled rejection: Failed to connect to MetaMask', { stack: WALLET_STACK })
    expect(sent()).toBe(0)
  })

  it('drops the Firefox form (name@url frames)', () => {
    reportClientError('ext boom (firefox)', {
      stack: 'connect@moz-extension://abc/inpage.js:7:84292\nrun@moz-extension://abc/inpage.js:1:2',
    })
    expect(sent()).toBe(0)
  })

  it('still reports an application error', () => {
    reportClientError("Cannot read properties of undefined (reading 'x')", {
      stack:
        'TypeError: boom\n    at render (https://app.cheekycheese.tech/assets/index-abc.js:1:100)',
    })
    expect(sent()).toBe(1)
  })

  it('still reports an error with an app frame among extension frames', () => {
    reportClientError('mixed stack', {
      stack: [
        'Error: mixed stack',
        '    at hook (chrome-extension://abc/inpage.js:7:1)',
        '    at onClick (https://app.cheekycheese.tech/assets/Strip-abc.js:1:5)',
      ].join('\n'),
    })
    expect(sent()).toBe(1)
  })

  it('still reports an error without a stack', () => {
    reportClientError('no stack at all')
    expect(sent()).toBe(1)
  })
})

describe('stale-chunk reload noise', () => {
  const NOW = 2_000_000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    handlePreloadError({
      getStorage: () => ({ getItem: () => null, setItem: () => undefined }),
      now: () => NOW,
      reload: () => undefined,
    })
  })
  afterEach(() => vi.useRealTimers())

  it.each([
    'Failed to fetch dynamically imported module: https://app.cheekycheese.tech/assets/team-old.js',
    'Unhandled rejection: error loading dynamically imported module: https://x/assets/a.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/team-old.css',
  ])('drops "%s" while the reload is in flight', (message) => {
    reportClientError(message)
    expect(sent()).toBe(0)
  })

  it('still reports an application error while the reload is in flight', () => {
    reportClientError("Cannot read properties of undefined (reading 'component')")
    expect(sent()).toBe(1)
  })

  it('reports a chunk-load failure again once the reload window has passed', () => {
    vi.setSystemTime(NOW + 60_000)
    reportClientError('Failed to fetch dynamically imported module: https://x/assets/late.js')
    expect(sent()).toBe(1)
  })
})
