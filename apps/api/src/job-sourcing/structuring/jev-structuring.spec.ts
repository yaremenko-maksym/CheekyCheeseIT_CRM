/** Jev-first for a pasted text: the block map Jev reads, and what its pick copies back. */
import { BLOCK_TEXT_MAX, BLOCKS_MAX } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { assembleFull, jevBlockBody } from './jev-structuring'

describe('jevBlockBody', () => {
  it('one block per non-blank line, in order, single column in main', () => {
    const page = jevBlockBody('a\n\n  b  \r\nc')!
    expect(page.body.blocks.map((b) => b.t)).toEqual(['a', 'b', 'c'])
    expect(new Set(page.body.blocks.map((b) => `${b.x}/${b.w}/${b.r}`))).toEqual(
      new Set(['0/800/main']),
    )
  })

  it('a blank text has no page', () => {
    expect(jevBlockBody(' \n\n ')).toBeNull()
  })

  it('contacts are stripped before the blocks are cut', () => {
    const page = jevBlockBody('Engineer\nWrite to jane.doe@example.com or +380 67 123 4567')!
    const sent = JSON.stringify(page)
    expect(sent).not.toContain('jane.doe@example.com')
    expect(sent).not.toContain('123 4567')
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
