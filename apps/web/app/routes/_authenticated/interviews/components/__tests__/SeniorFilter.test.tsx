/**
 * SeniorFilter: the «Сеньйор: …» chip with a native select over it. The options, the selected value,
 * the chip text and what the callback receives.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ALL_SENIORS, SeniorFilter } from '../SeniorFilter'

const senior = (id: string, displayName: string) => ({
  id,
  displayName,
  avatarUrl: null,
  avatarDocumentId: null,
  canWrite: true,
})
const SENIORS = [senior('s-1', 'Anna'), senior('s-2', 'Bob')]

function renderFilter(props: Partial<Parameters<typeof SeniorFilter>[0]> = {}) {
  const onChange = vi.fn()
  const view = render(
    <SeniorFilter value={ALL_SENIORS} seniors={SENIORS} onChange={onChange} {...props} />,
    { wrapper: I18nTestProvider },
  )
  const select = screen.getByRole('combobox', { name: 'Сеньйор' })
  const options = () =>
    within(select)
      .getAllByRole('option')
      .map((o) => `${(o as HTMLOptionElement).value}=${o.textContent}`)
  return { ...view, onChange, select, options }
}

beforeAll(async () => {
  await loadCatalog('uk')
})

describe('SeniorFilter', () => {
  it('on «усі» offers «усі» and every senior, and the chip says «Сеньйор: усі»', () => {
    // catches: a duplicate option for «усі», a lost «усі» label, or a senior missing from the list
    const { select, options } = renderFilter()

    expect(options()).toEqual(['all=усі', 's-1=Anna', 's-2=Bob'])
    expect(select).toHaveValue(ALL_SENIORS)
    expect(screen.getByText('Сеньйор: усі')).toBeInTheDocument()
  })

  it('on a listed senior selects them, names them on the chip, and adds no extra option', () => {
    // catches: a listed senior offered twice, or the chip naming the fallback instead of the senior
    const { select, options } = renderFilter({ value: 's-2', boardSeniorName: 'Someone else' })

    expect(options()).toEqual(['all=усі', 's-1=Anna', 's-2=Bob'])
    expect(select).toHaveValue('s-2')
    expect(screen.getByText('Сеньйор: Bob')).toBeInTheDocument()
  })

  it('on a senior the list does not offer adds them by the board name, so the select shows them', () => {
    // catches: the select falling back to «усі» for an archived senior opened by a link
    const { select, options } = renderFilter({ value: 's-9', boardSeniorName: 'Zed' })

    expect(options()).toEqual(['all=усі', 's-9=Zed', 's-1=Anna', 's-2=Bob'])
    expect(select).toHaveValue('s-9')
    expect(screen.getByText('Сеньйор: Zed')).toBeInTheDocument()
  })

  it('shows «…» for an unlisted senior whose name is not known yet', () => {
    // catches: an empty chip and an empty option while the board's first card has not arrived
    const { options } = renderFilter({ value: 's-9' })

    expect(options()).toContain('s-9=…')
    expect(screen.getByText('Сеньйор: …')).toBeInTheDocument()
  })

  it('hands the picked value to the callback', () => {
    // catches: the callback receiving the event or the old value instead of the picked senior
    const { select, onChange } = renderFilter()

    fireEvent.change(select, { target: { value: 's-1' } })

    expect(onChange).toHaveBeenCalledWith('s-1')
  })
})
