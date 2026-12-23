/**
 * manager-role plan PR 3b part 4 — `canEdit` on the interview sheet.
 *
 * A MANAGER reading a board whose senior is not exclusively his may open a
 * card, but the API refuses his PATCH. So the read view offers no «Редагувати»:
 * a 403 is never the only gate he meets. An editor gets the form behind it.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

vi.mock('../RecordingSummarySection', () => ({
  RecordingSummarySection: () => <section data-testid="recordings-section" />,
}))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

import { api } from '@/lib/axios'
import { InterviewDetailSheet } from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  companyName: 'Acme',
  vacancyUrl: null,
  stage: 'SUBMITTED',
  position: 0,
  createdAt: '2026-11-14T10:00:00.000Z',
} as unknown as InterviewDto

function renderSheet(canEdit = true, canViewRecordings = true, over: Partial<InterviewDto> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <InterviewDetailSheet
        interview={{ ...INTERVIEW, ...over }}
        boardQueryKey={['interviews', INTERVIEW.seniorId]}
        presentation="sheet"
        onClose={vi.fn()}
        onStageClick={vi.fn()}
        showSenior
        canEdit={canEdit}
        canMove={false}
        canDelete={false}
        canViewRecordings={canViewRecordings}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
})

describe('InterviewDetailSheet — canEdit', () => {
  it('an editor opens the form: fields enabled and a Save button', async () => {
    renderSheet()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Редагувати' }))
    expect(await screen.findByDisplayValue('Acme')).toBeEnabled()
    expect(screen.getByRole('combobox')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Зберегти' })).toBeInTheDocument()
  })

  it('read-only: no «Редагувати», no field and no Save button', async () => {
    renderSheet(false)
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Редагувати' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Зберегти' })).not.toBeInTheDocument()
  })

  it('Save stays disabled until a field changes, then sends the update', async () => {
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    renderSheet()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
    const company = await screen.findByDisplayValue('Acme')
    const save = screen.getByRole('button', { name: 'Зберегти' })
    expect(save).toBeDisabled()
    await user.type(company, ' Labs')
    expect(save).toBeEnabled()
    await user.click(save)
    expect(api.patch).toHaveBeenCalledTimes(1)
    // the request is still in flight: the button says so and stays locked
    expect(await screen.findByRole('button', { name: 'Збереження…' })).toBeDisabled()
  })
})

describe('InterviewDetailSheet — canViewRecordings', () => {
  it('shows the recordings section in the read view', async () => {
    renderSheet()
    expect(await screen.findByTestId('recordings-section')).toBeInTheDocument()
  })

  it('hides it when the viewer may not read recordings', async () => {
    renderSheet(true, false)
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryByTestId('recordings-section')).not.toBeInTheDocument()
  })
})

describe('InterviewDetailSheet — the re-submitted mark (backlog 468)', () => {
  it.each([
    ['ARCHIVED', true, true],
    ['ARCHIVED', false, false],
    ['SUBMITTED', true, false],
  ] as const)('stage %s, mark %s: shown = %s', async (stage, resubmitted, shown) => {
    renderSheet(true, true, { stage, resubmitted })
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeInTheDocument()
    expect(screen.queryAllByText('Подано повторно')).toHaveLength(shown ? 1 : 0)
  })
})
