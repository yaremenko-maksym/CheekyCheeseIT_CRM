// Bombadil spec for the nightly UI fuzz run (.github/workflows/bombadil-nightly.yml).
// Bombadil clicks and types at random. Every exported property must hold in every state it reaches.
import { always, eventually, now } from '@antithesishq/bombadil'
import { isAction } from '@antithesishq/bombadil/actions'
import { actions, extract, weighted } from '@antithesishq/bombadil/browser'
import {
  back,
  clicks,
  forward,
  inputs,
  reload,
  scroll,
} from '@antithesishq/bombadil/browser/defaults/actions'

export {
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties'

// The stand has no AI key, so these two answer 503 by design (JOB_QUEUE_PARSE_UNAVAILABLE).
const needsAiKey = /\/job-queue\/manual\/(parse|pick)$/

const serverErrors = extract((s) => {
  const perf = s.window.performance
  // The default buffer of 250 entries fills in seconds and then drops later requests.
  perf.setResourceTimingBufferSize(20000)
  return (perf.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((e) => e.responseStatus >= 500)
    .filter((e) => !(e.responseStatus === 503 && needsAiKey.test(e.name)))
    .map((e) => `${e.responseStatus} ${e.name}`)
})
const text = extract((s) => (s.document.body?.innerText ?? '').trim())
const path = extract((s) => s.window.location.pathname)
const documentStart = extract((s) => s.window.performance.timeOrigin)
// The web app logs every failed request as ['[api]', method, url, '→', status, …]. Random input earns
// these refusals, and the form shows them to the user. 5xx and timeouts still count.
const refusedInput = [400, 409, 422, 429]
const isExpectedRefusal = (args: unknown[]) =>
  args[0] === '[api]' &&
  (refusedInput.includes(Number(args[4])) ||
    (Number(args[4]) === 503 && needsAiKey.test(String(args[2]))))
const consoleErrors = extract((s) =>
  s.console
    .filter((c) => c.level === 'error')
    .filter((c) => !isExpectedRefusal(c.args))
    .map((c) => JSON.stringify(c.args).slice(0, 300)),
)

export const noServerErrors = always(() => serverErrors.current.length === 0)
// A reload starts the wait again: a chain of reloads is not a screen that stays blank.
export const neverStaysBlank = always(() => {
  const start = documentStart.current
  return now(() => text.current === '').implies(
    eventually(() => text.current !== '' || documentStart.current !== start).within(10, 'seconds'),
  )
})
export const noErrorScreen = always(
  () => !/Сталася непередбачена помилка|An unexpected error occurred/.test(text.current),
)
export const noBrokenValues = always(
  () => !/\bNaN\b|\[object Object\]|\bundefined\b|Invalid Date/.test(text.current),
)
export const staysLoggedIn = always(() => path.current !== '/login')
export const noConsoleErrors = always(() => consoleErrors.current.length === 0)

const sessionEnding = /вийти|вихід|log ?out|sign ?out|login-as|увійти як/i
const safeClicks = clicks.filter((a) => {
  if (!isAction(a, 'Click')) return true
  const f = a.Click.fingerprint
  return !sessionEnding.test([f.testId, f.id, f.accessibleName, f.textContent, f.href].join(' '))
})
const doubleClicks = safeClicks.map((a) =>
  isAction(a, 'Click')
    ? { DoubleClick: { fingerprint: a.Click.fingerprint, point: a.Click.point } }
    : a,
)
// Without it the run stops with "no actions available" while the app still loads.
const wait = actions(() => ['Wait'])

export const explore = weighted([
  [100, safeClicks],
  [25, doubleClicks],
  [80, inputs],
  [15, scroll],
  [6, back],
  [4, forward],
  [2, reload],
  [3, wait],
])
