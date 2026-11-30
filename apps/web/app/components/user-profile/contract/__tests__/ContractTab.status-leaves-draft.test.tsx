import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { toast } from 'sonner'
import type { ContractActionBarProps } from '../ContractActionBar'

// SO7-L-1: a save that loses the race answers 409 and the hook refetches, so the page can turn
// read-only while a local edit is still in state. That edit can no longer be saved — it must be
// dropped, or the "unsaved changes" badge and UserProfileShell's tab-change guard keep prompting
// with no save or discard path, and the read-only editor keeps showing the stale local text.
// The hooks are stubbed so the refetch is just `contractStatus` changing between renders.

type MutateOptions = { onSuccess?: () => void; onSettled?: () => void }

const mutate = vi.fn<(arg: unknown, opts: MutateOptions) => void>()
const mutation = { mutate, isPending: false }
let contractStatus = 'DRAFT'
let editorValue = ''
let editorOnChange: (val: string) => void
let bar: ContractActionBarProps
const onDirtyChange = vi.fn()

vi.mock('../useEmployeeContract', () => ({
  useEmployeeContract: () => ({
    data: {
      id: 'contract-uuid',
      status: contractStatus,
      bodyMarkdown: '# Server body',
      customValues: {},
    },
    isLoading: false,
    error: null,
  }),
  useSaveContractBody: () => mutation,
  useMarkContractReady: () => mutation,
  useRevertContract: () => mutation,
  useResetContractToTemplate: () => mutation,
}))

vi.mock('../ContractActionBar', () => ({
  ContractActionBar: (props: ContractActionBarProps) => {
    bar = props
    return null
  },
}))

vi.mock('../ContractEditor', () => ({
  ContractEditor: (props: { value: string; onChange: (val: string) => void }) => {
    editorValue = props.value
    editorOnChange = props.onChange
    return null
  },
}))

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))
vi.mock('../ContractPdfPreview', () => ({ ContractPdfPreview: () => null }))
vi.mock('../ContractFillForm', () => ({ ContractFillForm: () => null }))
vi.mock('@/components/ui/role-select', () => ({ useRoleLabel: () => 'Senior' }))

import { ContractTab } from '../ContractTab'

function tab() {
  return (
    <I18nProvider i18n={i18n}>
      <ContractTab
        userId="senior-uuid"
        targetRole="SENIOR"
        canEdit={true}
        onDirtyChange={onDirtyChange}
      />
    </I18nProvider>
  )
}

describe('ContractTab — a local edit is dropped when the contract leaves DRAFT (SO7-L-1)', () => {
  beforeEach(() => {
    i18n.load('uk', {})
    i18n.activate('uk')
    contractStatus = 'DRAFT'
    mutate.mockReset()
    onDirtyChange.mockReset()
    vi.mocked(toast.info).mockClear()
  })

  it('post-409 refetch to READY_TO_SIGN drops the edit: not dirty, editor shows the server body', () => {
    const { rerender } = render(tab())
    act(() => editorOnChange('# Unsaved edit'))
    expect(bar.isDirty).toBe(true)
    expect(editorValue).toBe('# Unsaved edit')

    contractStatus = 'READY_TO_SIGN'
    rerender(tab())

    expect(bar.isDirty).toBe(false)
    expect(editorValue).toBe('# Server body')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    // CR8-M-3: the discard is announced, exactly once, with the discard sentence.
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(toast.info).toHaveBeenCalledWith(
      expect.stringContaining('ваші незбережені зміни скасовано'),
    )
  })

  it('a drop with no local edit is silent (an ordinary refetch to a non-DRAFT status)', () => {
    const { rerender } = render(tab())

    contractStatus = 'READY_TO_SIGN'
    rerender(tab())

    expect(bar.isDirty).toBe(false)
    expect(editorValue).toBe('# Server body')
    expect(toast.info).not.toHaveBeenCalled()
  })

  // CR9-L-1: a local body equal to the server body is not an unsaved change (isDirty is false), so
  // leaving DRAFT drops it silently — no "your unsaved changes were discarded" toast.
  it('a local body equal to the server body is dropped silently when the contract leaves DRAFT', () => {
    const { rerender } = render(tab())
    act(() => editorOnChange('# Server body'))
    expect(bar.isDirty).toBe(false)

    contractStatus = 'READY_TO_SIGN'
    rerender(tab())

    expect(bar.isDirty).toBe(false)
    expect(editorValue).toBe('# Server body')
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a refetch that stays DRAFT keeps the edit (nothing is lost on an ordinary refetch)', () => {
    const { rerender } = render(tab())
    act(() => editorOnChange('# Unsaved edit'))

    rerender(tab())

    expect(bar.isDirty).toBe(true)
    expect(editorValue).toBe('# Unsaved edit')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a transition INTO DRAFT keeps an edit present at that moment (the drop is only for leaving DRAFT)', () => {
    contractStatus = 'READY_TO_SIGN'
    const { rerender } = render(tab())
    act(() => editorOnChange('# Edit present at the transition'))

    contractStatus = 'DRAFT'
    rerender(tab())

    expect(bar.isDirty).toBe(true)
    expect(editorValue).toBe('# Edit present at the transition')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  })
})
