/** The projects of a profile: which list, what a row says, and that a failure is not "none". */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
// `'short'` differs from no style only by its UTC zone, so on a UTC machine only the call shows it.
vi.mock('@crm/shared', async (original) => {
  const actual = await original<typeof import('@crm/shared')>()
  return { ...actual, formatDate: vi.fn(actual.formatDate) }
})
vi.mock('@/lib/axios', () => ({ api: { get } }))
vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children: ReactNode; params: { projectId: string }; className?: string }) => (
    <a href={props.params.projectId} className={props.className}>
      {props.children}
    </a>
  ),
}))
vi.mock('@/components/projects/ProjectLogo', () => ({ ProjectLogo: () => null }))

import { formatDate } from '@crm/shared'
import { ProjectsTab } from '../ProjectsTab'

const project = (over: object) => ({
  id: 'alpha',
  name: 'Альфа',
  companyName: 'Приклад',
  domain: null,
  archivedAt: null,
  startDate: '2025-01-14T00:00:00.000Z',
  logoDocumentId: null,
  logoExternalUrl: null,
  rate: 1500,
  currency: 'USD',
  ...over,
})
const open = (role = 'SENIOR') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProjectsTab userId="u1" role={role} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

describe('ProjectsTab', () => {
  it('sorts by state; a row carries the company, the dates, the rate and the state', async () => {
    get.mockResolvedValue({
      data: [
        project({ domain: 'fintech' }),
        project({ id: 'gamma', name: 'Гамма', archivedAt: '2025-06-01T00:00:00.000Z' }),
      ],
    })
    open()
    const [alpha, gamma] = await screen.findAllByRole('link')
    expect(screen.getByRole('region', { name: 'Активні (1)' })).toContainElement(alpha!)
    expect(screen.getByRole('region', { name: 'Історія (1)' })).toContainElement(gamma!)
    expect(alpha).toHaveTextContent('АльфаПриклад, fintechз 14.01.20251 500,00 USDАктивний')
    expect(gamma).toHaveTextContent('ГаммаПриклад14.01.2025 – 01.06.20251 500,00 USDВ архіві')
    expect(new Set(vi.mocked(formatDate).mock.calls.map(([, , style]) => style))).toEqual(
      new Set(['short']),
    )
    expect(screen.getByText('Активний')).toHaveClass('text-emerald-400')
    expect(screen.getByText('В архіві')).not.toHaveClass('text-emerald-400')
  })

  it('none of either is said for each', async () => {
    get.mockResolvedValue({ data: [] })
    open()
    expect(await screen.findByText('Немає активних проєктів')).toBeInTheDocument()
    expect(screen.getByText('Немає завершених проєктів')).toBeInTheDocument()
  })

  it('says neither "none" nor "failed" while it loads', () => {
    get.mockReturnValue(new Promise(() => {}))
    open()
    expect(screen.getByRole('status', { name: 'Завантаження' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText('Немає активних проєктів')).not.toBeInTheDocument()
  })

  it('a JUNIOR shows the one he is on, without the history', async () => {
    get.mockResolvedValue({
      data: [
        project({ id: 'old', archivedAt: '2025-06-01T00:00:00.000Z' }),
        project({}),
        project({ id: 'second' }),
      ],
    })
    open('JUNIOR')
    expect(await screen.findByRole('link')).toHaveAttribute('href', 'alpha')
    expect(screen.getByRole('region', { name: 'Поточний проєкт' })).toBeInTheDocument()
  })

  it('a failure says so and asks again on request', async () => {
    get.mockRejectedValueOnce(new Error('down'))
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^Не вдалося завантажити даніСпробуйте ще раз трохи пізніше\.Повторити$/,
    )
    expect(screen.queryByText('Немає активних проєктів')).toBeNull()
    const retry = screen.getByRole('button', { name: 'Повторити' })
    let fail!: (error: unknown) => void
    get.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    fireEvent.click(retry)
    expect(retry).toHaveAttribute('aria-busy', 'true')
    await act(async () => fail(new Error('down')))
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    get.mockResolvedValue({ data: [project({})] })
    fireEvent.click(retry)
    expect(await screen.findByRole('link')).toHaveClass('min-h-[58px]', 'focus-visible:ring-2')
    expect(get).toHaveBeenCalledTimes(3)
  })
})
