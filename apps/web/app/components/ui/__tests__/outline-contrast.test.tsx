/**
 * Outlines of inputs and outlined buttons (WCAG 2.2 SC 1.4.11, 3:1) and muted text on `secondary`
 * (SC 1.4.3, 4.5:1), measured from the token values of the dark theme, the only theme.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from '../button'
import { Input } from '../input'
import { Textarea } from '../textarea'

const css = readFileSync(resolve(__dirname, '../../../styles/globals.css'), 'utf8')
const dark = css.slice(css.indexOf('\n.dark {'))

/** Relative luminance of a near-neutral oklch token: its lightness cubed. */
function luminance(token: string): number {
  const lightness = new RegExp(`--${token}: oklch\\(([\\d.]+) `).exec(dark)?.[1]
  if (!lightness) throw new Error(`no --${token} in the dark theme`)
  return Number(lightness) ** 3
}

function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

describe('outline contrast', () => {
  it('Input, Textarea and the outline Button draw the input outline, not the decorative border', () => {
    render(
      <>
        <Input aria-label="input" />
        <Textarea aria-label="textarea" />
        <Button variant="outline">button</Button>
      </>,
    )
    for (const el of [
      screen.getByLabelText('input'),
      screen.getByLabelText('textarea'),
      screen.getByRole('button'),
    ]) {
      expect(el).toHaveClass('border-input-border')
      expect(el).not.toHaveClass('border-border')
    }
  })

  it('the secondary Button keeps its filled look', () => {
    render(<Button variant="secondary">button</Button>)
    expect(screen.getByRole('button')).toHaveClass('bg-secondary', 'text-secondary-foreground')
  })

  it.each(['background', 'card', 'popover', 'surface', 'secondary', 'input'])(
    'the input outline reaches 3:1 on --%s',
    (surface) => {
      expect(contrast('input-border', surface)).toBeGreaterThanOrEqual(3)
    },
  )

  it('muted text on --secondary reaches 4.5:1', () => {
    expect(contrast('muted-foreground', 'secondary')).toBeGreaterThanOrEqual(4.5)
  })
})
