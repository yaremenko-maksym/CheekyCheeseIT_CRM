import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { JOB_QUEUE_SALARY_MIN_MONTHLY_MAX } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { installMatchMedia, setViewport } from '@/components/shell/__tests__/shell-test-utils'
import {
  JobQueueAppliedFilters,
  JobQueueFilters,
  appliedFilterCount,
  coherentSalary,
  type JobQueueFilterValue,
} from '../JobQueueFilters'

const SENIOR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SENIOR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UNKNOWN_SENIOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const TEAM_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const TEAM_B = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const OPTIONS = [
  { id: SENIOR_A, name: 'Анна Коваль', teamId: TEAM_A, teamName: 'Команда А' },
  { id: SENIOR_B, name: 'Богдан Шевченко', teamId: TEAM_A, teamName: 'Команда А' },
]
const loaded = { items: OPTIONS, isError: false, onRetry: () => {} }

describe('appliedFilterCount', () => {
  it.each<[JobQueueFilterValue, number]>([
    [{}, 0],
    [{ source: [] }, 0],
    [{ source: ['DOU_RSS', 'LEVER_ATS', 'REMOTEOK_API'] }, 1],
    [{ eligibility: ['LEAD'] }, 1],
    [{ availability: ['OPEN', 'CLOSED'] }, 1],
    [{ source: ['DOU_RSS'], eligibility: ['LEAD'], availability: ['OPEN'] }, 3],
    [{ seniorIds: [] }, 0],
    [{ seniorIds: [SENIOR_A, SENIOR_B] }, 1],
    [{ salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 4000 }, 1],
    [{ salary: ['STATED', 'NOT_STATED'], source: ['DOU_RSS'] }, 2],
    [
      { source: ['DOU_RSS'], eligibility: ['LEAD'], availability: ['OPEN'], seniorIds: [SENIOR_A] },
      4,
    ],
  ])('%j counts %i groups', (value, expected) => {
    expect(appliedFilterCount(value)).toBe(expected)
  })
})

describe('JobQueueFilters', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it.each([
    [{}, false],
    [{ source: ['DOU_RSS'] }, true],
  ] as [JobQueueFilterValue, boolean][])(
    'the button stands out when %j is applied: %s',
    (value, on) => {
      render(<JobQueueFilters value={value} onOpen={vi.fn()} onApply={vi.fn()} />, {
        wrapper: I18nTestProvider,
      })
      const button = screen.getByTestId('job-queue-filters-button')
      expect(button.classList.contains('text-primary')).toBe(on)
    },
  )

  it('summarizes the applied groups in source, eligibility, availability order', async () => {
    const onReset = vi.fn()
    render(
      <JobQueueAppliedFilters
        value={{ availability: ['OPEN', 'CLOSED'], eligibility: ['TRIAGE'], source: ['DOU_RSS'] }}
        onReset={onReset}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
      'Застосовано: DOU; Потребує розгляду; Відкрита, Закрита',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
    expect(onReset).toHaveBeenCalledTimes(1)
  })

  it('keeps the reset inline: the row does not wrap, the summary wraps, the reset holds its size', () => {
    render(<JobQueueAppliedFilters value={{ source: ['DOU_RSS'] }} onReset={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    const row = screen.getByTestId('job-queue-applied')
    expect(row).not.toHaveClass('flex-wrap')
    expect(row).toHaveClass('flex', 'items-baseline', 'justify-between')
    expect(screen.getByText(/Застосовано/)).toHaveClass('min-w-0', 'flex-1', 'break-words')
    expect(screen.getByRole('button', { name: 'Скинути фільтри' })).toHaveClass(
      'shrink-0',
      'whitespace-nowrap',
      'min-h-11',
    )
  })

  it('renders no summary while nothing is applied', () => {
    render(<JobQueueAppliedFilters value={{ source: [] }} onReset={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.queryByTestId('job-queue-applied')).toBeNull()
  })

  it('applies the picked selection only on «Застосувати»', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={onApply} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    expect(screen.getByTestId('job-queue-filters-panel')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Потребує розгляду' }))
    await user.click(screen.getByRole('checkbox', { name: 'Закрита' }))
    await user.click(screen.getByRole('checkbox', { name: 'DOU' }))
    expect(onApply).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({
      eligibility: ['TRIAGE'],
      availability: ['CLOSED'],
      source: ['DOU_RSS'],
    })
  })

  it('keeps Apply and Clear in the footer, outside the scrolled fields', async () => {
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const body = screen.getByTestId('job-queue-filters-panel')
    const footer = screen.getByTestId('job-queue-filters-footer')
    expect(body).toContainElement(screen.getByRole('checkbox', { name: 'DOU' }))
    for (const id of ['job-queue-filters-apply', 'job-queue-filters-clear']) {
      expect(footer).toContainElement(screen.getByTestId(id))
      expect(body).not.toContainElement(screen.getByTestId(id))
    }
  })

  it('the button says whether its panel is open', async () => {
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    const button = screen.getByTestId('job-queue-filters-button')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('dialog', { name: 'Фільтри' })).toBeInTheDocument()
  })

  it('one panel at a time: opening it tells the page, and a card that opens closes it', async () => {
    const onOpen = vi.fn()
    const ui = (cardId?: string) => (
      <JobQueueFilters value={{}} cardId={cardId} onOpen={onOpen} onApply={vi.fn()} />
    )
    const { rerender } = render(ui('one'), { wrapper: I18nTestProvider })
    fireEvent.click(screen.getByTestId('job-queue-filters-button'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    rerender(ui())
    expect(screen.getByRole('dialog', { name: 'Фільтри' })).toBeInTheDocument()
    rerender(ui('two'))
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(ui())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  describe('a choice that is not applied yet', () => {
    const onApply = vi.fn()
    const onOpen = vi.fn()
    const ui = (value: JobQueueFilterValue, cardId?: string) => (
      <JobQueueFilters value={value} cardId={cardId} onOpen={onOpen} onApply={onApply} />
    )
    const button = () => screen.getByTestId('job-queue-filters-button')
    const dou = () => screen.getByRole('checkbox', { name: 'DOU' })
    beforeEach(() => {
      onApply.mockReset()
      onOpen.mockReset()
    })

    it('the button closes the open panel, and the choice is there when it opens again', () => {
      render(ui({}), { wrapper: I18nTestProvider })
      fireEvent.click(button())
      fireEvent.click(dou())
      fireEvent.click(button())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(onOpen).toHaveBeenCalledTimes(1)
      fireEvent.click(button())
      expect(dou()).toBeChecked()
      expect(onOpen).toHaveBeenCalledTimes(2)
      expect(onApply).not.toHaveBeenCalled()
    })

    it('a card that takes the place of the panel does not take the choice', () => {
      const { rerender } = render(ui({}), { wrapper: I18nTestProvider })
      fireEvent.click(button())
      fireEvent.click(dou())
      rerender(ui({}, 'card'))
      expect(screen.queryByRole('dialog')).toBeNull()
      fireEvent.click(button())
      expect(dou()).toBeChecked()
    })

    it('a change of what is applied, as a reset on the page, fills the panel anew', () => {
      const { rerender } = render(ui({ source: ['DOU_RSS'] }), { wrapper: I18nTestProvider })
      fireEvent.click(button())
      fireEvent.click(screen.getByRole('checkbox', { name: 'Djinni' }))
      rerender(ui({}))
      expect(dou()).not.toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Djinni' })).not.toBeChecked()
      fireEvent.click(screen.getByTestId('job-queue-filters-apply'))
      expect(onApply).toHaveBeenCalledWith({})
    })
  })

  it('a chosen value carries a check: the colour is not the only cue', async () => {
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const dou = screen.getByRole('checkbox', { name: 'DOU' })
    // eslint-disable-next-line testing-library/no-node-access
    const icons = () => dou.closest('label')!.querySelectorAll('svg')
    expect(icons()).toHaveLength(0)
    await user.click(dou)
    expect(icons()).toHaveLength(1)
    await user.click(dou)
    expect(dou).not.toBeChecked()
    expect(icons()).toHaveLength(0)
  })

  it('a choice not applied survives another device class', async () => {
    const user = userEvent.setup()
    const onApply = vi.fn()
    const media = window.matchMedia
    installMatchMedia(1024)
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={onApply} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.click(screen.getByRole('checkbox', { name: 'DOU' }))
    try {
      act(() => setViewport(375))
      await waitFor(() =>
        expect(screen.getByRole('dialog')).toHaveAttribute('data-presentation', 'bottom'),
      )
      expect(screen.getByRole('checkbox', { name: 'DOU' })).toBeChecked()
      expect(onApply).not.toHaveBeenCalled()
    } finally {
      window.matchMedia = media
    }
  })

  it('unchecking the last value of a group drops the group', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters value={{ eligibility: ['LEAD'] }} onOpen={vi.fn()} onApply={onApply} />,
      {
        wrapper: I18nTestProvider,
      },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const lead = screen.getByRole('checkbox', { name: 'Збіг за стеком' })
    expect(lead).toBeChecked()
    await user.click(lead)
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({})
  })

  it('shows how many filters are applied and «Скинути вибір» clears the draft', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ eligibility: ['TRIAGE'], availability: ['OPEN', 'UNKNOWN'] }}
        onOpen={vi.fn()}
        onApply={onApply}
      />,
      { wrapper: I18nTestProvider },
    )
    // the number counts groups (eligibility + availability), not options
    expect(screen.getByTestId('job-queue-filters-button')).toHaveTextContent(/^Фільтри: 2$/)
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.click(screen.getByTestId('job-queue-filters-clear'))
    expect(screen.getByRole('checkbox', { name: 'Потребує розгляду' })).not.toBeChecked()
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({})
  })

  it('unchecking one value keeps the rest of its group, and «Застосувати» closes the panel', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ availability: ['OPEN', 'CLOSED'] }}
        onOpen={vi.fn()}
        onApply={onApply}
      />,
      {
        wrapper: I18nTestProvider,
      },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.click(screen.getByRole('checkbox', { name: 'Відкрита' }))
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({ availability: ['CLOSED'] })
    expect(screen.queryByTestId('job-queue-filters-panel')).toBeNull()
  })

  it('keeps an unapplied draft when the panel closes', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={onApply} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.click(screen.getByRole('checkbox', { name: 'Закрита' }))
    expect(screen.getByRole('checkbox', { name: 'Закрита' })).toBeChecked()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('job-queue-filters-panel')).toBeNull()
    await user.click(screen.getByTestId('job-queue-filters-button'))
    expect(screen.getByRole('checkbox', { name: 'Закрита' })).toBeChecked()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('names the unknown and expired availability values', () => {
    render(
      <JobQueueAppliedFilters value={{ availability: ['UNKNOWN', 'EXPIRED'] }} onReset={vi.fn()} />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
      /^Застосовано: Невідомо, ПростроченаСкинути фільтри$/,
    )
  })

  it('shows no count when nothing is applied', () => {
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('job-queue-filters-button')).toHaveTextContent(/^Фільтри$/)
  })

  describe('«Підходить сеньйору»', () => {
    const open = async (
      seniors: Parameters<typeof JobQueueFilters>[0]['seniors'],
      value: JobQueueFilterValue = {},
      onApply: (next: JobQueueFilterValue) => void = vi.fn(),
    ) => {
      const user = userEvent.setup()
      render(
        <JobQueueFilters value={value} onOpen={vi.fn()} onApply={onApply} seniors={seniors} />,
        {
          wrapper: I18nTestProvider,
        },
      )
      await user.click(screen.getByTestId('job-queue-filters-button'))
      return user
    }

    it('summarizes the seniors by name, first, and never shows an id', () => {
      render(
        <JobQueueAppliedFilters
          value={{ seniorIds: [SENIOR_B, SENIOR_A], source: ['DOU_RSS'] }}
          seniors={OPTIONS}
          onReset={vi.fn()}
        />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
        /^Застосовано: Сеньйори: Богдан Шевченко, Анна Коваль; DOUСкинути фільтри$/,
      )
    })

    it('prefixes one named senior with the singular «Сеньйор:»', () => {
      render(
        <JobQueueAppliedFilters
          value={{ seniorIds: [SENIOR_A] }}
          seniors={OPTIONS}
          onReset={vi.fn()}
        />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
        /^Застосовано: Сеньйор: Анна КовальСкинути фільтри$/,
      )
    })

    it('keeps one team (every HR) a flat list without a team heading', async () => {
      await open(loaded)
      const group = screen.getByRole('group', { name: 'Підходить сеньйору' })
      expect(within(group).queryByRole('group', { name: 'Команда А' })).toBeNull()
      expect(group).not.toHaveTextContent('Команда А')
    })

    it('puts the long list of seniors last, under the groups of chips', async () => {
      await open(loaded)
      const groups = within(screen.getByTestId('job-queue-filters-panel')).getAllByRole('group')
      expect(groups.at(-1)).toBe(screen.getByRole('group', { name: 'Підходить сеньйору' }))
      expect(groups[0]).toBe(screen.getByRole('group', { name: 'Джерело' }))
    })

    it('groups the studio (ADMIN) by team, in the server order', async () => {
      const studio = [
        { id: SENIOR_A, name: 'Анна Коваль', teamId: TEAM_A, teamName: 'Альфа' },
        { id: UNKNOWN_SENIOR, name: 'Віра Бондар', teamId: TEAM_A, teamName: 'Альфа' },
        { id: SENIOR_B, name: 'Богдан Шевченко', teamId: TEAM_B, teamName: 'Бета' },
      ]
      await open({ items: studio, isError: false, onRetry: vi.fn() })
      const alpha = screen.getByRole('group', { name: 'Альфа' })
      const beta = screen.getByRole('group', { name: 'Бета' })
      expect(within(alpha).getAllByRole('checkbox')).toHaveLength(2)
      expect(within(alpha).getByRole('checkbox', { name: 'Анна Коваль' })).toBeInTheDocument()
      expect(within(alpha).getByRole('checkbox', { name: 'Віра Бондар' })).toBeInTheDocument()
      expect(within(beta).getAllByRole('checkbox')).toHaveLength(1)
      expect(within(beta).getByRole('checkbox', { name: 'Богдан Шевченко' })).toBeInTheDocument()
      expect(alpha.compareDocumentPosition(beta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('puts the seniors with no team in a last group headed «Без команди» (SO2-1)', async () => {
      const studio = [
        { id: SENIOR_A, name: 'Анна Коваль', teamId: TEAM_A, teamName: 'Альфа' },
        { id: SENIOR_B, name: 'Богдан Шевченко', teamId: null, teamName: null },
      ]
      await open({ items: studio, isError: false, onRetry: vi.fn() })
      const alpha = screen.getByRole('group', { name: 'Альфа' })
      const none = screen.getByRole('group', { name: 'Без команди' })
      expect(none).toHaveTextContent(/^Без команди/)
      expect(within(none).getByRole('checkbox', { name: 'Богдан Шевченко' })).toBeInTheDocument()
      expect(within(none).getAllByRole('checkbox')).toHaveLength(1)
      expect(alpha.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('keeps two teams that share a name apart, one group each (389)', async () => {
      const studio = [
        { id: SENIOR_A, name: 'Анна Коваль', teamId: TEAM_A, teamName: 'Альфа' },
        { id: SENIOR_B, name: 'Богдан Шевченко', teamId: TEAM_B, teamName: 'Альфа' },
      ]
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      await open({ items: studio, isError: false, onRetry: vi.fn() })
      // each team group is keyed by its own id, so React never sees two siblings with one key
      expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/)
      error.mockRestore()
      const [first, second] = screen.getAllByRole('group', { name: 'Альфа' })
      expect(within(first!).getAllByRole('checkbox')).toHaveLength(1)
      expect(within(first!).getByRole('checkbox', { name: 'Анна Коваль' })).toBeInTheDocument()
      expect(within(second!).getAllByRole('checkbox')).toHaveLength(1)
      expect(within(second!).getByRole('checkbox', { name: 'Богдан Шевченко' })).toBeInTheDocument()
    })

    it('never merges a team named like the no-team label into the no-team group (389)', async () => {
      const studio = [
        { id: SENIOR_A, name: 'Анна Коваль', teamId: TEAM_A, teamName: 'Без команди' },
        { id: SENIOR_B, name: 'Богдан Шевченко', teamId: null, teamName: null },
      ]
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      await open({ items: studio, isError: false, onRetry: vi.fn() })
      // React reports two siblings with one key on console.error; the groups must not share a key
      expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/)
      error.mockRestore()
      const groups = screen.getAllByRole('group', { name: 'Без команди' })
      expect(groups).toHaveLength(2)
      expect(within(groups[0]!).getByRole('checkbox', { name: 'Анна Коваль' })).toBeInTheDocument()
      expect(
        within(groups[1]!).getByRole('checkbox', { name: 'Богдан Шевченко' }),
      ).toBeInTheDocument()
    })

    const options = (length: number) => ({
      items: Array.from({ length }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        name: `Сеньйор ${i}`,
        teamId: TEAM_A,
        teamName: 'Команда А',
      })),
      isError: false,
      onRetry: vi.fn(),
    })

    it('says only the first 200 seniors show when the picker reaches its cap (CR-L-2)', async () => {
      await open(options(200))
      expect(screen.getByTestId('job-queue-filters-seniors-truncated')).toHaveTextContent(
        'Показано перших 200 сеньйорів',
      )
    })

    it('shows no cap note below 200 seniors', async () => {
      await open(options(199))
      expect(screen.queryByTestId('job-queue-filters-seniors-truncated')).toBeNull()
    })

    it.each([
      [[SENIOR_A], '1 сеньйор'],
      [[SENIOR_A, SENIOR_B], '2 сеньйори'],
      [[SENIOR_A, SENIOR_B, UNKNOWN_SENIOR, 'd', 'e'], '5 сеньйорів'],
    ])('without a picker answer, %j count as «%s»; the reset stays', async (seniorIds, count) => {
      const onReset = vi.fn()
      render(<JobQueueAppliedFilters value={{ seniorIds }} onReset={onReset} />, {
        wrapper: I18nTestProvider,
      })
      expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
        new RegExp(`^Застосовано: ${count}Скинути фільтри$`),
      )
      await userEvent.click(screen.getByRole('button', { name: 'Скинути фільтри' }))
      expect(onReset).toHaveBeenCalledOnce()
    })

    it('counts every senior as soon as one name is missing, and never shows an id', () => {
      render(
        <JobQueueAppliedFilters
          value={{ seniorIds: [SENIOR_B, UNKNOWN_SENIOR], source: ['DOU_RSS'] }}
          seniors={OPTIONS}
          onReset={vi.fn()}
        />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
        /^Застосовано: 2 сеньйори; DOUСкинути фільтри$/,
      )
    })

    it('counts a senior whose display name is empty', () => {
      render(
        <JobQueueAppliedFilters
          value={{ seniorIds: [SENIOR_A] }}
          seniors={[{ id: SENIOR_A, name: '', teamId: TEAM_A, teamName: 'Команда А' }]}
          onReset={vi.fn()}
        />,
        { wrapper: I18nTestProvider },
      )
      expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
        /^Застосовано: 1 сеньйорСкинути фільтри$/,
      )
    })

    it('renders no section without a picker', async () => {
      await open(undefined)
      expect(screen.queryByRole('group', { name: 'Підходить сеньйору' })).toBeNull()
    })

    it('lists the seniors in the scroll region and applies the picked ids', async () => {
      const onApply = vi.fn()
      const user = await open(loaded, {}, onApply)
      const anna = screen.getByRole('checkbox', { name: 'Анна Коваль' })
      expect(screen.getByTestId('job-queue-filters-panel')).toContainElement(anna)
      expect(anna).not.toBeChecked()
      expect(anna).toBeEnabled()
      await user.click(anna)
      await user.click(screen.getByRole('checkbox', { name: 'Богдан Шевченко' }))
      await user.click(screen.getByTestId('job-queue-filters-apply'))
      expect(onApply).toHaveBeenCalledWith({ seniorIds: [SENIOR_A, SENIOR_B] })
    })

    it('a row keeps a 44 px target and a long name wraps instead of being cut', async () => {
      await open(loaded)
      const name = screen.getByTitle('Анна Коваль')
      expect(name).toHaveClass('min-w-0', 'wrap-anywhere')
      expect(name).not.toHaveClass('truncate')
      // eslint-disable-next-line testing-library/no-node-access -- the row label has no role query of its own
      expect(name.closest('label')).toHaveClass('min-h-11')
    })

    it('the group fieldset can shrink, so a long name wraps instead of scrolling sideways', async () => {
      await open(loaded)
      expect(screen.getByRole('group', { name: 'Підходить сеньйору' })).toHaveClass('min-w-0')
    })

    it('reopens with the applied seniors checked and «Скинути вибір» clears them', async () => {
      const onApply = vi.fn()
      const user = await open(loaded, { seniorIds: [SENIOR_A] }, onApply)
      expect(screen.getByRole('checkbox', { name: 'Анна Коваль' })).toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Богдан Шевченко' })).not.toBeChecked()
      await user.click(screen.getByTestId('job-queue-filters-clear'))
      expect(screen.getByRole('checkbox', { name: 'Анна Коваль' })).not.toBeChecked()
      await user.click(screen.getByTestId('job-queue-filters-apply'))
      expect(onApply).toHaveBeenCalledWith({})
    })

    it('a failed load shows an inline error with a retry, and the panel keeps working', async () => {
      const onApply = vi.fn()
      const onRetry = vi.fn()
      const user = await open({ items: undefined, isError: true, onRetry }, {}, onApply)
      const group = screen.getByRole('group', { name: 'Підходить сеньйору' })
      expect(within(group).getByRole('alert')).toHaveTextContent('Не вдалося завантажити сеньйорів')
      await user.click(within(group).getByRole('button', { name: 'Повторити' }))
      expect(onRetry).toHaveBeenCalledTimes(1)
      await user.click(screen.getByRole('checkbox', { name: 'DOU' }))
      await user.click(screen.getByTestId('job-queue-filters-apply'))
      expect(onApply).toHaveBeenCalledWith({ source: ['DOU_RSS'] })
    })

    it('keeps the loaded rows when only a refetch failed', async () => {
      await open({ items: OPTIONS, isError: true, onRetry: vi.fn() })
      expect(screen.getByRole('checkbox', { name: 'Анна Коваль' })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('shows a placeholder and no rows while the picker loads', async () => {
      await open({ items: undefined, isError: false, onRetry: vi.fn() })
      const group = screen.getByRole('group', { name: 'Підходить сеньйору' })
      expect(within(group).getByTestId('job-queue-filters-seniors-loading')).toBeInTheDocument()
      expect(within(group).queryByRole('checkbox')).toBeNull()
      expect(within(group).queryByRole('alert')).toBeNull()
    })

    it('marks the senior group busy only while the picker loads', async () => {
      await open({ items: undefined, isError: false, onRetry: vi.fn() })
      expect(screen.getByRole('group', { name: 'Підходить сеньйору' })).toHaveAttribute(
        'aria-busy',
        'true',
      )
      expect(screen.getByRole('group', { name: 'Тип збігу' })).not.toHaveAttribute('aria-busy')
    })

    it.each([
      ['loaded with items', { items: OPTIONS, isError: false, onRetry: vi.fn() }],
      ['loaded empty', { items: [], isError: false, onRetry: vi.fn() }],
      ['failed', { items: undefined, isError: true, onRetry: vi.fn() }],
    ])('does not mark the senior group busy when %s', async (_state, picker) => {
      await open(picker)
      expect(screen.getByRole('group', { name: 'Підходить сеньйору' })).not.toHaveAttribute(
        'aria-busy',
      )
    })

    it('says so when the scope has no seniors', async () => {
      await open({ items: [], isError: false, onRetry: vi.fn() })
      expect(screen.getByRole('group', { name: 'Підходить сеньйору' })).toHaveTextContent(
        'Немає сеньйорів',
      )
    })

    it('disables only the unchecked rows at the API limit of 50', async () => {
      const many = Array.from({ length: 51 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        name: `Сеньйор ${i}`,
        teamId: TEAM_A,
        teamName: 'Команда А',
      }))
      const user = await open(
        { items: many, isError: false, onRetry: vi.fn() },
        { seniorIds: many.slice(0, 50).map((s) => s.id) },
      )
      const last = screen.getByRole('checkbox', { name: 'Сеньйор 50' })
      const first = screen.getByRole('checkbox', { name: 'Сеньйор 0' })
      expect(last).toBeDisabled()
      expect(first).toBeEnabled()
      await user.click(first)
      expect(last).toBeEnabled()
    })

    it('keeps 49 selected rows from disabling the rest', async () => {
      const many = Array.from({ length: 50 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        name: `Сеньйор ${i}`,
        teamId: TEAM_A,
        teamName: 'Команда А',
      }))
      await open(
        { items: many, isError: false, onRetry: vi.fn() },
        { seniorIds: many.slice(0, 49).map((s) => s.id) },
      )
      expect(screen.getByRole('checkbox', { name: 'Сеньйор 49' })).toBeEnabled()
    })
  })
})

describe('coherentSalary (sources-17)', () => {
  it.each<[JobQueueFilterValue, JobQueueFilterValue]>([
    [
      { salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 4000 },
      { salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 4000 },
    ],
    [
      { salary: ['STATED'], salaryCurrency: 'EUR' },
      { salary: ['STATED'], salaryCurrency: 'EUR' },
    ],
    // a minimum compares within one currency: without the currency it is dropped
    [{ salary: ['STATED'], salaryMinMonthly: 4000 }, { salary: ['STATED'] }],
    // the API refuses bounds with "not stated", and the controls are hidden for it
    [
      { salary: ['NOT_STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 1 },
      { salary: ['NOT_STATED'] },
    ],
    [
      { salary: ['STATED', 'NOT_STATED'], salaryCurrency: 'EUR' },
      { salary: ['STATED', 'NOT_STATED'] },
    ],
    [{ salaryCurrency: 'EUR', source: ['DOU_RSS'] }, { source: ['DOU_RSS'] }],
  ])('%j reads as %j', (value, expected) => {
    expect(coherentSalary(value)).toStrictEqual(expected)
  })
})

describe('JobQueueFilters salary (sources-17)', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it('shows currency and a monthly minimum only for «Зарплату вказано» alone, and applies them', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(<JobQueueFilters value={{}} onOpen={vi.fn()} onApply={onApply} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    expect(screen.getByRole('group', { name: 'Зарплата' })).toBeInTheDocument()
    expect(screen.queryByTestId('job-queue-filters-salary-currency')).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Зарплату вказано' }))
    const min = screen.getByLabelText('Мінімум на місяць')
    expect(min).toBeDisabled()
    await user.selectOptions(screen.getByLabelText('Валюта'), 'EUR')
    expect(min).toBeEnabled()
    await user.type(min, '4000')
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({
      salary: ['STATED'],
      salaryCurrency: 'EUR',
      salaryMinMonthly: 4000,
    })
  })

  it('adding «Без зарплати» hides the bounds and applies without them', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 4000 }}
        onOpen={vi.fn()}
        onApply={onApply}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    expect(screen.getByLabelText('Мінімум на місяць')).toHaveValue('4000')
    await user.click(screen.getByRole('checkbox', { name: 'Без зарплати' }))
    expect(screen.queryByTestId('job-queue-filters-salary-currency')).toBeNull()
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenCalledWith({ salary: ['STATED', 'NOT_STATED'] })
  })

  it('an out-of-range minimum is not applied; clearing the currency clears the minimum', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ salary: ['STATED'], salaryCurrency: 'USD' }}
        onOpen={vi.fn()}
        onApply={onApply}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const min = screen.getByLabelText('Мінімум на місяць')
    await user.type(min, '0')
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenLastCalledWith({ salary: ['STATED'], salaryCurrency: 'USD' })

    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.type(screen.getByLabelText('Мінімум на місяць'), '100')
    await user.selectOptions(screen.getByLabelText('Валюта'), '')
    expect(screen.getByLabelText('Мінімум на місяць')).toHaveValue('')
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenLastCalledWith({ salary: ['STATED'] })
  })

  it('a URL currency outside the list is shown as selected, not as «Будь-яка»', async () => {
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ salary: ['STATED'], salaryCurrency: 'CHF' }}
        onOpen={vi.fn()}
        onApply={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const currency = screen.getByLabelText('Валюта')
    expect(currency).toHaveValue('CHF')
    expect(screen.getAllByRole('option', { name: 'CHF' })).toHaveLength(1)
  })

  it('a listed URL currency is not duplicated', async () => {
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ salary: ['STATED'], salaryCurrency: 'EUR' }}
        onOpen={vi.fn()}
        onApply={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    expect(screen.getByLabelText('Валюта')).toHaveValue('EUR')
    expect(screen.getAllByRole('option', { name: 'EUR' })).toHaveLength(1)
  })

  it('summarizes the salary group with its currency and minimum, in uk and en', async () => {
    const value: JobQueueFilterValue = {
      salary: ['STATED'],
      salaryCurrency: 'EUR',
      salaryMinMonthly: 4000,
    }
    const { unmount } = render(<JobQueueAppliedFilters value={value} onReset={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('job-queue-applied').textContent).toMatch(
      /Застосовано: Зарплату вказано, від .+ \/ міс/,
    )
    unmount()
    await loadCatalog('en')
    render(<JobQueueAppliedFilters value={value} onReset={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('job-queue-applied').textContent).toContain(
      'Salary stated, from €4,000 / month',
    )
    unmount()
  })

  it('«Зарплату вказано» alone is summarized by its label only', () => {
    render(<JobQueueAppliedFilters value={{ salary: ['STATED'] }} onReset={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    expect(screen.getByTestId('job-queue-applied')).toHaveTextContent(
      /^Застосовано: Зарплату вказаноСкинути фільтри$/,
    )
  })

  it('the currency select offers «Будь-яка» first', async () => {
    const user = userEvent.setup()
    render(<JobQueueFilters value={{ salary: ['STATED'] }} onOpen={vi.fn()} onApply={() => {}} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    const select = screen.getByLabelText('Валюта')
    expect(select).toHaveValue('')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Будь-яка',
      'EUR',
      'USD',
      'PLN',
      'GBP',
      'UAH',
    ])
  })

  it('switching to another currency keeps the typed minimum', async () => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(<JobQueueFilters value={{ salary: ['STATED'] }} onOpen={vi.fn()} onApply={onApply} />, {
      wrapper: I18nTestProvider,
    })
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.selectOptions(screen.getByLabelText('Валюта'), 'EUR')
    await user.type(screen.getByLabelText('Мінімум на місяць'), '4000')
    await user.selectOptions(screen.getByLabelText('Валюта'), 'USD')
    expect(screen.getByLabelText('Мінімум на місяць')).toHaveValue('4000')
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenLastCalledWith({
      salary: ['STATED'],
      salaryCurrency: 'USD',
      salaryMinMonthly: 4000,
    })
  })

  it.each<[string, number | undefined]>([
    ['1', 1],
    [String(JOB_QUEUE_SALARY_MIN_MONTHLY_MAX), JOB_QUEUE_SALARY_MIN_MONTHLY_MAX],
    [String(JOB_QUEUE_SALARY_MIN_MONTHLY_MAX + 1), undefined],
    ['12.5', undefined],
    ['abc', undefined],
  ])('a typed minimum %j applies as %j', async (typed, applied) => {
    const onApply = vi.fn()
    const user = userEvent.setup()
    render(
      <JobQueueFilters
        value={{ salary: ['STATED'], salaryCurrency: 'EUR' }}
        onOpen={vi.fn()}
        onApply={onApply}
      />,
      {
        wrapper: I18nTestProvider,
      },
    )
    await user.click(screen.getByTestId('job-queue-filters-button'))
    await user.type(screen.getByLabelText('Мінімум на місяць'), typed)
    await user.click(screen.getByTestId('job-queue-filters-apply'))
    expect(onApply).toHaveBeenLastCalledWith(
      applied === undefined
        ? { salary: ['STATED'], salaryCurrency: 'EUR' }
        : { salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: applied },
    )
  })

  it('a currency alone is named by its code', () => {
    render(
      <JobQueueAppliedFilters
        value={{ salary: ['STATED'], salaryCurrency: 'PLN' }}
        onReset={() => {}}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('job-queue-applied').textContent).toContain('Зарплату вказано, PLN')
  })
})
