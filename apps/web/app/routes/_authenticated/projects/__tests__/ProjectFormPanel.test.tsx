/** The container of the project form: when it asks, when it sends, and what waits for an answer. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const { leave } = vi.hoisted(() => ({
  leave: {
    asked: vi.fn(),
    answer: { status: 'idle' } as { status: string; reset?: () => void; proceed?: () => void },
  },
}))
vi.mock('@/hooks/use-leave-guard', () => ({
  useLeaveGuard: (active: boolean) => {
    leave.asked(active)
    return leave.answer
  },
}))

import { ProjectFormPanel } from '../components/ProjectFormPanel'
import { UnansweredWrite } from '../components/UnansweredWrite'

type PanelProps = React.ComponentProps<typeof ProjectFormPanel>
type Writer = PanelProps['writer']

const writerOf = (over: Partial<Writer> = {}): Writer => ({
  state: undefined,
  blocked: false,
  send: vi.fn(),
  check: vi.fn(),
  release: vi.fn(),
  saved: vi.fn(),
  ...over,
})

const onSubmit = vi.fn()
const onClose = vi.fn()
const thrown = vi.fn()
let width = 1440

function panel({ children, ...over }: Partial<PanelProps> = {}) {
  const page = () => (
    <>
      <button>beside the form</button>
      <ProjectFormPanel
        open
        title="Форма"
        description="Опис"
        dirty={false}
        writer={writerOf()}
        submitLabel="Зберегти"
        onSubmit={onSubmit}
        onClose={onClose}
        onSettled={vi.fn()}
        {...over}
      >
        {children ?? <input aria-label="Назва" />}
      </ProjectFormPanel>
    </>
  )
  const view = render(page(), { wrapper: I18nTestProvider })
  return {
    /** The router holds a way out of the page. */
    hold: (answer: typeof leave.answer) => {
      leave.answer = answer
      view.rerender(page())
    },
  }
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  leave.answer = { status: 'idle' }
  width = 1440
  window.addEventListener('error', thrown)
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        get matches() {
          const [, size, unit] = /min-width: (\d+)(px|rem)/.exec(query) ?? []
          return size !== undefined && width >= Number(size) * (unit === 'rem' ? 16 : 1)
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
})
afterEach(() => {
  window.removeEventListener('error', thrown)
  vi.restoreAllMocks()
})

const question = () => screen.queryByTestId('project-form-discard')

describe('leaving the page', () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])('open %s, typed text %s: the page is held: %s', (open, dirty, held) => {
    panel({ open, dirty })
    expect(leave.asked).toHaveBeenLastCalledWith(held)
  })

  it('asks when the page is held, in words, and stays on the way back', async () => {
    const reset = vi.fn()
    panel({ dirty: true }).hold({ status: 'blocked', reset, proceed: vi.fn() })
    expect(question()).toHaveTextContent('Закрити без збереження?')
    expect(screen.getByText('Введене у формі буде втрачено.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повернутися до форми' }))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('goes on once the loss is accepted', async () => {
    const proceed = vi.fn()
    panel({ dirty: true }).hold({ status: 'blocked', reset: vi.fn(), proceed })
    await userEvent.click(screen.getByTestId('project-form-discard-act'))
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe.each([
  ['docked', true, 1440, 'docked'],
  ['a window too narrow to dock', true, 1024, null],
  ['not asked to dock', false, 1440, null],
])('%s', (_name, docked, size, presentation) => {
  beforeEach(() => {
    width = size
  })

  it('stands where it should, and leaves the page usable only when docked', () => {
    panel({ docked })
    const form = screen.getByRole('dialog', { name: 'Форма' })
    expect(form.getAttribute('data-presentation') === 'docked').toBe(presentation === 'docked')
    // A modal hides the page behind it from everybody; a docked form does not.
    expect(screen.queryByRole('button', { name: 'beside the form' }) !== null).toBe(
      presentation === 'docked',
    )
    expect(form).toHaveAccessibleDescription('Опис')
  })

  it('Escape closes an untouched form at once', async () => {
    panel({ docked })
    await userEvent.click(screen.getByLabelText('Назва'))
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(question()).not.toBeInTheDocument()
  })

  it('Escape asks first when there is typed text, and both answers work', async () => {
    panel({ docked, dirty: true })
    await userEvent.click(screen.getByLabelText('Назва'))
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Повернутися до форми' }))
    await waitFor(() => expect(question()).not.toBeInTheDocument())
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.click(screen.getByTestId('project-form-cancel'))
    await userEvent.click(screen.getByTestId('project-form-discard-act'))
    expect(onClose).toHaveBeenCalledTimes(1)
    // Nothing held the page: there is no hold to lift.
    expect(thrown).not.toHaveBeenCalled()
  })

  it('a save on its way cannot be cancelled', async () => {
    panel({ docked, dirty: true, writer: writerOf({ state: 'pending', blocked: true }) })
    const cancel = screen.getByTestId('project-form-cancel')
    expect(cancel).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(cancel)
    await userEvent.click(screen.getByLabelText('Назва'))
    await userEvent.keyboard('{Escape}')
    expect(question()).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

it('a press on the page beside the docked form is no way out of it', async () => {
  panel({ docked: true })
  await userEvent.click(screen.getByRole('button', { name: 'beside the form' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Форма' })).toBeInTheDocument()
})

it('nothing is held while nothing is on its way', () => {
  panel()
  expect(screen.getByTestId('project-form-cancel')).not.toHaveAttribute('aria-disabled')
})

describe('the keys that save', () => {
  const press = (over: KeyboardEventInit) =>
    fireEvent.keyDown(screen.getByLabelText('Назва'), { key: 'Enter', ctrlKey: true, ...over })

  it('Ctrl and Enter save once', () => {
    panel()
    expect(press({})).toBe(false)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Enter alone', { ctrlKey: false }],
    ['Ctrl with another key', { key: 'a' }],
    ['Enter that ends a word of an input method', { isComposing: true }],
  ])('%s saves nothing', (_name, keys) => {
    panel()
    press(keys)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('a field that used the key itself keeps it', () => {
    panel({ children: <input aria-label="Назва" onKeyDown={(e) => e.preventDefault()} /> })
    press({})
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('the browser never submits the form by itself', () => {
    panel()
    expect(fireEvent.submit(screen.getByTestId('project-form'))).toBe(false)
  })
})

describe('a write that got no answer', () => {
  const unanswered = (over: Partial<Writer>, onSettled?: (result: string) => void) => {
    const writer = writerOf({ state: 'unknown', blocked: true, ...over })
    const props = onSettled ? { writer, onSettled } : { writer }
    return render(<UnansweredWrite {...props} />, { wrapper: I18nTestProvider })
  }
  const check = () => screen.getByRole('button', { name: 'Перевірити' })

  it('says that nobody knows whether it was saved, and what to do', () => {
    unanswered({})
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Відповіді не було. Невідомо, чи зміни збережено.Перевірте, перш ніж змінювати щось ще.',
    )
    expect(check()).not.toHaveAttribute('aria-busy')
    expect(check()).not.toHaveAttribute('aria-disabled')
  })

  it('a check on its way is not asked for again', async () => {
    const ask = vi.fn()
    unanswered({ state: 'checking', check: ask })
    expect(check()).toHaveAttribute('aria-busy', 'true')
    expect(check()).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(check())
    expect(ask).not.toHaveBeenCalled()
  })

  it.each(['saved', 'unchanged'] as const)('a check that ends as %s is told', async (result) => {
    const settled = vi.fn()
    unanswered({ check: () => Promise.resolve(result) }, settled)
    await userEvent.click(check())
    await waitFor(() => expect(settled.mock.calls).toEqual([[result]]))
  })

  it.each([
    ['running', 'Сервер ще може зберегти зміни. Перевірте ще раз за хвилину.'],
    ['failed', 'Перевірити не вдалося. Спробуйте ще раз.'],
    ['unseen', 'Ви не бачите чернеток проєктів, тому перевірити звідси не можна.'],
  ] as const)('a check that ends as %s settles nothing and says why', async (result, words) => {
    const settled = vi.fn()
    unanswered({ check: () => Promise.resolve(result) }, settled)
    await userEvent.click(check())
    expect(await screen.findByText(words, { exact: false })).toBeInTheDocument()
    expect(settled).not.toHaveBeenCalled()
  })

  it('needs nobody to tell', async () => {
    const rejected = vi.fn()
    process.on('unhandledRejection', rejected)
    unanswered({ check: () => Promise.resolve('saved') })
    await userEvent.click(check())
    await new Promise((done) => setTimeout(done))
    process.off('unhandledRejection', rejected)
    expect(rejected).not.toHaveBeenCalled()
  })
})
