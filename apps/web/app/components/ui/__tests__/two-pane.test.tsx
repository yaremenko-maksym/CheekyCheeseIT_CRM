import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TwoPane } from '../two-pane'

describe('TwoPane', () => {
  it('TwoPane shows emptyDetail when detail is null', () => {
    render(
      <TwoPane list={<div>Список</div>} detail={null} emptyDetail={<div>Оберіть запис</div>} />,
    )

    expect(screen.getByText('Оберіть запис')).toBeTruthy()
    expect(screen.getByText('Список')).toBeTruthy()
  })
})
