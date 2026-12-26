import { describe, expect, it } from 'vitest'
import { isPromoted, MANAGED_LIST_TARGET } from './managed-models'
import {
  applyProbeDay,
  classifyModelStatus,
  effectiveContext,
  nextBusy,
  nextProbation,
  pickListedModels,
  pickLiveModels,
  restNonAlive,
  withheldPromotions,
  type ModelFacts,
} from './model-picks'
import {
  BUSY_DEAD_DAYS,
  PROMOTION_STREAK,
  type BusyDeadEntry,
  type BusyEntry,
  type ProbationEntry,
} from './state'

const DAY1 = '2026-11-01'
const DAY2 = '2026-11-02'
const DAY3 = '2026-11-03'

describe('withheldPromotions (CR-M-1)', () => {
  const full = (model: string): ProbationEntry => ({
    provider: 'gemini',
    model,
    aliveStreak: PROMOTION_STREAK,
    lastProbeDay: DAY3,
  })

  it('leaves a promotion one alive day short, keeping the probe day stamped', () => {
    expect(withheldPromotions([full('a'), full('b')], new Set(['b']))).toEqual([
      full('a'),
      { ...full('b'), aliveStreak: PROMOTION_STREAK - 1 },
    ])
  })

  it('lets a same-day re-run earn nothing, and the next day fill the streak again', () => {
    const [held] = withheldPromotions([full('a')], new Set(['a']))
    expect(nextProbation(held, 'a', 'alive', DAY3).aliveStreak).toBe(PROMOTION_STREAK - 1)
    expect(nextProbation(held, 'a', 'alive', '2026-11-04').aliveStreak).toBe(PROMOTION_STREAK)
  })
})

const probation = (model: string, aliveStreak: number, lastProbeDay = DAY1): ProbationEntry => ({
  provider: 'gemini',
  model,
  aliveStreak,
  lastProbeDay,
})
const busy = (model: string, busyDays: number, lastProbeDay = DAY1): BusyEntry => ({
  provider: 'gemini',
  model,
  busyDays,
  lastProbeDay,
})
const held = (model: string, day = DAY1): BusyDeadEntry => ({ provider: 'gemini', model, day })

describe('classifyModelStatus', () => {
  it.each([
    [200, 'alive'],
    [201, 'alive'],
    [299, 'alive'],
    [404, 'dead'],
    [429, 'transient'],
    [503, 'transient'],
    [undefined, 'unknown'],
    [199, 'unknown'],
    [300, 'unknown'],
    [400, 'unknown'],
    [500, 'unknown'],
    [502, 'unknown'],
  ])('reads status %s as %s', (status, verdict) => {
    expect(classifyModelStatus(status)).toBe(verdict)
  })
})

describe('effectiveContext: a reported context is capped to the route window', () => {
  it('never widens the route', () => {
    expect(effectiveContext(2_000_000, 32_000)).toBe(32_000)
  })
  it('keeps a smaller reported number', () => {
    expect(effectiveContext(8_000, 32_000)).toBe(8_000)
  })
})

describe('nextProbation: the streak', () => {
  it('starts a new record at one on an alive day', () => {
    expect(nextProbation(undefined, 'm', 'alive', DAY1)).toEqual(probation('m', 1, DAY1))
  })
  it('counts a later alive day', () => {
    expect(nextProbation(probation('m', 1, DAY1), 'm', 'alive', DAY2)).toEqual(
      probation('m', 2, DAY2),
    )
  })
  it('counts two probes on one day once', () => {
    const record = probation('m', 2, DAY2)
    expect(nextProbation(record, 'm', 'alive', DAY2)).toBe(record)
  })
  it('earns nothing on a day earlier than the record (a clock gone back)', () => {
    const record = probation('m', 2, DAY3)
    expect(nextProbation(record, 'm', 'alive', DAY1)).toBe(record)
  })
  it('never counts above the promotion streak', () => {
    expect(nextProbation(probation('m', PROMOTION_STREAK, DAY1), 'm', 'alive', DAY2)).toEqual(
      probation('m', PROMOTION_STREAK, DAY2),
    )
  })
  it.each(['transient', 'unknown'] as const)('resets the streak on %s', (verdict) => {
    expect(nextProbation(probation('m', 2, DAY1), 'm', verdict, DAY2)).toEqual(
      probation('m', 0, DAY2),
    )
  })
  it('starts at zero when the first probe is not alive', () => {
    expect(nextProbation(undefined, 'm', 'unknown', DAY1)).toEqual(probation('m', 0, DAY1))
  })
})

describe('nextBusy: consecutive 429 days', () => {
  it('starts at one', () => {
    expect(nextBusy(undefined, 'm', true, DAY1)).toEqual(busy('m', 1, DAY1))
  })
  it('counts a later busy day', () => {
    expect(nextBusy(busy('m', 1, DAY1), 'm', true, DAY2)).toEqual(busy('m', 2, DAY2))
  })
  it('counts one day once', () => {
    const record = busy('m', 1, DAY2)
    expect(nextBusy(record, 'm', true, DAY2)).toBe(record)
  })
  it('earns nothing on an earlier day', () => {
    const record = busy('m', 1, DAY3)
    expect(nextBusy(record, 'm', true, DAY1)).toBe(record)
  })
  it('never counts above the limit', () => {
    expect(nextBusy(busy('m', BUSY_DEAD_DAYS, DAY1), 'm', true, DAY2)).toEqual(
      busy('m', BUSY_DEAD_DAYS, DAY2),
    )
  })
  it('ends the run on any other answer', () => {
    expect(nextBusy(busy('m', 2, DAY1), 'm', false, DAY2)).toBeUndefined()
  })
})

describe('applyProbeDay', () => {
  const base = { pinned: ['pinned'], probation: [], busy: [], held: [], today: DAY2 }

  it('promotes on the third alive day and only on that transition', () => {
    const first = applyProbeDay({
      ...base,
      answers: [{ model: 'new', verdict: 'alive', busy429: false }],
      probation: [probation('new', PROMOTION_STREAK - 1, DAY1)],
    })
    expect(first.probation).toEqual([probation('new', PROMOTION_STREAK, DAY2)])
    expect(first.promotedNow).toEqual(new Set(['new']))

    const again = applyProbeDay({
      ...base,
      today: DAY3,
      answers: [{ model: 'new', verdict: 'alive', busy429: false }],
      probation: first.probation,
    })
    expect(again.promotedNow).toEqual(new Set())
    expect(again.probation).toEqual([probation('new', PROMOTION_STREAK, DAY3)])
  })

  it('does not promote below the streak', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'new', verdict: 'alive', busy429: false }],
    })
    expect(r.promotedNow.size).toBe(0)
    expect(r.probation).toEqual([probation('new', 1, DAY2)])
  })

  it('reads a state with no records as empty ones', () => {
    const r = applyProbeDay({
      ...base,
      answers: [],
      probation: undefined,
      busy: undefined,
      held: undefined,
    })
    expect(r.probation).toEqual([])
    expect(r.busy).toEqual([])
    expect(r.held).toEqual([])
  })

  it("counts a busy day on the model's own record, not on the first one", () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'b', verdict: 'transient', busy429: true }],
      busy: [busy('a', BUSY_DEAD_DAYS - 1), busy('b', 1)],
    })
    expect(r.busy).toEqual([busy('a', BUSY_DEAD_DAYS - 1), busy('b', 2, DAY2)])
    expect(r.verdicts.get('b')).toBe('transient')
  })

  it("counts an alive day on the model's own record, not on the first one", () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'b', verdict: 'alive', busy429: false }],
      probation: [probation('a', PROMOTION_STREAK - 1), probation('b', 0)],
    })
    expect(r.probation).toEqual([probation('a', PROMOTION_STREAK - 1), probation('b', 1, DAY2)])
    expect(r.promotedNow.size).toBe(0)
  })

  it('keeps no probation record for a pinned model', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'pinned', verdict: 'alive', busy429: false }],
    })
    expect(r.probation).toEqual([])
    expect(r.promotedNow.size).toBe(0)
    expect(r.verdicts.get('pinned')).toBe('alive')
  })

  it('drops both records of a dead model and keeps the other models', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'gone', verdict: 'dead', busy429: false }],
      probation: [probation('gone', 2), probation('other', 1)],
      busy: [busy('gone', 1), busy('other', 1)],
    })
    expect(r.probation).toEqual([probation('other', 1)])
    expect(r.busy).toEqual([busy('other', 1)])
    expect(r.verdicts.get('gone')).toBe('dead')
  })

  it('records a busy day and resets the streak on a transient verdict', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'transient', busy429: true }],
      probation: [probation('m', 2)],
    })
    expect(r.busy).toEqual([busy('m', 1, DAY2)])
    expect(r.probation).toEqual([probation('m', 0, DAY2)])
    expect(r.verdicts.get('m')).toBe('transient')
  })

  it('turns the third busy day into a dead verdict, stamps it and drops the records', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'transient', busy429: true }],
      probation: [probation('m', 2)],
      busy: [busy('m', BUSY_DEAD_DAYS - 1)],
    })
    expect(r.verdicts.get('m')).toBe('dead')
    expect(r.busy).toEqual([])
    expect(r.probation).toEqual([])
    expect(r.held).toEqual([held('m', DAY2)])
  })

  it('a 404 dead verdict is not a busy-dead one: no stamp', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'dead', busy429: false }],
    })
    expect(r.held).toEqual([])
  })

  it('a held model that answers alive comes back on probation at streak 0, below the rest', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'alive', busy429: false }],
      probation: [probation('other', 1)],
      held: [held('m'), held('still')],
    })
    expect(r.verdicts.get('m')).toBe('alive')
    expect(r.held).toEqual([held('still')])
    expect(r.probation).toEqual([probation('other', 1), probation('m', 0, DAY2)])
    expect(r.promotedNow.size).toBe(0)
  })

  it('a held pinned model that answers alive keeps a zero streak until its next probe day', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'pinned', verdict: 'alive', busy429: false }],
      held: [held('pinned')],
    })
    expect(r.verdicts.get('pinned')).toBe('alive')
    expect(r.held).toEqual([])
    expect(r.probation).toEqual([probation('pinned', 0, DAY2)])
    const next = applyProbeDay({
      ...base,
      answers: [{ model: 'pinned', verdict: 'alive', busy429: false }],
      probation: r.probation,
    })
    expect(next.probation).toEqual([])
  })

  it.each<[string, 'transient' | 'unknown' | 'dead', boolean]>([
    ['a busy 429', 'transient', true],
    ['a 503', 'transient', false],
    ['an unknown answer', 'unknown', false],
    ['a 404', 'dead', false],
  ])('a held model that answers %s stays held, restamped today', (_label, verdict, busy429) => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict, busy429 }],
      held: [held('m'), held('other')],
    })
    expect(r.verdicts.get('m')).toBe('dead')
    expect(r.held).toEqual([held('other'), held('m', DAY2)])
    expect(r.busy).toEqual([])
    expect(r.probation).toEqual([])
  })

  it('a verdict on one model leaves another model answering the same day untouched', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'alive', busy429: false }],
      held: [held('other')],
    })
    expect(r.held).toEqual([held('other')])
    expect(r.probation).toEqual([probation('m', 1, DAY2)])
  })

  it('a held model recovering over a stale record keeps one record, at streak 0', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'alive', busy429: false }],
      probation: [probation('m', 2), probation('other', 1)],
      held: [held('m')],
    })
    expect(r.probation).toEqual([probation('other', 1), probation('m', 0, DAY2)])
  })

  it('keeps the stamp of a held model with no probe today', () => {
    const r = applyProbeDay({ ...base, answers: [], held: [held('m')] })
    expect(r.held).toEqual([held('m')])
    expect(r.verdicts.size).toBe(0)
  })

  it('never reads a 503 as a busy day: 503 for three days is not dead', () => {
    const r = applyProbeDay({
      ...base,
      answers: [{ model: 'm', verdict: 'transient', busy429: false }],
      busy: [busy('m', BUSY_DEAD_DAYS - 1)],
    })
    expect(r.verdicts.get('m')).toBe('transient')
    expect(r.busy).toEqual([])
  })

  it('leaves a model with no probe today unchanged (a no-probe day)', () => {
    const records = [probation('idle', 2)]
    const busyRecords = [busy('idle', 2)]
    const r = applyProbeDay({ ...base, answers: [], probation: records, busy: busyRecords })
    expect(r.probation).toEqual(records)
    expect(r.busy).toEqual(busyRecords)
    expect(r.verdicts.size).toBe(0)
  })

  it('does not mutate the records it is given', () => {
    const records = [probation('m', 1)]
    const busyRecords = [busy('m', 1)]
    const heldRecords = [held('h')]
    applyProbeDay({
      ...base,
      answers: [
        { model: 'm', verdict: 'dead', busy429: false },
        { model: 'h', verdict: 'alive', busy429: false },
      ],
      probation: records,
      busy: busyRecords,
      held: heldRecords,
    })
    expect(records).toEqual([probation('m', 1)])
    expect(busyRecords).toEqual([busy('m', 1)])
    expect(heldRecords).toEqual([held('h')])
  })
})

describe('restNonAlive: the next-day retry', () => {
  const answer = (model: string, verdict: 'dead' | 'unknown') => ({
    model,
    verdict,
    busy429: false,
  })
  const rest = (list: string[], over: Partial<Parameters<typeof restNonAlive>[0]> = {}) =>
    restNonAlive({
      answers: [answer('gone', 'dead'), answer('odd', 'unknown'), answer('served', 'dead')],
      before: ['gone', 'odd', 'served'],
      list,
      held: [],
      probation: [],
      probationBefore: [],
      pinnedOnly: false,
      today: '2026-11-10',
      ...over,
    })

  it('only a dead entry that left the list falls due tomorrow and is marked as a retry', () => {
    expect(rest(['served'])).toEqual({
      held: [
        // Seven days before 2026-11-11.
        { provider: 'gemini', model: 'gone', day: '2026-11-04' },
        { provider: 'gemini', model: 'odd', day: '2026-11-10' },
      ],
      probation: [
        { provider: 'gemini', model: 'gone', aliveStreak: 0, lastProbeDay: '2026-11-10' },
      ],
    })
  })

  it.each([
    [0, '2026-11-10', 0],
    [1, '2026-11-04', 1],
  ])('a dead entry with a streak of %i before the run', (aliveStreak, day, retries) => {
    const r = rest(['served', 'odd'], {
      probationBefore: [
        { provider: 'gemini', model: 'gone', aliveStreak, lastProbeDay: '2026-11-09' },
      ],
    })
    expect(r.held).toEqual([{ provider: 'gemini', model: 'gone', day }])
    expect(r.probation).toHaveLength(retries)
  })

  it('from the pinned list only a dead answer holds a model', () => {
    const r = rest(['served'], { pinnedOnly: true })
    expect(r.held.map((h) => h.model)).toEqual(['gone'])
  })
})

describe('pickLiveModels (SR-H-1 order)', () => {
  const WINDOW = 16_000
  const pick = (
    args: Partial<Parameters<typeof pickLiveModels>[0]> & {
      facts?: ReadonlyMap<string, ModelFacts>
    },
  ) =>
    pickLiveModels({
      current: [],
      candidates: [],
      facts: new Map(),
      promotedNow: new Set(),
      minContext: WINDOW,
      ...args,
    })
  const alive = (context = 32_000): ModelFacts => ({ verdict: 'alive', context })

  it('puts a new alive candidate below every existing entry', () => {
    expect(
      pick({
        current: ['old-small', 'old-big'],
        candidates: ['new-huge'],
        facts: new Map([
          ['old-small', { verdict: 'transient', context: 16_000 }],
          ['old-big', alive()],
          ['new-huge', alive(1_000_000)],
        ]),
      }),
    ).toEqual(['old-small', 'old-big', 'new-huge'])
  })

  it('does not add a candidate with no facts at all', () => {
    expect(pick({ candidates: ['never-seen'] })).toEqual([])
  })

  it('removes a dead model', () => {
    expect(pick({ current: ['a', 'b'], facts: new Map([['a', { verdict: 'dead' }]]) })).toEqual([
      'b',
    ])
  })

  it('removes a model under the route window', () => {
    expect(
      pick({
        current: ['small', 'big'],
        facts: new Map([
          ['small', { context: WINDOW - 1 }],
          ['big', { context: WINDOW }],
        ]),
      }),
    ).toEqual(['big'])
  })

  it('keeps a current model the listing and probes said nothing about', () => {
    expect(pick({ current: ['silent'] })).toEqual(['silent'])
  })

  it('never adds an unprobed candidate', () => {
    expect(
      pick({ candidates: ['unprobed'], facts: new Map([['unprobed', { context: 32_000 }]]) }),
    ).toEqual([])
  })

  it('never adds a dead or too-small candidate', () => {
    expect(
      pick({
        candidates: ['dead', 'small'],
        facts: new Map<string, ModelFacts>([
          ['dead', { verdict: 'dead', context: 32_000 }],
          ['small', { verdict: 'alive', context: WINDOW - 1 }],
        ]),
      }),
    ).toEqual([])
  })

  it('does not add a candidate already in the list a second time', () => {
    expect(pick({ current: ['a'], candidates: ['a'], facts: new Map([['a', alive()]]) })).toEqual([
      'a',
    ])
  })

  it('orders candidates by status, then by context', () => {
    expect(
      pick({
        candidates: ['unknown-big', 'transient-big', 'alive-small', 'alive-big'],
        facts: new Map<string, ModelFacts>([
          ['unknown-big', { verdict: 'unknown', context: 900_000 }],
          ['transient-big', { verdict: 'transient', context: 900_000 }],
          ['alive-small', { verdict: 'alive', context: 20_000 }],
          ['alive-big', { verdict: 'alive', context: 40_000 }],
        ]),
      }),
    ).toEqual(['alive-big', 'alive-small', 'transient-big', 'unknown-big'])
  })

  it('sorts a candidate with no reported context last among equals', () => {
    expect(
      pick({
        candidates: ['none', 'some'],
        facts: new Map<string, ModelFacts>([
          ['none', { verdict: 'alive' }],
          ['some', { verdict: 'alive', context: 20_000 }],
        ]),
      }),
    ).toEqual(['some', 'none'])
    expect(
      pick({
        candidates: ['some', 'none'],
        facts: new Map<string, ModelFacts>([
          ['none', { verdict: 'alive' }],
          ['some', { verdict: 'alive', context: 20_000 }],
        ]),
      }),
    ).toEqual(['some', 'none'])
  })

  it('moves only a model promoted now above the older entries', () => {
    expect(
      pick({
        current: ['old', 'promoted', 'probation'],
        promotedNow: new Set(['promoted']),
      }),
    ).toEqual(['promoted', 'old', 'probation'])
  })

  it('caps the result at the list target', () => {
    const current = ['a', 'b', 'c', 'd', 'e', 'f']
    expect(pick({ current })).toEqual(current.slice(0, MANAGED_LIST_TARGET))
  })

  it('applies the cap after the promoted move, so a promoted entry past the cap survives', () => {
    const current = ['a', 'b', 'c', 'd', 'e', 'f']
    expect(pick({ current, promotedNow: new Set(['f']) })).toEqual(['f', 'a', 'b', 'c', 'd'])
  })

  it('does not reorder the list it is given', () => {
    const current = ['a', 'b']
    pick({ current, promotedNow: new Set(['b']) })
    expect(current).toEqual(['a', 'b'])
  })
})

describe('isPromoted (the reader rule)', () => {
  it('is true for a pinned model with no record', () => {
    expect(isPromoted('p', ['p'], [])).toBe(true)
  })
  it('is true for a record of a full streak', () => {
    expect(isPromoted('m', [], [probation('m', PROMOTION_STREAK)])).toBe(true)
  })
  it('is false for a record below the streak', () => {
    expect(isPromoted('m', [], [probation('m', PROMOTION_STREAK - 1)])).toBe(false)
  })
  it('is false for an entry absent from pinned with no record', () => {
    expect(isPromoted('m', ['p'], [probation('other', PROMOTION_STREAK)])).toBe(false)
  })
  it('is false for a state with no records', () => {
    expect(isPromoted('m', ['p'], undefined)).toBe(false)
  })
})

describe('pickListedModels (SR-H-1)', () => {
  const WINDOW = 32_000
  const pick = (args: Partial<Parameters<typeof pickListedModels>[0]>) =>
    pickListedModels({
      provider: 'groq',
      current: [],
      listing: [],
      routeWindow: WINDOW,
      ...args,
    })
  const live = (id: string, context = 32_000) => ({ id, context, active: true })

  it('adds a cloudflare model only inside @cf/<vendor>/<name>, never a groq id', () => {
    const CF = '@cf/mistralai/mistral-small-3.1-24b-instruct'
    expect(
      pick({
        provider: 'cloudflare',
        current: [CF],
        listing: [
          live(CF),
          live('openai/gpt-oss-120b', 64_000),
          live('@cf/google/gemma-4-26b-a4b-it'),
        ],
      }),
    ).toEqual([CF, '@cf/google/gemma-4-26b-a4b-it'])
  })

  it('never adds an openrouter model known to be under 10B, even with the largest context', () => {
    expect(
      pick({
        provider: 'openrouter',
        current: [],
        listing: [live('liquid/lfm-3-1.7b:free', 128_000), live('nvidia/nemotron-9b:free', 64_000)],
      }),
    ).toEqual([])
  })

  it('adds an openrouter model of exactly 10B or of unknown size', () => {
    expect(
      pick({
        provider: 'openrouter',
        listing: [live('lab/model-10b:free', 64_000), live('lab/small-9.9b:free', 128_000)],
      }),
    ).toEqual(['lab/model-10b:free'])
    expect(
      pick({ provider: 'openrouter', listing: [live('particle-ai/particle-1:free', 64_000)] }),
    ).toEqual(['particle-ai/particle-1:free'])
  })

  it('keeps a current openrouter model under 10B (the floor binds additions only)', () => {
    expect(
      pick({
        provider: 'openrouter',
        current: ['liquid/lfm-3-1.7b:free'],
        listing: [live('liquid/lfm-3-1.7b:free')],
      }),
    ).toEqual(['liquid/lfm-3-1.7b:free'])
  })

  it('the size floor is openrouter-only: a small cloudflare model is still added', () => {
    const SMALL = '@cf/meta/llama-3.1-8b-instruct'
    expect(pick({ provider: 'cloudflare', listing: [live(SMALL)] })).toEqual([SMALL])
  })

  it('never adds a cloudflare id to the groq list', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-20b'],
        listing: [live('openai/gpt-oss-20b'), live('@cf/openai/gpt-oss-20b', 64_000)],
      }),
    ).toEqual(['openai/gpt-oss-20b'])
  })

  it('keeps current ids still listed and active, in order', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-b', 'openai/gpt-oss-a'],
        listing: [live('openai/gpt-oss-a'), live('openai/gpt-oss-b')],
      }),
    ).toEqual(['openai/gpt-oss-b', 'openai/gpt-oss-a'])
  })

  it('removes an id no longer listed', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a', 'openai/gpt-oss-gone'],
        listing: [live('openai/gpt-oss-a')],
      }),
    ).toEqual(['openai/gpt-oss-a'])
  })

  it.each([[false], [undefined]])('removes a listed id whose active is %s', (active) => {
    expect(
      pick({
        current: ['openai/gpt-oss-a'],
        listing: [{ id: 'openai/gpt-oss-a', context: 32_000, active }],
      }),
    ).toEqual([])
  })

  it('removes an id under the route window, and keeps a current one with no reported context', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a', 'openai/gpt-oss-b'],
        listing: [live('openai/gpt-oss-a', WINDOW - 1), { id: 'openai/gpt-oss-b', active: true }],
      }),
    ).toEqual(['openai/gpt-oss-b'])
  })

  it('removes an inactive current id with no reported context', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a'],
        listing: [{ id: 'openai/gpt-oss-a', active: false }],
      }),
    ).toEqual([])
  })

  it('never adds an id with no reported context', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a'],
        listing: [live('openai/gpt-oss-a'), { id: 'openai/gpt-oss-120b', active: true }],
      }),
    ).toEqual(['openai/gpt-oss-a'])
  })

  it('keeps an id exactly at the route window', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a'],
        listing: [live('openai/gpt-oss-a', WINDOW)],
      }),
    ).toEqual(['openai/gpt-oss-a'])
  })

  it('takes a small route window as it is: a model that fills it stays or joins', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a', 'openai/gpt-oss-b'],
        listing: [
          live('openai/gpt-oss-a', 131_072),
          { id: 'openai/gpt-oss-b', active: true },
          live('openai/gpt-oss-20b', 8_000),
          live('openai/gpt-oss-120b', 7_999),
        ],
        routeWindow: 8_000,
      }),
    ).toEqual(['openai/gpt-oss-a', 'openai/gpt-oss-b', 'openai/gpt-oss-20b'])
  })

  it('adds at most one new id: the largest context inside the family, at the tail', () => {
    expect(
      pick({
        current: ['openai/gpt-oss-a'],
        listing: [
          live('openai/gpt-oss-a'),
          live('openai/gpt-oss-20b', 40_000),
          live('openai/gpt-oss-120b', 90_000),
          live('openai/gpt-oss-8b', 36_000),
        ],
      }),
    ).toEqual(['openai/gpt-oss-a', 'openai/gpt-oss-120b'])
  })

  it('never adds an id outside the checked-in family, whatever its context', () => {
    expect(pick({ listing: [live('meta-llama/llama-99', 9_000_000)] })).toEqual([])
  })

  it('keeps a current id outside the family: the family limits additions only', () => {
    expect(
      pick({ current: ['meta-llama/llama-99'], listing: [live('meta-llama/llama-99')] }),
    ).toEqual(['meta-llama/llama-99'])
  })

  it('does not add an inactive or too-small family id', () => {
    expect(
      pick({
        listing: [
          { id: 'openai/gpt-oss-a', context: 32_000, active: false },
          live('openai/gpt-oss-b', WINDOW - 1),
        ],
      }),
    ).toEqual([])
  })

  it('caps the result at the list target', () => {
    const current = ['a', 'b', 'c', 'd', 'e'].map((x) => `openai/gpt-oss-${x}`)
    expect(
      pick({ current, listing: [...current.map((id) => live(id)), live('openai/gpt-oss-120b')] }),
    ).toEqual(current)
    expect(MANAGED_LIST_TARGET).toBe(current.length)
  })

  it.each<[string, string[]]>([
    ['first', ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']],
    ['last', ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']],
  ])('adds the largest context wherever the listing puts it (%s)', (_label, order) => {
    const context = (id: string) => (id === 'openai/gpt-oss-120b' ? 64_000 : 32_000)
    const listing = order.map((id) => live(id, context(id)))
    expect(pick({ current: [], listing })).toEqual(['openai/gpt-oss-120b'])
  })
})
