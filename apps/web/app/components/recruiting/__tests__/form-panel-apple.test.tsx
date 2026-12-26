/** The keys of the form on an Apple keyboard: the tests of the rest run as on Linux. */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { FormPanel } from '../FormPanel'

vi.mock('@/lib/shortcuts', async (original) => ({
  ...(await original<typeof import('@/lib/shortcuts')>()),
  IS_APPLE: true,
}))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useDeviceClass: () => 'desktop',
  useMediaQuery: () => true,
}))
vi.mock('@/hooks/use-leave-guard', () => ({ useLeaveGuard: () => ({ status: 'idle' }) }))

beforeEach(() => loadCatalog('uk'))

it('names ⌘↵, and ⌘ with Enter sends the form where Ctrl does not', () => {
  const onSubmit = vi.fn()
  render(
    <FormPanel
      open
      title="Form"
      description="About"
      dirty={false}
      writer={{ state: undefined, blocked: false, check: vi.fn() }}
      submitLabel="Save"
      testId="p"
      onSubmit={onSubmit}
      onClose={vi.fn()}
      onSettled={vi.fn()}
    >
      <input aria-label="Name" />
    </FormPanel>,
    { wrapper: I18nTestProvider },
  )
  expect(screen.getByTestId('p-submit')).toHaveTextContent(/^Save⌘↵$/)
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', ctrlKey: true })
  expect(onSubmit).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', metaKey: true })
  expect(onSubmit).toHaveBeenCalledTimes(1)
})
