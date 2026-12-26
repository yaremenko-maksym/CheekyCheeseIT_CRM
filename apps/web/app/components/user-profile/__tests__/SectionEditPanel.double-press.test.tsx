/** Presses that follow the one that asked: a question answers nobody who has not read it. */
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SectionEditPanel } from '../SectionEditPanel'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

const send = vi.fn()
const onClose = vi.fn()

function Host() {
  const [text, setText] = useState('')
  return (
    <SectionEditPanel
      title="Редагувати команду"
      name="Редагувати команду"
      dialog={{ description: 'Команда', testId: 'the-form' }}
      dirty={text !== ''}
      issues={{}}
      prepare={() => ({
        target: 'double-press',
        send,
        saved: msg`Зміни збережено`,
        refresh: [],
        money: [{ field: 'share', label: msg`Частка`, was: '40 %', now: '50 %' }],
      })}
      onClose={onClose}
    >
      <input aria-label="Поле" value={text} onChange={(e) => setText(e.target.value)} />
    </SectionEditPanel>
  )
}
const START = 1_800_000_000_000
let now = START
const press = (testId: string) => fireEvent.click(screen.getByTestId(testId))

beforeEach(async () => {
  vi.clearAllMocks()
  send.mockResolvedValue({})
  now = START
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await loadCatalog('uk')
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <Host />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByLabelText('Поле'), { target: { value: '50' } })
})
afterEach(() => vi.restoreAllMocks())

it('a second way out over the question about money asks nothing', () => {
  press('the-form-submit')
  press('user-dialog-cancel')
  expect(screen.getByTestId('user-dialog-money-confirm')).toBeInTheDocument()
  expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
  now += 5_000
  press('user-dialog-cancel')
  expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
})

it('the question about money stays under a double press on «Зберегти», then takes its answer', async () => {
  press('the-form-submit')
  now += 450
  press('user-dialog-money-confirm-safe')
  expect(screen.getByTestId('user-dialog-money-confirm')).toBeInTheDocument()
  now += 50
  press('user-dialog-money-confirm-safe')
  await waitFor(() => expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull())
  // The rest of a double press on the way back closes nothing either.
  press('user-dialog-cancel')
  expect(screen.queryByTestId('user-dialog-leave')).toBeNull()
  now += 500
  press('user-dialog-cancel')
  expect(screen.getByTestId('user-dialog-leave')).toBeInTheDocument()
  expect(send).not.toHaveBeenCalled()
})
