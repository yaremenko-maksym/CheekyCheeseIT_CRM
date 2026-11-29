/* eslint-disable testing-library/no-node-access, testing-library/no-container -- skeletons carry no role or text; their shape is the contract */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CardSkeleton, ChartSkeleton, FormSkeleton, ListSkeleton, RowSkeleton } from '../skeletons'

/** Every pulse block under a skeleton root, in DOM order. */
function bars(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.animate-pulse'), (el) => el.className)
}

describe('skeletons', () => {
  it('RowSkeleton keeps the row height and the avatar, title, meta and value blocks', () => {
    const { container } = render(<RowSkeleton />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('min-h-11')
    const [avatar, title, subtitle, value] = bars(container)
    expect(avatar).toContain('size-8')
    expect(avatar).toContain('rounded-full')
    expect(title).toContain('h-4')
    expect(title).toContain('w-3/5')
    expect(subtitle).toContain('h-3.5')
    expect(subtitle).toContain('w-2/5')
    expect(value).toContain('h-4')
    expect(value).toContain('w-16')
  })

  it('every pulse block turns its shimmer off under reduced motion', () => {
    const { container } = render(<RowSkeleton />)

    for (const className of bars(container)) {
      expect(className).toContain('motion-reduce:animate-none')
    }
  })

  it('CardSkeleton draws a bordered card with a title and two body lines', () => {
    const { container } = render(<CardSkeleton />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('rounded-xl')
    expect(root.className).toContain('border-border')
    expect(root.className).toContain('p-4')
    const [heading, first, second] = bars(container)
    expect(heading).toContain('h-5')
    expect(heading).toContain('w-1/2')
    expect(first).toContain('h-4')
    expect(first).toContain('w-full')
    expect(second).toContain('h-4')
    expect(second).toContain('w-4/5')
  })

  it('ChartSkeleton draws a value line above a rounded plot area', () => {
    const { container } = render(<ChartSkeleton />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('p-4')
    const [value, plot] = bars(container)
    expect(value).toContain('h-8')
    expect(value).toContain('w-24')
    expect(plot).toContain('h-40')
    expect(plot).toContain('w-full')
    expect(plot).toContain('rounded-lg')
  })

  it('FormSkeleton draws one label and one input block per field', () => {
    const { container } = render(<FormSkeleton fields={2} />)
    const root = container.firstElementChild as HTMLElement

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.className).toContain('gap-5')
    const blocks = bars(container)
    expect(blocks).toHaveLength(4)
    expect(blocks[0]).toContain('h-3.5')
    expect(blocks[0]).toContain('w-1/3')
    expect(blocks[1]).toContain('h-12')
    expect(blocks[1]).toContain('w-full')
  })

  it('FormSkeleton defaults to three fields', () => {
    const { container } = render(<FormSkeleton />)

    expect(bars(container)).toHaveLength(6)
  })

  it('ListSkeleton renders the requested number of row placeholders', () => {
    const { container } = render(<ListSkeleton rows={4} />)

    expect(container.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(4)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })

  it('ListSkeleton defaults to three rows', () => {
    const { container } = render(<ListSkeleton />)

    expect(container.querySelectorAll('[data-slot="skeleton-row"]')).toHaveLength(3)
  })
})
