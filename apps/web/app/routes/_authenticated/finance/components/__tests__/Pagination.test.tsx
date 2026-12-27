/** §3.3 pager: previous / next move one page and stop at the ends. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { Pagination } from '../Pagination'

beforeAll(async () => {
  await loadCatalog('uk')
})

function setup(page: number) {
  const onPage = vi.fn()
  render(
    <I18nTestProvider>
      <Pagination page={page} totalPages={3} totalItems={132} pageSize={50} onPage={onPage} />
    </I18nTestProvider>,
  )
  return onPage
}
const prev = () => screen.getByRole('button', { name: 'Попередня сторінка' })

describe('Pagination', () => {
  it('previous is disabled on the first page', () => {
    setup(1)
    expect(prev()).toBeDisabled()
  })

  it('previous goes one page back from a later page', () => {
    const onPage = setup(3)
    expect(prev()).toBeEnabled()
    fireEvent.click(prev())
    expect(onPage).toHaveBeenCalledWith(2)
  })

  it('next goes one page on and stops at the last page', () => {
    const next = () => screen.getByRole('button', { name: 'Наступна сторінка' })
    const onPage = setup(2)
    fireEvent.click(next())
    expect(onPage).toHaveBeenCalledWith(3)
    cleanup()
    setup(3)
    expect(next()).toBeDisabled()
  })
})
