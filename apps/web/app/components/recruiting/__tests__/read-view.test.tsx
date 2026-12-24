import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { Clamped, FactRows, Section } from '../ReadView'

const env = { height: 0, measure: () => {}, disconnected: 0 }

beforeEach(async () => {
  await loadCatalog('uk')
  env.disconnected = 0
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => env.height)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(measure: () => void) {
        env.measure = measure
      }
      observe() {}
      disconnect() {
        env.disconnected += 1
      }
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const show = (lines = 5) =>
  render(
    <Clamped lines={lines}>
      <p>Some text</p>
    </Clamped>,
    { wrapper: I18nTestProvider },
  )

describe('Clamped', () => {
  it('text that fits has no button, up to the last pixel', () => {
    env.height = 110
    show()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('longer text is cut and opens in place, and folds again', async () => {
    env.height = 111
    show()
    const more = screen.getByRole('button', { name: 'Читати повністю' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)
    const less = screen.getByRole('button', { name: 'Згорнути' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(less)
    expect(screen.getByRole('button', { name: 'Читати повністю' })).toBeInTheDocument()
  })

  it('measures again when the text gets another width', () => {
    env.height = 40
    show()
    env.height = 200
    act(() => env.measure())
    expect(screen.getByRole('button')).toBeInTheDocument()
  })

  it('counts by its own number of lines and stops watching when it goes', () => {
    env.height = 111
    const view = show(6)
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(
      <Clamped lines={3}>
        <p>Some text</p>
      </Clamped>,
    )
    expect(screen.getByRole('button')).toBeInTheDocument()
    expect(env.disconnected).toBe(1)
    view.unmount()
    expect(env.disconnected).toBe(2)
  })
})

it('a section is named by its heading and holds label and value pairs', () => {
  render(
    <Section title="Основне">
      <FactRows
        rows={[
          { label: 'Рівень', value: 'Senior' },
          { label: 'Локація', value: 'Remote' },
        ]}
      />
    </Section>,
  )
  expect(screen.getByRole('region', { name: 'Основне' })).toBeInTheDocument()
  expect(screen.getAllByRole('term').map((node) => node.textContent)).toEqual(['Рівень', 'Локація'])
  expect(screen.getAllByRole('definition').map((node) => node.textContent)).toEqual([
    'Senior',
    'Remote',
  ])
})
