/**
 * When the interview detail refuses to close or switch (a running save or delete, the unsaved
 * question, an open recording or its nested dialog), where the focus goes on a mode switch, and
 * what the detail asks of the responsive sheet. The recording parts are stubs: only their open
 * state matters here.
 */
import { createRef } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InterviewDto } from '@crm/shared'
import type { ResponsiveSheetProps } from '@/components/ui/responsive-sheet'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const sheet = vi.hoisted(() => ({ props: null as ResponsiveSheetProps | null }))

vi.mock('@/hooks/use-device-class', () => ({ useDeviceClass: () => 'desktop' }))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

vi.mock('@/lib/axios', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: [] }), patch: vi.fn(), delete: vi.fn() },
}))

vi.mock('@/components/ui/responsive-sheet', () => ({
  ResponsiveSheet: (props: ResponsiveSheetProps) => {
    sheet.props = props
    return (
      <div role="dialog">
        {props.children}
        {props.footer}
      </div>
    )
  },
}))

vi.mock('../RecordingSummarySection', () => ({
  RecordingSummarySection: ({ onOpenRecording }: { onOpenRecording: (id: string) => void }) => (
    <button type="button" onClick={() => onOpenRecording('rec-1')}>
      open recording
    </button>
  ),
}))

vi.mock('../RecordingDetailDialog', () => ({
  RecordingDetailDialog: ({
    open,
    onOpenChange,
    onNestedDialogStateChange,
  }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    onNestedDialogStateChange?: (open: boolean) => void
  }) => (
    <div>
      {open && (
        <button type="button" onClick={() => onOpenChange(false)}>
          close recording
        </button>
      )}
      <button type="button" onClick={() => onNestedDialogStateChange?.(true)}>
        open nested
      </button>
    </div>
  ),
}))

import { api } from '@/lib/axios'
import {
  InterviewDetailSheet,
  type InterviewDetailSheetProps,
  type LeaveInterviewDetail,
} from '../InterviewDetailSheet'

const INTERVIEW = {
  id: '00000000-0000-4000-8000-0000000000c1',
  seniorId: '00000000-0000-4000-8000-0000000000a1',
  seniorName: 'Anna',
  hrName: null,
  companyName: 'Acme',
  vacancyUrl: null,
  callUrl: null,
  notesDomain: null,
  notesTechStack: null,
  notesTeamSize: null,
  notesBenefits: null,
  notesPaymentType: null,
  notesSalaryReview: null,
  notesCorpTech: null,
  notesGeneral: null,
  stage: 'TECH_INTERVIEW',
  position: 0,
  createdAt: '2026-11-14T10:00:00.000Z',
} as unknown as InterviewDto

type Options = Partial<Omit<InterviewDetailSheetProps, 'interview' | 'boardQueryKey'>>

function setup(options: Options = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const leaveRef = createRef<LeaveInterviewDetail>()
  const props = {
    presentation: 'inline' as const,
    onClose: vi.fn(),
    onStageClick: vi.fn(),
    showSenior: true,
    canEdit: true,
    canMove: false,
    canDelete: true,
    canViewRecordings: false,
    leaveRef,
    ...options,
  }
  const tree = (next: Options = {}) => (
    <QueryClientProvider client={qc}>
      <button type="button">Outside</button>
      <InterviewDetailSheet
        interview={INTERVIEW}
        boardQueryKey={['interviews', INTERVIEW.seniorId]}
        {...props}
        {...next}
      />
    </QueryClientProvider>
  )
  const view = render(tree(), { wrapper: I18nTestProvider })
  const next = vi.fn()
  const leave = (run: () => void = next) => act(() => leaveRef.current?.(run))
  return {
    props,
    next,
    leave,
    rerender: (more: Options) => view.rerender(tree(more)),
    user: userEvent.setup(),
  }
}

async function typeIntoForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
  await user.type(await screen.findByRole('textbox', { name: 'Компанія' }), ' Labs')
}

beforeEach(async () => {
  await loadCatalog('uk')
  sheet.props = null
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.delete).mockReset()
})

describe('InterviewDetailSheet — what it refuses while busy', () => {
  it('a running save locks «Скасувати» and «Закрити» and ignores a switch', async () => {
    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}))
    const { user, leave, next } = setup()
    await typeIntoForm(user)
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    expect(await screen.findByRole('button', { name: 'Збереження…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Скасувати' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Закрити' })).toBeDisabled()
    leave()
    expect(next).not.toHaveBeenCalled()
    expect(screen.queryByTestId('confirm-unsaved-dialog')).not.toBeInTheDocument()
  })

  it('a running delete ignores a switch', async () => {
    vi.mocked(api.delete).mockReturnValue(new Promise(() => {}))
    const { user, leave, next } = setup()
    await user.click(await screen.findByRole('button', { name: 'Видалити співбесіду' }))
    const confirm = await screen.findByTestId('confirm-delete-dialog')
    await user.click(within(confirm).getByRole('button', { name: 'Видалити' }))
    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    leave()
    expect(next).not.toHaveBeenCalled()
  })

  it('a second switch while the unsaved question is open does not replace the first', async () => {
    const { user, leave, next } = setup()
    await typeIntoForm(user)
    leave()
    const confirm = await screen.findByTestId('confirm-unsaved-dialog')
    const later = vi.fn()
    leave(later)
    await user.click(within(confirm).getByTestId('discard-button'))
    expect(next).toHaveBeenCalledTimes(1)
    expect(later).not.toHaveBeenCalled()
  })

  it('an open recording ignores a switch until it closes', async () => {
    const { user, leave, next } = setup({ canViewRecordings: true })
    await user.click(await screen.findByRole('button', { name: 'open recording' }))
    leave()
    expect(next).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'close recording' }))
    leave()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('a dialog opened from the recording ignores a switch', async () => {
    const { user, leave, next } = setup()
    await user.click(await screen.findByRole('button', { name: 'open nested' }))
    leave()
    expect(next).not.toHaveBeenCalled()
  })

  it('a gone card closes a clean edit form', async () => {
    const { user, props, rerender } = setup()
    await user.click(await screen.findByRole('button', { name: 'Редагувати' }))
    await screen.findByRole('textbox', { name: 'Компанія' })
    rerender({ gone: true })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('InterviewDetailSheet — the focus', () => {
  it('the content takes focus by script only, never by Tab', async () => {
    setup()
    expect(await screen.findByTestId('interview-detail-sheet')).toHaveAttribute('tabindex', '-1')
  })

  it('opening the inline panel leaves the focus where it was', async () => {
    setup()
    expect(await screen.findByTestId('interview-detail-sheet')).not.toHaveFocus()
  })

  it('a mode switch does not take the focus from a control the user moved to', async () => {
    let finish: (value: unknown) => void = () => {}
    vi.mocked(api.patch).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const { user } = setup()
    await typeIntoForm(user)
    await user.click(screen.getByRole('button', { name: 'Зберегти' }))
    const outside = screen.getByRole('button', { name: 'Outside' })
    act(() => outside.focus())
    await act(async () => finish({ data: { ...INTERVIEW, companyName: 'Acme Labs' } }))
    expect(await screen.findByRole('button', { name: 'Редагувати' })).toBeInTheDocument()
    expect(outside).toHaveFocus()
  })
})

describe('InterviewDetailSheet — the inline panel and the sheet', () => {
  it('the read view has no footer strip under the content', async () => {
    setup()
    const aside = await screen.findByRole('complementary', { name: 'Співбесіда' })
    // eslint-disable-next-line testing-library/no-node-access -- the footer strip has no role, name or testid
    expect(aside.lastElementChild).toContainElement(screen.getByTestId('interview-detail-sheet'))
  })

  it('the phone sheet opens at full height', async () => {
    setup({ presentation: 'sheet' })
    await screen.findByTestId('interview-detail-sheet')
    expect(sheet.props?.detents).toEqual(['full'])
  })

  it('the sheet reporting itself open closes nothing; reporting closed asks to close', async () => {
    const { props } = setup({ presentation: 'sheet' })
    await screen.findByTestId('interview-detail-sheet')
    act(() => sheet.props?.onOpenChange(true))
    expect(props.onClose).not.toHaveBeenCalled()
    act(() => sheet.props?.onOpenChange(false))
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})
