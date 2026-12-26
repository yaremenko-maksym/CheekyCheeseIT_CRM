import type { ComponentProps, ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Briefcase } from 'lucide-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectWriter } from '@/hooks/use-object-writer'
import type { CheckResult } from '@/lib/object-writes'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const env = vi.hoisted(() => ({
  queries: new Set<string>(),
  leave: { status: 'idle' } as {
    status: string
    proceed?: () => void
    reset?: () => void
  },
  guarded: vi.fn(),
}))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<typeof import('@/hooks/use-device-class')>()),
  useMediaQuery: (query: string) => env.queries.has(query),
}))
vi.mock('@/hooks/use-leave-guard', () => ({
  useLeaveGuard: (active: boolean) => {
    env.guarded(active)
    return env.leave
  },
}))

import { FINE_POINTER_QUERY } from '@/hooks/use-device-class'
import { ConfirmCard, Facts } from '../ConfirmCard'
import { FilterChips } from '../FilterChips'
import { FormPanel } from '../FormPanel'
import { DOCK_QUERY } from '../SidePanel'
import { PendingButton } from '../PendingButton'
import { isRefusal, LoadFailure, StaleNotice, StateBlock } from '../ScreenStates'
import { UnansweredWrite } from '../UnansweredWrite'

const show = (ui: ReactElement) => {
  const wrap = (node: ReactElement) => <I18nTestProvider>{node}</I18nTestProvider>
  const view = render(wrap(ui))
  return { rerender: (node: ReactElement) => view.rerender(wrap(node)) }
}
const writer = (over: Partial<ObjectWriter> = {}): ObjectWriter => ({
  state: undefined,
  blocked: false,
  check: vi.fn(async (): Promise<CheckResult> => 'saved'),
  ...over,
})

beforeEach(async () => {
  await loadCatalog('uk')
  env.queries.clear()
  env.leave = { status: 'idle' }
  env.guarded.mockReset()
})

describe('PendingButton', () => {
  it.each([
    [{}, null, null, 1],
    [{ pending: true }, 'true', 'true', 0],
    [{ blocked: true }, null, 'true', 0],
  ])('%j', (props, busy, disabled, presses) => {
    const onClick = vi.fn()
    show(
      <PendingButton {...props} onClick={onClick}>
        Save
      </PendingButton>,
    )
    const button = screen.getByRole('button', { name: 'Save' })
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(presses)
    expect(button.getAttribute('aria-busy')).toBe(busy)
    expect(button.getAttribute('aria-disabled')).toBe(disabled)
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('type', 'button')
  })
})

describe('ConfirmCard', () => {
  const card = (over: Partial<ComponentProps<typeof ConfirmCard>> = {}) => {
    const props = { onBack: vi.fn(), onAct: vi.fn(), ...over }
    show(<ConfirmCard open title="Sure?" description="It stays." act="Do" testId="q" {...props} />)
    return props
  }

  it('asks by name and stays open after the act: the caller closes it', () => {
    const { onAct, onBack } = card()
    expect(screen.getByRole('alertdialog', { name: 'Sure?' })).toHaveAccessibleDescription(
      'It stays.',
    )
    expect(screen.getByTestId('q-back')).toHaveTextContent('Скасувати')
    for (const button of screen.getAllByRole('button')) {
      expect(button).not.toHaveAttribute('aria-disabled')
      expect(button).not.toHaveAttribute('aria-busy')
      expect(button).toHaveClass('min-h-11')
    }
    fireEvent.click(screen.getByTestId('q-act'))
    expect(onAct).toHaveBeenCalledTimes(1)
    expect(onBack).not.toHaveBeenCalled()
  })

  it('Escape and the way back are one', () => {
    const { onBack } = card({ back: 'No' })
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'No' }))
    expect(onBack).toHaveBeenCalledTimes(2)
  })

  it('while pending nothing can be pressed or closed', () => {
    const { onAct, onBack } = card({ pending: true, actTestId: 'own' })
    const act = screen.getByTestId('own')
    expect(act).toHaveAttribute('aria-busy', 'true')
    expect(act).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('q-back')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(act)
    fireEvent.click(screen.getByTestId('q-back'))
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(onAct).not.toHaveBeenCalled()
    expect(onBack).not.toHaveBeenCalled()
  })

  it.each([true, undefined])(
    'destructive %s: the action is red, the way back is the strong one',
    (on) => {
      card(on ? { destructive: true } : {})
      expect(screen.getByTestId('q-act').classList.contains('text-red-400')).toBe(on === true)
      expect(screen.getByTestId('q-back').classList.contains('font-semibold')).toBe(on === true)
    },
  )

  it('facts are terms with their values', () => {
    show(<Facts rows={[{ label: 'Status', value: 'Open' }]} />)
    expect(screen.getByRole('term')).toHaveTextContent('Status')
    expect(screen.getByRole('definition')).toHaveTextContent('Open')
  })
})

describe('FilterChips', () => {
  it.each([true, false])('desk %s: a named group of radios with counts', (desk) => {
    const onChange = vi.fn()
    show(
      <FilterChips
        label="Status"
        options={[
          { value: 'A', label: 'All', count: 3 },
          { value: 'B', label: 'New', count: null },
        ]}
        value="A"
        onChange={onChange}
        desk={desk}
        testId="f"
      />,
    )
    const group = screen.getByRole('radiogroup', { name: 'Status' })
    expect(group).toBe(screen.getByTestId('f'))
    const [all, fresh] = within(group).getAllByRole('radio')
    expect(all).toBeChecked()
    expect(fresh).not.toBeChecked()
    expect(all).toHaveAttribute('name', fresh!.getAttribute('name'))
    expect(screen.getByTestId('f-A')).toHaveTextContent('All3')
    expect(screen.getByTestId('f-B')).toHaveTextContent(/^New$/)
    fireEvent.click(fresh!)
    expect(onChange).toHaveBeenCalledWith('B')
  })
})

describe('ScreenStates', () => {
  const Icon = ((props: object) => (
    <Briefcase {...props} data-testid="icon" />
  )) as unknown as typeof Briefcase

  it('a block is announced only when it reports a failure', () => {
    const { rerender } = show(<StateBlock icon={Icon} testId="b" title="Empty" />)
    expect(screen.getByTestId('b')).not.toHaveAttribute('data-area')
    rerender(<StateBlock area icon={Icon} testId="b" title="Empty" />)
    expect(screen.getByTestId('b')).toHaveAttribute('data-area', 'true')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('icon')).toHaveClass('text-muted-foreground')
    rerender(<StateBlock failed icon={Icon} testId="b" title="Broken" text="Why" />)
    expect(screen.getByRole('alert')).toHaveTextContent('BrokenWhy')
    expect(screen.getByTestId('icon')).toHaveClass('text-destructive')
  })

  const failure = (over: Partial<ComponentProps<typeof LoadFailure>> = {}) => {
    const onRetry = vi.fn()
    show(
      <LoadFailure
        title="Not loaded"
        error={null}
        online
        busy={false}
        onRetry={onRetry}
        testId="x"
        {...over}
      />,
    )
    return onRetry
  }
  const refused = { isAxiosError: true, response: { status: 403 } }

  it('a refusal, no connection and a failure each have their own words', () => {
    expect(isRefusal(refused)).toBe(true)
    expect(isRefusal({ isAxiosError: true, response: { status: 404 } })).toBe(false)
    failure({ error: refused, online: false, testId: 'refused' })
    failure({ online: false, testId: 'offline' })
    const onRetry = failure({ testId: 'failed' })
    expect(screen.getByTestId('refused')).toHaveTextContent('Немає доступу')
    expect(screen.getByTestId('offline')).toHaveTextContent('Немає з’єднання')
    expect(screen.getByTestId('failed')).toHaveTextContent('Not loaded')
    // Only a failure can be tried again by hand.
    const retry = screen.getByRole('button', { name: 'Повторити' })
    expect(retry).not.toHaveAttribute('aria-busy')
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('another try keeps the button, busy', () => {
    failure({ busy: true })
    expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true')
  })

  it('a stale notice: silent, offline or failed', () => {
    const onRetry = vi.fn()
    const notice = (online: boolean, failed: boolean, busy = false) => (
      <StaleNotice
        online={online}
        failed={failed}
        busy={busy}
        offlineText="Saved list"
        onRetry={onRetry}
      />
    )
    const { rerender } = show(notice(true, false))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    rerender(notice(false, true))
    expect(screen.getByRole('status')).toHaveTextContent('Saved list')
    expect(screen.getByTestId('offline-notice')).toBeInTheDocument()
    rerender(notice(true, true))
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('stale-notice'))
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-busy')
    fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    rerender(notice(true, true, true))
    expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true')
  })
})

describe('UnansweredWrite', () => {
  it.each([undefined, 'pending'] as const)('%s: nothing to say', (state) => {
    show(<UnansweredWrite writer={writer({ state })} subject="Role" />)
    expect(screen.queryByTestId('write-unanswered')).toBeNull()
  })

  it.each([
    ['running', /^.*Змін поки немає/, 0],
    ['failed', /Перевірити не вдалося/, 0],
    ['unchanged', /Перевірте, перш ніж/, 1],
    ['saved', /Перевірте, перш ніж/, 1],
  ] as const)('a check that ends as %s', async (result, words, settled) => {
    const check = vi.fn(async (): Promise<CheckResult> => result)
    const onSettled = vi.fn()
    show(
      <UnansweredWrite
        writer={writer({ state: 'unknown', check })}
        subject="Role"
        onSettled={onSettled}
      />,
    )
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('Role')
    expect(notice).toHaveTextContent('Перевірте, перш ніж')
    fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(notice).toHaveTextContent(words))
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(settled))
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('says that nobody knows whether the write was saved, and can take the focus', () => {
    show(<UnansweredWrite writer={writer({ state: 'unknown' })} />)
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('Сервер не відповів. Невідомо, чи зміни збережено.')
    expect(notice).toHaveAttribute('tabindex', '-1')
  })

  describe('the focus', () => {
    const unknown = writer({ state: 'unknown' })

    it('goes to the notice that comes over a long form, once', () => {
      const { rerender } = show(<UnansweredWrite takesFocus writer={writer()} />)
      expect(document.body).toHaveFocus()
      rerender(<UnansweredWrite takesFocus writer={unknown} />)
      expect(screen.getByRole('alert')).toHaveFocus()
      act(() => screen.getByRole('button', { name: 'Перевірити' }).focus())
      rerender(<UnansweredWrite takesFocus writer={writer({ state: 'checking' })} />)
      expect(screen.getByRole('button')).toHaveFocus()
    })

    it('goes to it again when the next write has no answer either', () => {
      const { rerender } = show(<UnansweredWrite takesFocus writer={writer()} />)
      rerender(<UnansweredWrite takesFocus writer={unknown} />)
      rerender(<UnansweredWrite takesFocus writer={writer()} />)
      rerender(<UnansweredWrite takesFocus writer={unknown} />)
      expect(screen.getByRole('alert')).toHaveFocus()
    })

    it('stays where it is when the notice was there from the start', () => {
      const { rerender } = show(<UnansweredWrite takesFocus writer={unknown} />)
      expect(document.body).toHaveFocus()
      rerender(<UnansweredWrite takesFocus writer={writer({ state: 'checking' })} />)
      expect(document.body).toHaveFocus()
    })

    it('stays where it is on a page that did not ask for it', () => {
      const { rerender } = show(<UnansweredWrite writer={writer()} />)
      rerender(<UnansweredWrite writer={unknown} />)
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(document.body).toHaveFocus()
    })
  })

  it('while it checks the button is busy', () => {
    show(<UnansweredWrite writer={writer({ state: 'checking' })} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true')
  })
})

describe('FormPanel', () => {
  const panel = (over: Partial<ComponentProps<typeof FormPanel>> = {}) => {
    const props = { onSubmit: vi.fn(), onClose: vi.fn(), onSettled: vi.fn(), ...over }
    const ui = (more: Partial<ComponentProps<typeof FormPanel>> = {}) => (
      <FormPanel
        open
        title="Form"
        description="About"
        dirty={false}
        writer={writer()}
        submitLabel="Save"
        testId="p"
        {...props}
        {...more}
      >
        <input aria-label="Name" />
      </FormPanel>
    )
    const { rerender } = show(ui())
    return { ...props, update: (more: typeof over) => rerender(ui(more)) }
  }

  it.each([true, false])('stands beside the list where there is room: %s', (room) => {
    if (room) env.queries.add(DOCK_QUERY)
    panel()
    const dialog = screen.getByRole('dialog', { name: 'Form' })
    expect(dialog).toHaveAttribute('data-presentation', room ? 'docked' : 'side')
    expect(dialog).toHaveAccessibleDescription('About')
    expect(within(dialog).getByLabelText('Name')).toBeInTheDocument()
  })

  it.each([true, false])('a clean form closes at once (docked %s)', (docked) => {
    if (docked) env.queries.add(DOCK_QUERY)
    const { onClose } = panel()
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(env.guarded).toHaveBeenLastCalledWith(false)
  })

  it('a dirty form asks, once for «back» and once for good', () => {
    const { onClose } = panel({ dirty: true })
    expect(env.guarded).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByTestId('p-cancel'))
    expect(onClose).not.toHaveBeenCalled()
    expect(
      screen.getByRole('alertdialog', { name: 'Закрити без збереження?' }),
    ).toHaveAccessibleDescription('Введене у формі буде втрачено.')
    fireEvent.click(screen.getByTestId('form-discard-back'))
    expect(screen.queryByTestId('form-discard')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('p-cancel'))
    fireEvent.click(screen.getByTestId('form-discard-act'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('form-discard')).toBeNull()
  })

  it('a closed form guards nothing', () => {
    panel({ dirty: true, open: false })
    expect(env.guarded).toHaveBeenLastCalledWith(false)
  })

  it('leaving the page asks the same question', () => {
    const proceed = vi.fn()
    const reset = vi.fn()
    env.leave = { status: 'blocked', proceed, reset }
    const { onClose } = panel({ dirty: true })
    fireEvent.click(screen.getByTestId('form-discard-back'))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('form-discard-act'))
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'a write on its way: neither closed nor sent again (docked %s)',
    (docked) => {
      if (docked) env.queries.add(DOCK_QUERY)
      const { onClose, onSubmit } = panel({ writer: writer({ state: 'pending', blocked: true }) })
      fireEvent.click(screen.getByTestId('p-cancel'))
      fireEvent.click(screen.getByTestId('p-submit'))
      fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' })
      fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', ctrlKey: true })
      fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', metaKey: true })
      expect(onClose).not.toHaveBeenCalled()
      expect(onSubmit).not.toHaveBeenCalled()
      expect(screen.getByTestId('p-submit')).toHaveAttribute('aria-busy', 'true')
      expect(screen.getByTestId('p-cancel')).toHaveAttribute('aria-disabled', 'true')
    },
  )

  it('no answer: the form shows the notice, can be closed, cannot be sent', async () => {
    const { onClose, onSubmit, onSettled } = panel({
      writer: writer({ state: 'unknown', blocked: true }),
    })
    fireEvent.click(screen.getByTestId('p-submit'))
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByTestId('write-unanswered')).getByRole('button'))
    await waitFor(() => expect(onSettled).toHaveBeenCalledWith('saved'))
    fireEvent.click(screen.getByTestId('p-cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+Enter sends the form; a plain Enter, another key or a composition does not', () => {
    const { onSubmit } = panel()
    const input = screen.getByLabelText('Name')
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'a', ctrlKey: true, metaKey: true })
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, metaKey: true, isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
    const event = { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }
    expect(fireEvent.keyDown(input, event)).toBe(false)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(fireEvent.submit(screen.getByTestId('p'))).toBe(false)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['unchanged', true],
    ['saved', false],
  ] as const)('a check that says «%s»: «Save» takes the focus %s', async (result, focused) => {
    const { onSettled } = panel({
      writer: writer({ state: 'unknown', check: async () => result }),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(result))
    expect(screen.getByTestId('p-submit').matches(':focus')).toBe(focused)
  })

  it('closed while the check runs, the answer finds no button and breaks nothing', async () => {
    let answer = (_: 'unchanged') => {}
    const check = () => new Promise<'unchanged'>((resolve) => (answer = resolve))
    const { update, onSettled } = panel({ writer: writer({ state: 'unknown', check }) })
    fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
    update({ open: false })
    expect(screen.queryByTestId('p-submit')).toBeNull()

    await act(async () => answer('unchanged'))
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('unchanged')
  })

  it('names its keys only for a mouse and a keyboard', () => {
    const { update } = panel({ submitTrack: 'form-save' })
    const submit = screen.getByTestId('p-submit')
    expect(submit).toHaveTextContent(/^Save$/)
    expect(submit).toHaveAttribute('data-track', 'form-save')
    env.queries.add(FINE_POINTER_QUERY)
    update({})
    expect(screen.getByTestId('p-submit')).toHaveTextContent(/^SaveCtrl ↵$/)
    expect(screen.getByTestId('p-submit')).toHaveAccessibleName('Save')
  })
})
