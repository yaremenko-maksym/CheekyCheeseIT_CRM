/** The section form as a centred dialog (teams.md, Edits): the same guards, its own words. */
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { msg } from '@lingui/core/macro'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SectionEditPanel } from '../SectionEditPanel'

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

const setWidth = (width: number) =>
  (
    window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }
  ).happyDOM.setViewport({ width })

const send = vi.fn()
const onClose = vi.fn()

function Host() {
  const [text, setText] = useState('')
  return (
    <SectionEditPanel
      title="Змінити сеньйора"
      name="Змінити сеньйора"
      dialog={{ description: 'Поточний піде', testId: 'the-form', save: 'Змінити' }}
      dirty={text !== ''}
      issues={{}}
      prepare={() => ({ target: `t ${text}`, send, saved: msg`Зміни збережено`, refresh: [] })}
      onClose={onClose}
    >
      <input aria-label="Поле" value={text} onChange={(e) => setText(e.target.value)} />
    </SectionEditPanel>
  )
}
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>
        <Host />
      </I18nTestProvider>
    </QueryClientProvider>,
  )

beforeEach(async () => {
  vi.clearAllMocks()
  send.mockResolvedValue({})
  await loadCatalog('uk')
  setWidth(1280)
})

describe.each([375, 768, 1280])('the section form as a dialog at %i px', (width) => {
  beforeEach(() => setWidth(width))

  it('says its own words and sends one request', async () => {
    let answer = (_: object) => {}
    send.mockReturnValue(
      new Promise<object>((resolve) => {
        answer = resolve
      }),
    )
    show()
    const dialog = await screen.findByRole('dialog', { name: 'Змінити сеньйора' })
    expect(within(dialog).getByText('Поточний піде')).toBeTruthy()
    expect(within(dialog).getByTestId('the-form')).toBeTruthy()
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Поле'), 'а')
    await user.dblClick(screen.getByTestId('the-form-submit'))
    expect(screen.getByTestId('the-form-submit').textContent).toBe('Змінити')
    expect(send).toHaveBeenCalledOnce()
    answer({})
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(send).toHaveBeenCalledOnce()
  })

  it('«Скасувати» asks once something was typed and just closes before that', async () => {
    show()
    const user = userEvent.setup()
    const cancel = await screen.findByTestId('user-dialog-cancel')
    expect(cancel.textContent).toBe('Скасувати')
    await user.type(screen.getByLabelText('Поле'), 'а')
    await user.click(cancel)
    expect(onClose).not.toHaveBeenCalled()
    await user.click(await screen.findByTestId('user-dialog-leave-safe'))
    await user.clear(screen.getByLabelText('Поле'))
    await user.click(screen.getByTestId('user-dialog-cancel'))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('the section form as a dialog', () => {
  it('while it saves the button keeps its label and its focus, and leaving names the list', async () => {
    send.mockReturnValue(new Promise(() => {}))
    show()
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Поле'), 'б')
    const submit = screen.getByTestId('the-form-submit')
    await user.click(submit)
    await waitFor(() => expect(submit.getAttribute('aria-busy')).toBe('true'))
    expect(submit.textContent).toBe('Змінити')
    expect(submit).toHaveFocus()
    await user.click(screen.getByTestId('user-dialog-cancel'))
    // The list, not a profile, is where a team shows whether it was saved.
    expect(
      await screen.findByText(
        'Запит ще виконується, закриття його не скасує. Згодом перевірте список.',
      ),
    ).toBeTruthy()
  })

  it('the save keys in a field send it', async () => {
    show()
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Поле'), 'в')
    await user.keyboard('{Control>}{Enter}{/Control}{Meta>}{Enter}{/Meta}')
    await waitFor(() => expect(send).toHaveBeenCalledOnce())
  })
})
