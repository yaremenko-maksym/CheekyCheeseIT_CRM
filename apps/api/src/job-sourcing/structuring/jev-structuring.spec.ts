/** Jev-first for a pasted text: the block map Jev reads, and what its pick copies back. */
import { BLOCK_TEXT_MAX, BLOCKS_MAX } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import {
  assembleFull,
  JEV_DESCRIPTION_MIN,
  JEV_LONG_TEXT,
  JEV_TITLE_MAX,
  jevBlockBody,
  pickComplete,
} from './jev-structuring'

describe('jevBlockBody', () => {
  it('one block per non-blank line, in order, single column in main', () => {
    const page = jevBlockBody('a\n\n  b  \r\nc')!
    expect(page.body.blocks.map((b) => b.t)).toEqual(['a', 'b', 'c'])
    expect(new Set(page.body.blocks.map((b) => `${b.x}/${b.w}/${b.r}`))).toEqual(
      new Set(['0/800/main']),
    )
  })

  it('pins the Jev block layout and an empty tab title', () => {
    const page = jevBlockBody('a\nb')!
    expect(page.body.tabTitle).toBe('')
    expect(page.body.blocks[1]).toEqual({
      t: 'b',
      k: 'p',
      fs: 16,
      fw: 400,
      x: 0,
      y: 24,
      w: 800,
      r: 'main',
    })
  })

  it('a blank text has no page', () => {
    expect(jevBlockBody(' \n\n ')).toBeNull()
  })

  it('contacts are stripped from the blocks and the lines', () => {
    const page = jevBlockBody('Engineer\nWrite to jane.doe@example.com or +380 67 123 4567')!
    const sent = JSON.stringify(page)
    expect(sent).not.toContain('jane.doe@example.com')
    expect(sent).not.toContain('123 4567')
  })

  it('contacts are stripped before the blocks are cut: an email across the cut never leaks', () => {
    // the email starts 14 chars before BLOCK_TEXT_MAX; cut first, `jane.doe@exam` would survive
    const line = `${'x'.repeat(BLOCK_TEXT_MAX - 15)} jane.doe@example.com`
    const page = jevBlockBody(`Engineer\n${line}`)!
    expect(JSON.stringify(page)).not.toContain('jane.doe')
  })
})

describe('R15: pickComplete — an incomplete Jev pick goes to hosted', () => {
  const reply = (to: number) => ({ title: 0, company: null, description: [{ from: 1, to }] })
  const DESC = 'd'.repeat(JEV_DESCRIPTION_MIN)
  const page = (...lines: string[]) => jevBlockBody(lines.join('\n'))!

  it('control: a normal pick is complete', () => {
    expect(
      pickComplete(page('Engineer', DESC), reply(1), { title: 'Engineer', description: DESC }),
    ).toBe(true)
  })

  it('no title or no description is incomplete', () => {
    const p = page('Engineer', DESC)
    expect(pickComplete(p, reply(1), { description: DESC })).toBe(false)
    expect(pickComplete(p, reply(1), { title: 'Engineer', description: null })).toBe(false)
  })

  it(`a title over ${JEV_TITLE_MAX} chars is a sentence, not a title`, () => {
    const p = page('Engineer', DESC)
    const at = 't'.repeat(JEV_TITLE_MAX)
    expect(pickComplete(p, reply(1), { title: at, description: DESC })).toBe(true)
    expect(pickComplete(p, reply(1), { title: `${at}t`, description: DESC })).toBe(false)
  })

  it(`a description under ${JEV_DESCRIPTION_MIN} chars in a text over ${JEV_LONG_TEXT} is a fragment`, () => {
    // 'T' + '\n' + filler: the joined lines are exactly JEV_LONG_TEXT, then one more
    const atLimit = page('T', 'f'.repeat(JEV_LONG_TEXT - 2))
    const over = page('T', 'f'.repeat(JEV_LONG_TEXT - 1))
    const short = 's'.repeat(JEV_DESCRIPTION_MIN - 1)
    expect(pickComplete(atLimit, reply(1), { title: 'T', description: short })).toBe(true)
    expect(pickComplete(over, reply(1), { title: 'T', description: short })).toBe(false)
    expect(pickComplete(over, reply(1), { title: 'T', description: DESC })).toBe(true)
  })

  it('lines past BLOCKS_MAX: incomplete unless the description reaches the last block shown', () => {
    const p = page(...Array.from({ length: BLOCKS_MAX + 1 }, (_, i) => `line ${i} ${DESC}`))
    const picked = { title: 'line 0', description: DESC }
    expect(pickComplete(p, reply(BLOCKS_MAX - 2), picked)).toBe(false)
    expect(pickComplete(p, reply(BLOCKS_MAX - 1), picked)).toBe(true)
    // exactly BLOCKS_MAX lines: nothing past the cap, so a range ending early is complete
    const full = page(...Array.from({ length: BLOCKS_MAX }, (_, i) => `line ${i} ${DESC}`))
    expect(pickComplete(full, reply(2), picked)).toBe(true)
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

  it('two ranges, only one reaching the last block shown, still get the tail', () => {
    const page = jevBlockBody(lines.join('\n'))!
    const reply = {
      title: 0,
      company: null,
      description: [
        { from: 1, to: 1 },
        { from: 3, to: BLOCKS_MAX - 1 },
      ],
    }
    expect(assembleFull(page, reply).description).toBe(['line 1', ...lines.slice(3)].join('\n\n'))
  })
})
