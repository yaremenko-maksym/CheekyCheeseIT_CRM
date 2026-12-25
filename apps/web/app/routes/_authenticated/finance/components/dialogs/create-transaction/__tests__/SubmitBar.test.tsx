/** What became of the last send, and the bar with the one next step. */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { draft, http, noAnswer } from '../../../../__tests__/draft-fixtures'
import { isUnresolved, type CreateDraft } from '../../../../create-drafts'
import { OfflineWriteError, SessionUncheckedError } from '../../../../row-writes'
import { OutcomeAlert, SubmitBar } from '../SubmitBar'

const onPrimary = vi.fn()
const onDiscard = vi.fn()
const bar = (d?: CreateDraft, finePointer = false, isHeld = false) => (
  <>
    {d && isUnresolved(d) && <OutcomeAlert draft={d} />}
    <SubmitBar
      draft={d}
      isHeld={isHeld}
      finePointer={finePointer}
      onPrimary={onPrimary}
      onDiscard={onDiscard}
    />
  </>
)
const show = (d?: CreateDraft, finePointer?: boolean) =>
  render(bar(d, finePointer), { wrapper: I18nTestProvider })
const ON_RECORD =
  'Транзакцію не збереженоЗарплату не збережено: для цього співробітника й місяця вже є запис з іншими даними. Наявний запис в обліку залишається без змін.'
const submit = () => screen.getByTestId('create-transaction-submit')
const discard = () => screen.queryByTestId('create-transaction-discard-draft')
const alert = () => screen.queryByRole('alert')

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
})

describe('SubmitBar', () => {
  it('a new form: «Зберегти» alone', () => {
    show()
    expect(submit()).toHaveAccessibleName('Зберегти')
    expect(submit()).toHaveAttribute('aria-disabled', 'false')
    expect(submit()).toHaveAttribute('aria-busy', 'false')
    expect(discard()).toBeNull()
    expect(alert()).toBeNull()
    expect(screen.queryByTestId('create-transaction-submit-icon')).toBeNull()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    fireEvent.click(submit())
    expect(onPrimary).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a new form', undefined, 'Зберегти'],
    ['a refused draft', draft({ phase: 'failed', error: http(400) }), 'Повторити збереження'],
    ['a lost draft', draft({ phase: 'unknown', error: noAnswer() }), 'Надіслати ще раз'],
  ])('%s behind another create: the same label, busy, still focusable', (_what, d, label) => {
    const view = show(d)
    submit().focus()
    view.rerender(bar(d, false, true))
    expect(submit()).toHaveAccessibleName(label)
    expect(submit()).toHaveAttribute('aria-disabled', 'true')
    expect(submit()).toHaveAttribute('aria-busy', 'true')
    expect(submit()).toHaveFocus()
    expect(screen.getByTestId('create-transaction-spinner')).toBeInTheDocument()
    // Nothing of this form is on its way yet, so both places say what it waits for.
    expect(screen.getAllByText('Спершу завершиться попереднє збереження.')).toHaveLength(2)
    expect(screen.getByRole('status')).toHaveTextContent('Спершу завершиться попереднє збереження.')
    // The draft itself is at rest, so it may still be deleted.
    expect(discard()?.getAttribute('aria-disabled')).toBe(d && 'false')
    view.rerender(bar(d))
    expect(submit()).toHaveAttribute('aria-disabled', 'false')
    expect(screen.queryByText('Спершу завершиться попереднє збереження.')).toBeNull()
  })

  it.each([
    [
      'refused',
      draft({ phase: 'failed', error: http(500) }),
      'Повторити збереження',
      'rotate-cw',
      /^Транзакцію не збережено./,
    ],
    [
      'offline',
      draft({ phase: 'failed', error: new OfflineWriteError() }),
      'Повторити збереження',
      'rotate-cw',
      'Транзакцію не надісланоНемає з’єднання. Нічого не збережено; сума й чек залишились у формі.',
    ],
    [
      'no answer',
      draft({ phase: 'unknown', error: noAnswer() }),
      'Надіслати ще раз',
      'send',
      'Невідомо, чи транзакцію збереженоВідповідь не надійшла. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.',
    ],
    [
      'a server error with a reason, for a key that is kept',
      draft({
        type: 'EXPENSE',
        phase: 'unknown',
        error: http(500, {
          statusCode: 500,
          code: 'FINANCE_TRANSACTION_NOT_FOUND',
          params: {},
          message: 'Failed',
        }),
      }),
      'Надіслати ще раз',
      'send',
      'Невідомо, чи транзакцію збереженоСервер повідомив про помилку. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.',
    ],
    [
      'a server error without a reason',
      draft({ phase: 'unknown', error: http(500) }),
      'Надіслати ще раз',
      'send',
      'Невідомо, чи транзакцію збереженоСервер повідомив про помилку. Надішліть ще раз: якщо транзакцію вже збережено, друга не з’явиться.',
    ],
    [
      'a repeat of a lost send that the server refuses',
      draft({
        phase: 'unknown',
        error: http(400, {
          statusCode: 400,
          code: 'FINANCE_SALARY_RECEIVER_ARCHIVED',
          params: {},
          message: 'Failed',
        }),
      }),
      'Надіслати ще раз',
      'send',
      /^Невідомо, чи транзакцію збереженоОтримувача заархівовано\. Створити зарплату не можнаПовторне надсилання відхилено\. Перша спроба могла зберегтися, тому спершу перевірте список\.$/,
    ],
    [
      'a resend that did not go: the sign-in was not checked',
      draft({ phase: 'unknown', error: new SessionUncheckedError() }),
      'Надіслати ще раз',
      'send',
      'Невідомо, чи транзакцію збереженоНе вдалося перевірити вхід, тому нічого не надіслано. Спробуйте ще раз.',
    ],
    [
      'a correction that did not go: the sign-in was not checked',
      draft({ phase: 'failed', error: new SessionUncheckedError() }),
      'Повторити збереження',
      'rotate-cw',
      'Транзакцію не надісланоНе вдалося перевірити вхід, тому нічого не надіслано. Спробуйте ще раз.',
    ],
  ])('%s: says so and names the next step', (_name, d, label, icon, text) => {
    show(d)
    expect(submit()).toHaveAccessibleName(label)
    expect(screen.getByTestId('create-transaction-submit-icon')).toHaveClass(`lucide-${icon}`)
    expect(alert()).toHaveTextContent(text)
    fireEvent.click(discard()!)
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })

  it('its own send on the way says «Зберігаємо», not that it waits for another', () => {
    render(bar(draft({ phase: 'saving' }), false, true), { wrapper: I18nTestProvider })
    expect(screen.getByRole('status')).toHaveTextContent('Зберігаємо')
    expect(screen.queryByText('Спершу завершиться попереднє збереження.')).toBeNull()
  })

  it('a salary whose key is taken offers only to delete the draft', () => {
    const error = http(409, {
      statusCode: 409,
      code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
      params: {},
      message: 'Not saved',
    })
    show(draft({ phase: 'failed', error }))
    expect(screen.queryByTestId('create-transaction-submit')).toBeNull()
    fireEvent.click(discard()!)
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'DELETED_PART',
      'Транзакцію не збереженоЦю зарплату вже було збережено, а потім видалено. Нового запису не створено. Якщо її потрібно записати знову, видаліть чернетку й додайте нову транзакцію.',
    ],
    ['INTENT_MISMATCH', ON_RECORD],
    ['LEGACY_INTENT_UNKNOWN', ON_RECORD],
    [undefined, ON_RECORD],
  ])(
    'a salary refused for good, reason %s: names only the cause the answer gives',
    (reason, text) => {
      const error = http(409, {
        statusCode: 409,
        code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
        params: {},
        message: 'Not saved',
        reason,
      })
      show(draft({ phase: 'failed', error }))
      expect(alert()).toHaveTextContent(text)
    },
  )

  it('comes into view by the shortest way', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    show(draft({ phase: 'failed', error: http(400) }))
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    expect(scroll.mock.contexts).toEqual([alert()])
    scroll.mockRestore()
  })

  it.each(['failed', 'unknown'] as const)('%s is told apart by colour', (phase) => {
    show(draft({ phase, error: noAnswer() }))
    const tone = phase === 'unknown' ? 'amber-300' : 'destructive'
    expect(screen.getByTestId('create-transaction-outcome-icon')).toHaveClass(`text-${tone}`)
    expect(alert()!.className).toContain(`border-${tone}/`)
  })

  it.each(['saving', 'saved'] as const)(
    'a first send, %s: the label stays, it is busy',
    (phase) => {
      show(draft({ phase }))
      expect(submit()).toHaveAccessibleName('Зберегти')
      expect(submit()).toHaveAttribute('aria-disabled', 'true')
      expect(submit()).toHaveAttribute('aria-busy', 'true')
      expect(screen.getByTestId('create-transaction-spinner')).toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent('Зберігаємо')
      expect(alert()).toBeNull()
      expect(discard()).toBeNull()
    },
  )

  it('a resend keeps the buttons the tap found; they do nothing meanwhile', () => {
    const view = show(draft({ phase: 'unknown', error: noAnswer() }))
    view.rerender(bar(draft({ phase: 'unknown', error: noAnswer(), isChecking: true })))
    expect(submit()).toHaveAccessibleName('Надіслати ще раз')
    expect(submit()).toHaveAttribute('aria-disabled', 'true')
    expect(submit()).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('create-transaction-spinner')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^Перевіряємо вхід$/)
    view.rerender(bar(draft({ phase: 'saving' })))
    expect(screen.getByRole('status')).toHaveTextContent(/^Зберігаємо$/)
    expect(submit()).toHaveAccessibleName('Надіслати ще раз')
    expect(alert()).toBeNull()
    expect(discard()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(discard()!)
    expect(onDiscard).not.toHaveBeenCalled()
    view.rerender(bar(draft({ phase: 'failed', error: http(500) })))
    expect(submit()).toHaveAccessibleName('Повторити збереження')
    expect(discard()).toHaveAttribute('aria-disabled', 'false')
  })

  it.each([true, false])('the key hint stands under a fine pointer only: %s', (fine) => {
    show(undefined, fine)
    expect(screen.queryAllByText('⌘↵')).toHaveLength(fine ? 1 : 0)
  })
})
