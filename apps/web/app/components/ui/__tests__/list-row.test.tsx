import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ListRow } from '../list-row'

describe('ListRow', () => {
  it('ListRow min height is 44px', () => {
    render(<ListRow title="Оренда офісу" href="/transactions/1" />)

    expect(screen.getByRole('link', { name: 'Оренда офісу' }).className).toContain('min-h-11')
  })

  it('renders a link when given an href', () => {
    render(<ListRow title="Оренда офісу" href="/transactions/1" />)

    expect(screen.getByRole('link', { name: 'Оренда офісу' }).getAttribute('href')).toBe(
      '/transactions/1',
    )
  })

  it('renders a button that runs onPress when given onPress', () => {
    const onPress = vi.fn()
    render(<ListRow title="Оренда офісу" onPress={onPress} />)

    fireEvent.click(screen.getByRole('button', { name: 'Оренда офісу' }))

    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('renders a plain row with neither a link nor a button', () => {
    render(<ListRow title="Оренда офісу" />)

    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Оренда офісу')).toBeTruthy()
  })

  it('shows the subtitle under the title and the meta as the trailing value', () => {
    render(
      <ListRow
        title="Оренда офісу"
        subtitle="Очікує · 14:20"
        meta="−1 200,00 USD"
        leading={<span>АК</span>}
      />,
    )

    expect(screen.getByText('Очікує · 14:20')).toBeTruthy()
    expect(screen.getByText('−1 200,00 USD').className).toContain('tabular-nums')
    expect(screen.getByText('АК')).toBeTruthy()
  })

  it('omits the subtitle, meta and leading slots when they are not given', () => {
    render(<ListRow title="Оренда офісу" />)

    expect(screen.queryByText('АК')).toBeNull()
    expect(screen.queryByText('Очікує · 14:20')).toBeNull()
    expect(screen.queryByText('−1 200,00 USD')).toBeNull()
  })
})
