/** Jev-first HTML structuring: which fields Jev is asked, and what its answers fill. */
import type { DecisionAnswer, DecisionPort, DecisionRequest } from '@crm/inference'
import { BLOCK_TEXT_MAX, BLOCKS_MAX } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { blockPickWorkerInput } from '../../extraction-worker/link-contract'
import { stripContacts } from './contact-strip'
import { assembleFull, jevBlockBody, jevFill, textBlocks, visibleText } from './jev-structuring'

const PAGE = [
  'Senior Backend Engineer',
  'Acme Corp',
  'Kyiv, Ukraine',
  'We build payment rails for small shops across Europe.',
  'You will own the ledger service and its Postgres schema.',
  'Apply now',
].join('\n')

/** A port that answers each question by a rule and records every request. */
function port(answer: (q: DecisionRequest['questions'][number]) => DecisionAnswer | null) {
  const calls: DecisionRequest[] = []
  const decision: DecisionPort = {
    decide: (req) => {
      calls.push(req)
      const answers = req.questions.flatMap((q) => {
        const a = answer(q)
        return a ? [a] : []
      })
      return Promise.resolve({ ok: true, answers })
    },
  }
  return { decision, calls }
}

const choice = (id: string, value: string, probabilities: Record<string, number> = {}) =>
  ({ id, kind: 'choice', value, confidence: 0.9, probabilities }) as const

/** The bookmarklet pick: blocks 3-4 are the description, the rest `other`. */
const pickAnswer = (q: DecisionRequest['questions'][number]): DecisionAnswer | null => {
  if (q.id === 'remote') return { id: 'remote', kind: 'noul', value: true, probability: 0.8 }
  if (q.id === 'onsite') return { id: 'onsite', kind: 'noul', value: false, probability: 0.1 }
  if (q.id === 'employmentType') return choice(q.id, 'FULL_TIME')
  if (q.id === 'location') return choice(q.id, 'b2')
  const i = Number(q.id.slice(1))
  const desc = i === 3 || i === 4
  return choice(q.id, desc ? 'description' : 'other', {
    title: i === 0 ? 0.9 : 0,
    company: 0,
    description: desc ? 0.9 : 0.05,
    other: desc ? 0.05 : 0.9,
  })
}

describe('textBlocks', () => {
  it('one block per non-blank line, in order, single column in main', () => {
    const blocks = textBlocks('a\n\n  b  \r\nc')
    expect(blocks.map((b) => b.t)).toEqual(['a', 'b', 'c'])
    expect(new Set(blocks.map((b) => `${b.x}/${b.w}/${b.r}`))).toEqual(new Set(['0/800/main']))
  })
})

describe('jevFill', () => {
  it('AC1: only remote missing -> one request (remote + on-site nouls), remote filled', async () => {
    const { decision, calls } = port(pickAnswer)
    const r = await jevFill(decision, PAGE, ['remote'])
    expect(r).toEqual({ kind: 'ANSWERED', values: { remote: true }, unresolved: [] })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.questions.map((q) => [q.id, q.kind])).toEqual([
      ['remote', 'noul'],
      ['onsite', 'noul'],
    ])
  })

  describe('R5: remote is false only when on-site presence is required', () => {
    const nouls = (remote: number, onsite: number) =>
      port((q) => ({
        id: q.id,
        kind: 'noul',
        value: (q.id === 'remote' ? remote : onsite) >= 0.5,
        probability: q.id === 'remote' ? remote : onsite,
      })).decision
    it.each([
      ['fully remote', 0.9, 0.1, { remote: true }],
      ['remote at exactly 0.5', 0.5, 0.1, { remote: true }],
      ['on-site required', 0.2, 0.8, { remote: false }],
      ['on-site at exactly 0.5', 0.2, 0.5, { remote: false }],
      // the page says nothing either way: absent, and not sent to the hosted route for it
      ['silent page', 0.2, 0.2, {}],
    ])('%s', async (_name, remote, onsite, values) => {
      expect(await jevFill(nouls(remote, onsite), PAGE, ['remote'])).toEqual({
        kind: 'ANSWERED',
        values,
        unresolved: [],
      })
    })
    it.each([
      ['both clear yes', 0.9, 0.9],
      ['both at exactly 0.5', 0.5, 0.5],
    ])('R9: %s (hybrid-like) leaves remote unresolved', async (_name, remote, onsite) => {
      expect(await jevFill(nouls(remote, onsite), PAGE, ['remote'])).toEqual({
        kind: 'ANSWERED',
        values: {},
        unresolved: ['remote'],
      })
    })
    it('R7: a silent truncated page leaves remote unresolved, not absent', async () => {
      expect(
        await jevFill(nouls(0.2, 0.2), PAGE, ['remote'], undefined, { truncated: true }),
      ).toEqual({ kind: 'ANSWERED', values: {}, unresolved: ['remote'] })
    })
    it('a missing on-site answer leaves remote unresolved', async () => {
      const { decision } = port((q) => (q.id === 'remote' ? pickAnswer(q) : null))
      expect(await jevFill(decision, PAGE, ['remote'])).toEqual({
        kind: 'ANSWERED',
        values: {},
        unresolved: ['remote'],
      })
    })
  })

  it('AC2: description + location -> both filled from the blocks', async () => {
    const { decision } = port(pickAnswer)
    const r = await jevFill(decision, PAGE, ['description', 'location'])
    expect(r).toEqual({
      kind: 'ANSWERED',
      values: {
        location: 'Kyiv, Ukraine',
        description:
          'We build payment rails for small shops across Europe.\n\nYou will own the ledger service and its Postgres schema.',
      },
      unresolved: [],
    })
  })

  it('employmentType is one choice over the enum plus NOT_STATED; NOT_STATED resolves as absent', async () => {
    const { decision, calls } = port((q) => choice(q.id, 'NOT_STATED'))
    const r = await jevFill(decision, PAGE, ['employmentType'])
    expect(r).toEqual({ kind: 'ANSWERED', values: {}, unresolved: [] })
    const q = calls[0]!.questions[0]!
    expect(q.kind === 'choice' && q.options.map((o) => o.value)).toEqual([
      'FULL_TIME',
      'PART_TIME',
      'CONTRACT',
      'NOT_STATED',
    ])
  })

  it('a field not missing is never asked', async () => {
    const { decision, calls } = port(pickAnswer)
    await jevFill(decision, PAGE, ['employmentType'])
    expect(calls.flatMap((c) => c.questions.map((q) => q.id))).toEqual(['employmentType'])
  })

  it('AC5: an empty description pick leaves description unresolved, the rest filled', async () => {
    const { decision } = port((q) =>
      q.id.startsWith('b') ? choice(q.id, 'other', { other: 1 }) : pickAnswer(q),
    )
    const r = await jevFill(decision, PAGE, ['remote', 'description'])
    expect(r).toEqual({ kind: 'ANSWERED', values: { remote: true }, unresolved: ['description'] })
  })

  it('an off-kind answer leaves its field unresolved', async () => {
    const { decision } = port((q) => choice(q.id, 'x'))
    expect(await jevFill(decision, PAGE, ['remote'])).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: ['remote'],
    })
  })

  it('a failed request is UNAVAILABLE and keeps nothing', async () => {
    const decision: DecisionPort = {
      decide: () => Promise.resolve({ ok: false, code: 'NOT_CONFIGURED' }),
    }
    expect(await jevFill(decision, PAGE, ['remote', 'location'])).toEqual({
      kind: 'UNAVAILABLE',
      cause: 'NOT_CONFIGURED',
    })
  })

  it('AC6: contacts never reach Jev (request body)', async () => {
    const { decision, calls } = port(pickAnswer)
    const page = `${PAGE}\nWrite to jane.doe@example.com or +380 67 123 4567`
    await jevFill(decision, page, ['remote', 'location', 'description'])
    expect(calls.length).toBeGreaterThan(1)
    const sent = JSON.stringify(calls)
    expect(sent).not.toContain('jane.doe@example.com')
    expect(sent).not.toContain('123 4567')
  })

  it('location none resolves as absent; an id off the map or not a block id is unresolved', async () => {
    const ask = (value: string) =>
      jevFill(port((q) => choice(q.id, value)).decision, PAGE, ['location'])
    expect(await ask('none')).toEqual({ kind: 'ANSWERED', values: {}, unresolved: [] })
    expect(await ask('b99')).toEqual({ kind: 'ANSWERED', values: {}, unresolved: ['location'] })
    expect(await ask('Kyiv')).toEqual({ kind: 'ANSWERED', values: {}, unresolved: ['location'] })
  })

  it('an employment type off the closed list is unresolved, never stored', async () => {
    const { decision } = port((q) => choice(q.id, 'Full-time, sometimes'))
    expect(await jevFill(decision, PAGE, ['employmentType'])).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: ['employmentType'],
    })
  })

  it('a failed block-pick request is UNAVAILABLE (retried through decideRetrying first)', async () => {
    let n = 0
    const decision: DecisionPort = {
      decide: (req) => {
        n += 1
        return Promise.resolve(
          req.questions[0]?.id === 'b0'
            ? { ok: false, code: 'PROVIDER_ERROR' }
            : { ok: true, answers: req.questions.map((q) => pickAnswer(q)!) },
        )
      },
    }
    // no budget left: decideRetrying gives up after the first attempt instead of sleeping
    expect(await jevFill(decision, PAGE, ['description'], () => 0)).toEqual({
      kind: 'UNAVAILABLE',
      cause: 'PROVIDER_ERROR',
    })
    expect(n).toBe(1)
  })

  it('an off-contract block pick with no failed request leaves only the description unresolved', async () => {
    const { decision } = port((q) =>
      q.id.startsWith('b')
        ? { id: q.id, kind: 'noul', value: true, probability: 1 }
        : pickAnswer(q),
    )
    expect(await jevFill(decision, PAGE, ['remote', 'description'])).toEqual({
      kind: 'ANSWERED',
      values: { remote: true },
      unresolved: ['description'],
    })
  })
})

describe('R1: the answer copies the full lines, not the cut blocks Jev read', () => {
  const pick = (from: number, to: number) => ({
    title: 0,
    company: null,
    description: [{ from, to }],
  })
  const lines = Array.from({ length: 700 }, (_, i) => `line ${i}`)

  it('a 5000-char single line comes back whole (Jev saw it cut at the block cap)', () => {
    const para = 'Own the ledger service end to end. '.repeat(150).trim()
    expect(para.length).toBeGreaterThan(5000)
    const page = jevBlockBody(`Senior Engineer\n${para}`)!
    expect(page.body.blocks[1]!.t).toHaveLength(BLOCK_TEXT_MAX)
    expect(assembleFull(page, pick(1, 1))).toEqual({ title: 'Senior Engineer', description: para })
  })

  it('a 700-line text: a range reaching the last block shown gets the dropped tail', () => {
    const page = jevBlockBody(lines.join('\n'))!
    expect(page.body.blocks).toHaveLength(BLOCKS_MAX)
    expect(assembleFull(page, pick(1, BLOCKS_MAX - 1)).description).toBe(
      lines.slice(1).join('\n\n'),
    )
  })

  it('a range ending before the last block shown gets no tail', () => {
    const page = jevBlockBody(lines.join('\n'))!
    expect(assembleFull(page, pick(1, 2)).description).toBe('line 1\n\nline 2')
  })
})

describe('R2: only a provider-level failure is an outage', () => {
  const failing =
    (code: string, when: (req: DecisionRequest) => boolean): DecisionPort['decide'] =>
    (req) =>
      Promise.resolve(
        when(req)
          ? { ok: false, code: code as 'INVALID_OUTPUT' }
          : { ok: true, answers: req.questions.map((q) => pickAnswer(q)!) },
      )
  const isFieldRequest = (req: DecisionRequest) => req.questions[0]?.id === 'remote'
  const isPick = (req: DecisionRequest) => req.questions[0]?.id === 'b0'

  it('INVALID_OUTPUT on the field request leaves those fields unresolved; the pick still runs', async () => {
    const r = await jevFill(
      { decide: failing('INVALID_OUTPUT', isFieldRequest) },
      PAGE,
      ['remote', 'employmentType', 'description'],
      () => 0,
    )
    expect(r).toEqual({
      kind: 'ANSWERED',
      values: {
        description:
          'We build payment rails for small shops across Europe.\n\nYou will own the ledger service and its Postgres schema.',
      },
      unresolved: ['remote', 'employmentType'],
    })
  })

  it('INVALID_OUTPUT on the block pick leaves only the description unresolved', async () => {
    const r = await jevFill(
      { decide: failing('INVALID_OUTPUT', isPick) },
      PAGE,
      ['remote', 'description'],
      () => 0,
    )
    expect(r).toEqual({ kind: 'ANSWERED', values: { remote: true }, unresolved: ['description'] })
  })

  it.each(['RATE_LIMITED', 'TIMEOUT', 'PROVIDER_ERROR', 'NOT_CONFIGURED', 'LIMITS_EXHAUSTED'])(
    '%s on the block pick is UNAVAILABLE',
    async (code) => {
      const r = await jevFill({ decide: failing(code, isPick) }, PAGE, ['description'], () => 0)
      expect(r).toEqual({ kind: 'UNAVAILABLE', cause: code })
    },
  )

  it('a thrown port is UNAVAILABLE', async () => {
    const decide = () => Promise.reject(new TypeError('socket'))
    expect(await jevFill({ decide }, PAGE, ['remote'], () => 0)).toEqual({
      kind: 'UNAVAILABLE',
      cause: 'TypeError',
    })
  })
})

describe('R7: on a truncated text "not stated" is not known', () => {
  const notStated = port((q) => choice(q.id, q.id === 'location' ? 'none' : 'NOT_STATED')).decision
  it('none / NOT_STATED leave the fields unresolved', async () => {
    expect(
      await jevFill(notStated, PAGE, ['location', 'employmentType'], undefined, {
        truncated: true,
      }),
    ).toEqual({ kind: 'ANSWERED', values: {}, unresolved: ['employmentType', 'location'] })
  })
  it('control: on a whole text they settle as absent', async () => {
    expect(await jevFill(notStated, PAGE, ['location', 'employmentType'])).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: [],
    })
  })
  it('a page with more lines than the block cap is cut too', async () => {
    const long = Array.from({ length: BLOCKS_MAX + 1 }, (_v, i) => `line ${i}`).join('\n')
    expect(await jevFill(notStated, long, ['employmentType'])).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: ['employmentType'],
    })
  })
  it('a "none" location is unresolved when not every short block was offered', async () => {
    // 300 short lines, under the block cap: more than the 254 location options
    const many = Array.from({ length: 300 }, (_v, i) => `line ${i}`).join('\n')
    expect(await jevFill(notStated, many, ['location', 'employmentType'])).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: ['location'],
    })
  })
})

describe('R6/R8: an htmlToMarkdown text', () => {
  it('R6: a contact label on one line covers the value on the next, as before', () => {
    const page = jevBlockBody('Telegram\n@ivan\\_petrenko\n**Kyiv**\\_North', { markdown: true })!
    expect(JSON.stringify(page)).not.toContain('petrenko')
    expect(page.lines).toHaveLength(page.copy.length)
    // the strip joined two lines: the location stays plain, the stored copy is escaped again
    // (an emphasis marker becomes a space, R10)
    expect(page.lines.at(-1)).toBe('Kyiv _North')
    expect(page.copy.at(-1)).toBe('Kyiv \\_North')
  })
  const MD = [
    '\\# Engineer',
    'Mail ivan\\_petrenko@example.com',
    '**+38 050** 123 45 67',
    'Kyiv\\_Office \\*North\\*',
    '**Build** the \\[ledger\\]',
  ].join('\n')
  it('R6: Jev reads it unescaped, with contacts stripped', () => {
    const sent = JSON.stringify(jevBlockBody(MD, { markdown: true })!.body)
    for (const leak of ['petrenko', 'example.com', '050', '123 45 67']) {
      expect(sent).not.toContain(leak)
    }
  })
  it('R8: a picked location is plain; the description keeps the stored markdown form', () => {
    const page = jevBlockBody(MD, { markdown: true })!
    expect(page.lines[3]).toBe('Kyiv_Office *North*')
    expect(page.copy[3]).toBe('Kyiv\\_Office \\*North\\*')
    expect(page.copy[4]).toBe('**Build** the \\[ledger\\]')
    const r = assembleFull(page, { title: null, company: null, description: [{ from: 3, to: 4 }] })
    expect(r.description).toContain('Kyiv\\_Office \\*North\\*')
  })
})

describe('R10: no contact reaches Jev from an htmlToMarkdown page (invariant)', () => {
  it.each([
    '<p><b>Olena</b>067 123 45 67</p>',
    '<p><b>Write</b><b>@ivan_petrenko</b></p>',
    '<p><b>Anna</b>linkedin.com/in/anna-k</p>',
    '<p><i>Mail</i>ivan_petrenko@example.com</p>',
    '<p>Write to ivan_petrenko@example.com</p>',
    '<p>Call <b>+38 050</b> 123 45 67</p>',
    '<dl><dt>Telegram</dt><dd>@ivan_petrenko</dd></dl>',
    '<p><a href="https://x.example/a_b">ivan_petrenko@example.com</a></p>',
  ])('%s', (html) => {
    // the HTML provider's own path: head cut, word breaks, converter
    const page = jevBlockBody(visibleText(`<h1>Engineer</h1>${html}<p>Kyiv</p>`).text, {
      markdown: true,
    })!
    // every block text Jev reads is a fixed point of the strip: nothing left to remove
    for (const b of page.body.blocks) expect(stripContacts(b.t).text).toBe(b.t)
    const sent = blockPickWorkerInput(page.body).input
    expect(stripContacts(sent).text).toBe(sent)
    for (const leak of ['petrenko', '067 123', '050', 'anna-k', 'example.com']) {
      expect(sent).not.toContain(leak)
    }
  })
})

describe("R11: a block cut in Jev's view counts as truncated", () => {
  const notStated = port((q) =>
    q.kind === 'noul'
      ? { id: q.id, kind: 'noul', value: false, probability: 0.1 }
      : choice(q.id, q.id === 'location' ? 'none' : 'NOT_STATED'),
  ).decision
  const ALL = ['remote', 'employmentType', 'location'] as const
  it('a long single-line paste leaves "not stated" fields unresolved', async () => {
    const paste = `${'We build payment rails for small shops. '.repeat(10)}Fully remote, contract, Kyiv.`
    expect(paste.length).toBeGreaterThan(300)
    expect(await jevFill(notStated, `Engineer\n${paste}`, ALL)).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: [...ALL],
    })
  })
  it('control: short lines settle them as absent', async () => {
    expect(await jevFill(notStated, PAGE, ALL)).toEqual({
      kind: 'ANSWERED',
      values: {},
      unresolved: [],
    })
  })
})

describe('R12: a picked location is the link / heading text only', () => {
  it.each([
    ['<ul><li><a href="https://maps.example/kyiv">Kyiv, Ukraine</a></li></ul>', 'Kyiv, Ukraine'],
    ['<h3>Kyiv</h3>', 'Kyiv'],
    ['<ol><li><b>Lviv</b></li></ol>', 'Lviv'],
  ])('%s', async (html, want) => {
    const md = visibleText(`<p>Engineer</p>${html}`).text
    const { decision } = port((q) => (q.id === 'location' ? choice(q.id, 'b1') : null))
    const r = await jevFill(decision, md, ['location'], undefined, { markdown: true })
    expect(r).toEqual({ kind: 'ANSWERED', values: { location: want }, unresolved: [] })
  })
})
