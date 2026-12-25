import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Alert, AlertDescription, AlertTitle } from '../alert'

describe('Alert', () => {
  it('sets the title apart from the description: heavier, more space, muted text below it', () => {
    render(
      <Alert variant="destructive">
        <AlertTitle>Title</AlertTitle>
        <AlertDescription>Reason</AlertDescription>
      </Alert>,
    )
    expect(screen.getByText('Title')).toHaveClass(
      'font-semibold',
      'mb-2',
      '[&+*]:text-muted-foreground',
    )
    // The colour comes from the title, so a description without one is not muted.
    expect(screen.getByText('Reason')).not.toHaveClass('text-muted-foreground')
  })
})
