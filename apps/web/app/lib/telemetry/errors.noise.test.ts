import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handlePreloadError, isStaleChunkReloadNoise } from '../preload-error'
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

  const EXT = '    at hook (chrome-extension://abc/inpage.js:7:1)'
  // [name, message, stack, dropped]
  it.each<[string, string, string, boolean]>([
    ['extension frames only', 'e1', `Error: e1\n${EXT}`, true],
    [
      'extension + https app frame',
      'e2',
      `Error: e2\n${EXT}\n    at f (https://app.example/a.js:1:2)`,
      false,
    ],
    [
      'extension + blob: frame',
      'e3',
      `Error: e3\n${EXT}\n    at f (blob:http://localhost/0b1c-uuid)`,
      false,
    ],
    [
      'extension + data: frame',
      'e3b',
      `Error: e3b\n${EXT}\n    at f (data:text/javascript;base64,AAAA:1:2)`,
      false,
    ],
    [
      'extension + async promise frames without a URL',
      'e4',
      `Error: e4\n${EXT}\n    at new Promise (<anonymous>)\n    at async Promise.all (index 0)`,
      true,
    ],
    [
      'Safari extension frame',
      'e5',
      'ClipperError@safari-web-extension:(//3284/commons.js:22:10)',
      true,
    ],
    ['Safari masked extension frame', 'e6', 'run@webkit-masked-url://hidden/:1:2', true],
    ['Firefox app frame', 'e7', 'f@https://app.example/a.js:1:2', false],
    [
      'message names an extension URL, app frame below',
      'Failed at chrome-extension://abc/x.js',
      'Error: Failed at chrome-extension://abc/x.js\n    at f (https://app.example/a.js:1:2)',
      false,
    ],
    [
      'message names an extension URL, only at <anonymous> below',
      'Failed again at chrome-extension://abc/x.js',
      'Error: Failed again at chrome-extension://abc/x.js\n    at <anonymous>',
      false,
    ],
    [
      'multi-line message that looks like extension frames, no real frame URL',
      'boom\n    at x (chrome-extension://abc/fake.js:1:1)',
      'Error: boom\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
    [
      'the same through the unhandled-rejection prefix',
      'Unhandled rejection: boom2\n    at x (chrome-extension://abc/fake.js:1:1)',
      'Error: boom2\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
    [
      'Firefox stack (no message header), message text inside an app frame',
      'index',
      'onAccountsChanged@https://app.example.com/assets/index-abc.js:10:5\nemit@moz-extension://id/inpage.js:3:4',
      false,
    ],
    [
      'Safari stack (no message header), message text inside an app frame',
      'https',
      'onAccountsChanged@https://app.example.com/a.js:10:5\nemit@safari-web-extension:(//id/inpage.js:3:4)',
      false,
    ],
    [
      'Firefox stack, message is the full app script URL',
      'https://app.example.com/assets/index-abc.js',
      'onAccountsChanged@https://app.example.com/assets/index-abc.js:10:5\nemit@moz-extension://id/inpage.js:3:4',
      false,
    ],
    [
      'message absent from a headerless stack and longer than its first frame',
      'a message that is much longer than the single frame line of this stack',
      'f@moz-extension://id/inpage.js:1:2',
      true,
    ],
    [
      'a non-frame line that names an https URL is not a frame',
      'some other message',
      'Error: see https://docs.example.com/x\n    at hook (chrome-extension://abc/i.js:1:1)',
      true,
    ],
    [
      'a stack whose header is the message alone (empty error name)',
      'boom4\n    at x (chrome-extension://abc/fake.js:1:1)',
      'boom4\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
    [
      'a scheme that only ends with an extension scheme is not an extension',
      'anchor end',
      'Error: anchor end\n    at hook (x-chrome-extension://abc/i.js:1:1)',
      false,
    ],
    [
      'a scheme that only starts with an extension scheme is not an extension',
      'anchor start',
      'Error: anchor start\n    at hook (chrome-extension2://abc/i.js:1:1)',
      false,
    ],
    [
      'an anonymous V8 frame without parentheses is read for its scheme',
      'bare frame',
      'Error: bare frame\n    at chrome-extension://abc/inpage.js:7:1',
      true,
    ],
    [
      'CR-M-6: a message that starts with a newline and imitates a frame',
      '\n    at x (chrome-extension://abc/fake.js:1:1)',
      'Error: \n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
    [
      'CR-M-6: a hyphenated error name with a multi-line message',
      'boom6\n    at x (chrome-extension://abc/fake.js:1:1)',
      'Foo-Error: boom6\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
    [
      'accepted cost: an extension error with a multi-line message is reported',
      'Failed to connect\nsecond line of the message',
      'Error: Failed to connect\nsecond line of the message\n    at connect (chrome-extension://abc/inpage.js:1:1)',
      false,
    ],
    [
      'a newline after character 500 of the message still counts as multi-line',
      `${'a'.repeat(500)}\n    at x (chrome-extension://abc/fake.js:1:1)`,
      `Error: ${'a'.repeat(500)}\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>`,
      false,
    ],
    [
      'leading whitespace in the message before the rejection prefix',
      '  Unhandled rejection: boom3\n    at x (chrome-extension://abc/fake.js:1:1)',
      'Error: boom3\n    at x (chrome-extension://abc/fake.js:1:1)\n    at <anonymous>',
      false,
    ],
  ])('%s', (_name, message, stack, dropped) => {
    reportClientError(message, { stack })
    expect(sent()).toBe(dropped ? 0 : 1)
  })
})

describe('a chunk failure after a fresh page load', () => {
  it('is reported when the throttle blocks the reload: the pending window is per page load', async () => {
    vi.resetModules()
    const { handlePreloadError: handle } = await import('../preload-error')
    const { reportClientError: report } = await import('./errors')
    const { sendErrorImmediate: send } = await import('./transport')
    const NOW = 3_000_000
    const reload = vi.fn()
    handle({
      getStorage: () => ({
        getItem: (k) => (k === 'vite-preload-reload-ts' ? String(NOW - 1000) : '1'),
        setItem: () => undefined,
      }),
      now: () => NOW,
      reload,
    })
    expect(reload).not.toHaveBeenCalled()
    report('Failed to fetch dynamically imported module: https://x/assets/still-broken.js')
    expect(vi.mocked(send)).toHaveBeenCalledTimes(1)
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

  it('the 10 s window is exclusive at its end', () => {
    const msg = 'Importing a module script failed.'
    expect(isStaleChunkReloadNoise(msg, NOW + 10_000 - 1)).toBe(true)
    expect(isStaleChunkReloadNoise(msg, NOW + 10_000)).toBe(false)
  })

  it('still reports an application error while the reload is in flight', () => {
    reportClientError("Cannot read properties of undefined (reading 'component')")
    expect(sent()).toBe(1)
  })

  it('still reports an application error that only quotes a chunk-load message in the middle', () => {
    reportClientError('Report export failed: Importing a module script failed.')
    expect(sent()).toBe(1)
  })

  it('reports a chunk-load failure again once the reload window has passed', () => {
    vi.setSystemTime(NOW + 60_000)
    reportClientError('Failed to fetch dynamically imported module: https://x/assets/late.js')
    expect(sent()).toBe(1)
  })
})
