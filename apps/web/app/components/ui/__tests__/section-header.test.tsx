/* eslint-disable testing-library/no-node-access, testing-library/no-container -- the sticky bar is a layout contract with no role of its own */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SectionHeader } from '../section-header'

describe('SectionHeader', () => {
  it('SectionHeader sticks to the top of its pane over a blurred, translucent bar', () => {
    const { container } = render(<SectionHeader>Сьогодні</SectionHeader>)
    const bar = container.firstElementChild as HTMLElement

    expect(bar.className).toContain('sticky')
    expect(bar.className).toContain('top-[var(--section-top,0px)]')
    expect(bar.className).toContain('bg-background/92')
    expect(bar.className).toContain('backdrop-blur-md')
  })

  it('SectionHeader names the section as a heading', () => {
    render(<SectionHeader>Сьогодні</SectionHeader>)

    expect(screen.getByRole('heading', { name: 'Сьогодні' })).toBeTruthy()
  })

  it('SectionHeader shows the trailing total with tabular numbers', () => {
    render(<SectionHeader trailing="−186,40 USD · −3 000,00 USDT">Сьогодні</SectionHeader>)

    expect(screen.getByText('−186,40 USD · −3 000,00 USDT').className).toContain('tabular-nums')
  })

  it('SectionHeader renders no trailing slot without a trailing value', () => {
    const { container } = render(<SectionHeader>Сьогодні</SectionHeader>)

    expect(container.querySelector('.tabular-nums')).toBeNull()
  })
})
