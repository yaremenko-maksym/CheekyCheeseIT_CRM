import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Skeleton } from '../skeleton'

describe('Skeleton', () => {
  it('backlog 381: stops pulsing under prefers-reduced-motion and keeps a caller class', () => {
    render(<Skeleton data-testid="sk" className="h-20" />)
    expect(screen.getByTestId('sk')).toHaveClass(
      'animate-pulse',
      'motion-reduce:animate-none',
      'h-20',
    )
  })
})
