/**
 * task-crm-vacancies-ui — `VacancyCard` (AC4 + spec §4.1.1) interaction tests.
 * Delete-gate matrix updated by task-vacancy-delete-closed (owner report:
 * couldn't delete a test CLOSED vacancy with 0 applications).
 *
 * Pins the backend-truth action matrix (NOT the static macet, which shows the
 * delete icon active unconditionally — spec §11 п.3/4):
 *   DRAFT + 0 applications   → delete ENABLED
 *   DRAFT + N applications   → delete DISABLED + Tooltip ("есть отклики")
 *   PUBLISHED                → NO delete button at all (list card hides it —
 *                               close first; full-variant Danger Zone tooltip
 *                               is covered in `$vacancyId.tsx`)
 *   CLOSED + 0 applications  → delete ENABLED
 *   CLOSED + N applications  → delete DISABLED + Tooltip ("есть отклики")
 *
 * Strategy: real TanStack Query (mutations mocked at the `api` boundary).
 * `<Link>` (PUBLISHED → «Отклики») is mocked to a plain anchor so no full
 * app route tree is needed — same approach as `route-guard.test.tsx`.
 */
import { useState } from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Vacancy } from '@crm/shared'
// task-i18n-stage3a (Task 2) — `useUpdateVacancy`/`useDeleteVacancy` now call
// `useLingui()`, which needs an `I18nProvider` in the tree.
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

beforeEach(async () => {
  await loadCatalog('uk')
})

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...rest }: { children?: React.ReactNode }) => <a {...rest}>{children}</a>,
}))

const apiGet = vi.fn()
const apiPatch = vi.fn().mockResolvedValue({ data: {} })
const apiDelete = vi.fn().mockResolvedValue({ data: {} })
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
}))

import { VacancyCard } from '../components/VacancyCard'

// task-vacancy-salary-range — every test in this file that isn't SPECIFICALLY
// about the publish-gate itself expects the publish/reopen buttons enabled
// (this suite pins the PRE-EXISTING §4.1.1 action matrix, which the salary
// gate is layered on top of) — default to a filled range so those pins stay
// unaffected; the gate itself has its own dedicated describe block below.
function makeVacancy(overrides: Partial<Vacancy> = {}): Vacancy {
  return {
    id: 'vac-1',
    slug: 'senior-react-developer',
    title: 'Senior React Developer',
    domain: 'AI',
    seniority: 'SENIOR',
    employmentType: 'FULL_TIME',
    location: 'Киев · Удалённо',
    publishedAt: null,
    descriptionMd: 'Some description',
    status: 'DRAFT',
    closedAt: null,
    applicationsCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    translations: null,
    skills: null,
    experienceMonths: null,
    qualifications: null,
    responsibilities: null,
    jobBenefits: null,
    workHours: null,
    salaryMin: '3000.00',
    salaryMax: '5000.00',
    salaryCurrency: 'USDT',
    salaryPeriod: 'MONTH',
    ...overrides,
  }
}

function renderCard(vacancy: Vacancy) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <VacancyCard vacancy={vacancy} onEdit={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

describe('VacancyCard — focus after a delete', () => {
  it('goes to the next card, not to the page body', async () => {
    function List() {
      const [ids, setIds] = useState(['vac-1', 'vac-2'])
      apiDelete.mockImplementationOnce(async () => {
        setIds(['vac-2'])
        return { data: {} }
      })
      return ids.map((id) => (
        <VacancyCard key={id} vacancy={makeVacancy({ id, title: id })} onEdit={() => {}} />
      ))
    }
    render(
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <List />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await userEvent.click(screen.getByTestId('vacancy-delete-vac-1'))
    const dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Видалити' }))
    await waitFor(() => {
      expect(screen.queryByTestId('vacancy-delete-vac-1')).not.toBeInTheDocument()
      expect(screen.getByTestId('vacancy-card-vac-2')).toContainElement(
        // eslint-disable-next-line testing-library/no-node-access -- any control of the next card is right
        document.activeElement as HTMLElement,
      )
    })
  })
})

describe('VacancyCard — status action matrix (§4.1.1)', () => {
  beforeEach(() => {
    apiPatch.mockClear()
    apiDelete.mockClear()
  })

  it('DRAFT + 0 applications: delete ENABLED, publish visible, no close/reopen', async () => {
    renderCard(makeVacancy({ status: 'DRAFT', applicationsCount: 0 }))
    expect(screen.getByTestId('vacancy-publish-vac-1')).toBeInTheDocument()
    expect(screen.getByTestId('vacancy-delete-vac-1')).toBeEnabled()
    expect(screen.queryByTestId('vacancy-delete-disabled-vac-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-close-vac-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-reopen-vac-1')).not.toBeInTheDocument()
  })

  it('DRAFT + N applications: delete DISABLED with a Tooltip explaining why', async () => {
    renderCard(makeVacancy({ status: 'DRAFT', applicationsCount: 3 }))
    const btn = screen.getByTestId('vacancy-delete-disabled-vac-1')
    expect(btn).toBeDisabled()
    // Radix Tooltip: fireEvent.focus (not hover — happy-dom doesn't emulate
    // pointer hover reliably) opens it; the tooltip text is rendered TWICE
    // (visible content + visually-hidden accessible span), so use
    // getAllByText, not getByText (which throws on >1 match).
    fireEvent.focus(btn)
    await waitFor(() =>
      expect(screen.getAllByText('Неможливо видалити вакансію з відгуками').length).toBeGreaterThan(
        0,
      ),
    )
  })

  it('PUBLISHED: no delete button (icon or disabled) rendered at all', () => {
    renderCard(makeVacancy({ status: 'PUBLISHED', applicationsCount: 5 }))
    expect(screen.queryByTestId('vacancy-delete-vac-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('vacancy-delete-disabled-vac-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('vacancy-applications-vac-1')).toBeInTheDocument()
    expect(screen.getByTestId('vacancy-close-vac-1')).toBeInTheDocument()
  })

  it('CLOSED + 0 applications: delete ENABLED (task-vacancy-delete-closed)', async () => {
    renderCard(makeVacancy({ status: 'CLOSED', applicationsCount: 0 }))
    expect(screen.getByTestId('vacancy-delete-vac-1')).toBeEnabled()
    expect(screen.queryByTestId('vacancy-delete-disabled-vac-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('vacancy-reopen-vac-1')).toBeInTheDocument()
  })

  it('CLOSED + N applications: delete DISABLED with a Tooltip explaining why', async () => {
    renderCard(makeVacancy({ status: 'CLOSED', applicationsCount: 2 }))
    const btn = screen.getByTestId('vacancy-delete-disabled-vac-1')
    expect(btn).toBeDisabled()
    expect(screen.getByTestId('vacancy-reopen-vac-1')).toBeInTheDocument()
    fireEvent.focus(btn)
    await waitFor(() =>
      expect(screen.getAllByText('Неможливо видалити вакансію з відгуками').length).toBeGreaterThan(
        0,
      ),
    )
  })

  it('CLOSED + 0 applications delete confirm dialog calls DELETE /vacancies/:id', async () => {
    renderCard(makeVacancy({ status: 'CLOSED', applicationsCount: 0 }))
    fireEvent.click(screen.getByTestId('vacancy-delete-vac-1'))
    fireEvent.click(screen.getByTestId('vacancy-delete-confirm-vac-1'))
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/vacancies/vac-1'))
  })

  it('DRAFT delete confirm dialog calls DELETE /vacancies/:id', async () => {
    renderCard(makeVacancy({ status: 'DRAFT', applicationsCount: 0 }))
    fireEvent.click(screen.getByTestId('vacancy-delete-vac-1'))
    fireEvent.click(screen.getByTestId('vacancy-delete-confirm-vac-1'))
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/vacancies/vac-1'))
  })

  it('publish button PATCHes status: PUBLISHED', async () => {
    renderCard(makeVacancy({ status: 'DRAFT' }))
    fireEvent.click(screen.getByTestId('vacancy-publish-vac-1'))
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/vacancies/vac-1', { status: 'PUBLISHED' }),
    )
  })

  it('reopen button (CLOSED) PATCHes status: PUBLISHED', async () => {
    renderCard(makeVacancy({ status: 'CLOSED' }))
    fireEvent.click(screen.getByTestId('vacancy-reopen-vac-1'))
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/vacancies/vac-1', { status: 'PUBLISHED' }),
    )
  })

  it('close button (PUBLISHED) PATCHes status: CLOSED', async () => {
    renderCard(makeVacancy({ status: 'PUBLISHED' }))
    fireEvent.click(screen.getByTestId('vacancy-close-vac-1'))
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/vacancies/vac-1', { status: 'CLOSED' }),
    )
  })
})

// task-vacancy-salary-range — the publish/reopen buttons are disabled (with
// an explanatory Tooltip) when the vacancy has no filled salary range, and
// clicking them does NOT PATCH the status.
describe('VacancyCard — salary-range publish gate (task-vacancy-salary-range)', () => {
  beforeEach(() => {
    apiPatch.mockClear()
  })

  it('DRAFT without a salary range: publish button DISABLED, click does not PATCH', async () => {
    renderCard(
      makeVacancy({
        status: 'DRAFT',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryPeriod: null,
      }),
    )
    const btn = screen.getByTestId('vacancy-publish-vac-1')
    expect(btn).toBeDisabled()
    fireEvent.click(btn)
    expect(apiPatch).not.toHaveBeenCalled()
  })

  it('CLOSED without a salary range: reopen button DISABLED, click does not PATCH', async () => {
    renderCard(
      makeVacancy({
        status: 'CLOSED',
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        salaryPeriod: null,
      }),
    )
    const btn = screen.getByTestId('vacancy-reopen-vac-1')
    expect(btn).toBeDisabled()
    fireEvent.click(btn)
    expect(apiPatch).not.toHaveBeenCalled()
  })

  it('DRAFT WITH a filled salary range: publish button ENABLED', () => {
    renderCard(makeVacancy({ status: 'DRAFT' }))
    expect(screen.getByTestId('vacancy-publish-vac-1')).toBeEnabled()
  })
})

// task-i18n-stage3c-pr2 (AC2, danger "manual plural forms") — the applications
// counter is a <Plural>, not the removed `pluralizeOtklik` helper. Verified
// across the uk plural-category boundaries (one/few/many), not just n=1.
describe('VacancyCard — applications counter pluralization (task-i18n-stage3c-pr2 AC2)', () => {
  it.each([
    [0, '0 відгуків'],
    [1, '1 відгук'],
    [2, '2 відгуки'],
    [5, '5 відгуків'],
    [11, '11 відгуків'],
    [21, '21 відгук'],
  ])('applicationsCount=%i renders "%s"', (applicationsCount, expected) => {
    renderCard(makeVacancy({ applicationsCount }))
    expect(screen.getAllByText(expected).length).toBeGreaterThan(0)
  })
})

// task-i18n-stage3c-pr2 (CI-MUT, fix-round A) — the mobile icon-only buttons'
// `aria-label`s (edit / kebab-menu / close / delete) had no test at all: a
// sighted-only click-and-check pass never needs an accessible name, so these
// four `t\`...\`` literals were free to drift or be blanked without any test
// noticing.
describe('VacancyCard — icon-only button accessible names (CI-MUT, fix-round A)', () => {
  it('mobile edit icon button is named "Редагувати вакансію"', () => {
    renderCard(makeVacancy({ status: 'DRAFT' }))
    expect(screen.getByTestId('vacancy-edit-mobile-vac-1')).toHaveAccessibleName(
      'Редагувати вакансію',
    )
  })

  it('mobile kebab menu is named "Ще дії" when rendered (PUBLISHED)', () => {
    renderCard(makeVacancy({ status: 'PUBLISHED' }))
    expect(screen.getByTestId('vacancy-more-mobile-vac-1')).toHaveAccessibleName('Ще дії')
  })

  it('desktop close button (PUBLISHED) is named "Закрити вакансію"', () => {
    renderCard(makeVacancy({ status: 'PUBLISHED' }))
    expect(screen.getByTestId('vacancy-close-vac-1')).toHaveAccessibleName('Закрити вакансію')
  })

  it('desktop delete button: "Видалити вакансію" when enabled', () => {
    renderCard(makeVacancy({ status: 'DRAFT', applicationsCount: 0 }))
    expect(screen.getByTestId('vacancy-delete-vac-1')).toHaveAccessibleName('Видалити вакансію')
  })

  it('desktop delete button: "Видалити вакансію (недоступно)" when disabled', () => {
    renderCard(makeVacancy({ status: 'DRAFT', applicationsCount: 3 }))
    expect(screen.getByTestId('vacancy-delete-disabled-vac-1')).toHaveAccessibleName(
      'Видалити вакансію (недоступно)',
    )
  })
})
