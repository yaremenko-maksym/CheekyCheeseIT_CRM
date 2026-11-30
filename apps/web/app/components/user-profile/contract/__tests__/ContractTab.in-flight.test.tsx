import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import type { ContractActionBarProps } from '../ContractActionBar'

// QA-L-4: two toolbar clicks a few ms apart must send one request. `isPending` only disables the
// buttons on the next render, so the guard has to be synchronous. The toolbar is stubbed to hand
// back ContractTab's handlers, which are then called twice in the same tick (a real double-click).

type MutateOptions = { onSuccess?: () => void; onSettled?: () => void }

const mutate = vi.fn<(arg: unknown, opts: MutateOptions) => void>()
const mutation = { mutate, isPending: false }
let bar: ContractActionBarProps
let editorOnChange: (val: string) => void

vi.mock('../useEmployeeContract', () => ({
  useEmployeeContract: () => ({
    data: { id: 'contract-uuid', status: 'DRAFT', bodyMarkdown: '# Body', customValues: {} },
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
  ContractEditor: (props: { onChange: (val: string) => void }) => {
    editorOnChange = props.onChange
    return null
  },
}))
vi.mock('../ContractPdfPreview', () => ({ ContractPdfPreview: () => null }))
vi.mock('../ContractFillForm', () => ({ ContractFillForm: () => null }))
vi.mock('@/components/ui/role-select', () => ({ useRoleLabel: () => 'Senior' }))

import { ContractTab } from '../ContractTab'

function renderTab() {
  return render(
    <I18nProvider i18n={i18n}>
      <ContractTab userId="senior-uuid" targetRole="SENIOR" canEdit={true} />
    </I18nProvider>,
  )
}

beforeEach(() => {
  i18n.load('uk', {})
  i18n.activate('uk')
  mutate.mockReset()
})

const actions = [
  ['onMarkReady', () => bar.onMarkReady()],
  ['onRevert', () => bar.onRevert()],
  ['onReset', () => bar.onReset()],
  ['onSave', () => bar.onSave()],
] as const

describe('ContractTab — synchronous in-flight guard on toolbar actions (QA-L-4)', () => {
  it.each(actions)('%s: two synchronous calls send one mutation', (_name, click) => {
    renderTab()
    act(() => editorOnChange('# Edited'))
    click()
    click()
    expect(mutate).toHaveBeenCalledTimes(1)
  })

  it.each(actions)('%s: the guard is released once the request settles', (_name, click) => {
    renderTab()
    act(() => editorOnChange('# Edited'))
    click()
    act(() => mutate.mock.calls[0]?.[1].onSettled?.())
    click()
    expect(mutate).toHaveBeenCalledTimes(2)
  })

  it.each(actions)(
    '%s: success drops the local edit (the editor shows the server body)',
    (_name, click) => {
      renderTab()
      act(() => editorOnChange('# Edited'))
      expect(bar.isDirty).toBe(true)
      click()
      act(() => mutate.mock.calls[0]?.[1].onSuccess?.())
      expect(bar.isDirty).toBe(false)
    },
  )

  it('one in-flight action blocks the others too (any request in flight disables all)', () => {
    renderTab()
    bar.onMarkReady()
    bar.onRevert()
    bar.onReset()
    expect(mutate).toHaveBeenCalledTimes(1)
  })
})
