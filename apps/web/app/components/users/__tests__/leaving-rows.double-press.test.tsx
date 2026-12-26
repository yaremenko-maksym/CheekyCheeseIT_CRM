/** A row that leaves under the finger: the next one takes its place, not the second tap. */
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { EMPTY_RESUME_FACTS, type ResumeFacts, type SeniorSelectableRole } from '@crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

vi.mock('@/lib/double-press', () => ({ DOUBLE_PRESS_MS: 500 }))
vi.mock('@/lib/axios', () => ({ api: {} }))

import { ResumeFactsForm } from '@/components/user-profile/resume/ResumeFactsForm'
import { TechAutocompleteInput } from '@/components/ui/tech-autocomplete-input'
import { HrChipsField } from '../HrChipsField'
import { RolesSection } from '../user-dialog/RolesSection'

let now = 10_000
const show = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nTestProvider>{ui}</I18nTestProvider>
    </QueryClientProvider>,
  )

beforeEach(async () => {
  // Later than whatever the last case did.
  now += 10_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  await loadCatalog('uk')
})
afterEach(() => vi.restoreAllMocks())

it('an HR: one pick is one person, also while the list closes', async () => {
  // The closing list stays for its animation, as in a browser.
  const styles = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => {
    // Asked once and read later, like the live object it is.
    const animationName = () =>
      (node as HTMLElement).dataset?.state === 'closed' ? 'exit' : 'enter'
    return new Proxy(styles(node, pseudo), {
      get: (style, key) => (key === 'animationName' ? animationName() : Reflect.get(style, key)),
    })
  })
  const picked = vi.fn()
  const people = ['1', '2', '3'].map((id) => ({ id, displayName: `HR ${id}` }))
  const Field = () => {
    const [ids, setIds] = useState<string[]>([])
    return (
      <HrChipsField
        hrUsers={people}
        selectedIds={ids}
        onChange={(next) => {
          picked(next)
          setIds(next)
        }}
        required
        onlyHr={false}
      />
    )
  }
  show(<Field />)
  fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
  fireEvent.click((await screen.findAllByTestId(/^user-dialog-hr-option-/))[0]!)
  fireEvent.click(screen.getAllByTestId(/^user-dialog-hr-option-/)[0]!)
  expect(picked).toHaveBeenCalledExactlyOnceWith(['1'])
})

function Roles({ initial = [] }: { initial?: SeniorSelectableRole[] }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <RolesSection value={value} onChange={setValue} />
      <output data-testid="chosen">{value.join()}</output>
    </>
  )
}
const chosen = () => screen.getByTestId('chosen')

it('a role of the list: the second tap does not take it back, a later press does', () => {
  show(<Roles />)
  fireEvent.click(screen.getByTestId('roles-section-add-trigger'))
  const option = (role: string) => screen.getByTestId(`roles-section-option-${role}`)
  fireEvent.click(option('BACKEND_ENGINEER'))
  now += 499
  fireEvent.click(option('BACKEND_ENGINEER'))
  expect(chosen()).toHaveTextContent('BACKEND_ENGINEER')
  // Another row did not come under the finger: it was aimed at.
  fireEvent.click(option('QA_ENGINEER'))
  expect(chosen()).toHaveTextContent('BACKEND_ENGINEER,QA_ENGINEER')
  now += 500
  fireEvent.click(option('QA_ENGINEER'))
  expect(chosen()).toHaveTextContent(/^BACKEND_ENGINEER$/)
})

/** Two presses on the first cross of three, half a second later one more. */
function expectOnePerPress(crosses: () => HTMLElement[]) {
  expect(crosses()).toHaveLength(3)
  fireEvent.click(crosses()[0]!)
  now += 499
  fireEvent.click(crosses()[0]!)
  expect(crosses()).toHaveLength(2)
  now += 1
  fireEvent.click(crosses()[0]!)
  expect(crosses()).toHaveLength(1)
}

it('the chips of roles: one press takes off one', () => {
  show(<Roles initial={['BACKEND_ENGINEER', 'FRONTEND_ENGINEER', 'QA_ENGINEER']} />)
  expectOnePerPress(() => screen.getAllByTestId(/^roles-section-remove-/))
})

it('the chips of technologies: one press takes off one', () => {
  const Tags = () => {
    const [tags, setTags] = useState(['aaa', 'bbb', 'ccc'])
    return <TechAutocompleteInput value={tags} onChange={setTags} />
  }
  show(<Tags />)
  expectOnePerPress(() => screen.getAllByTestId('tech-chip-remove'))
})

it('the chips of HR: one press takes off one', () => {
  const Chips = () => {
    const [ids, setIds] = useState(['1', '2', '3'])
    return (
      <HrChipsField
        hrUsers={['1', '2', '3'].map((id) => ({ id, displayName: `HR ${id}` }))}
        selectedIds={ids}
        onChange={setIds}
        required
        onlyHr={false}
      />
    )
  }
  show(<Chips />)
  expectOnePerPress(() => screen.getAllByTestId(/^user-dialog-hr-remove-/))
})

const job = {
  company: '',
  role: 'Engineer',
  location: null,
  start: '2020-01',
  end: null,
  current: true,
  technologies: [],
  notes: [],
}
const THREE = {
  ...EMPTY_RESUME_FACTS,
  experience: [job, job, job],
  education: [1, 2, 3].map((n) => ({
    institution: `School ${n}`,
    degree: 'BSc',
    startYear: null,
    endYear: null,
  })),
  languages: ['English', 'Polish', 'Czech'].map((name) => ({ name, level: 'B2' })),
  links: [1, 2, 3].map((n) => ({ label: `Link ${n}`, url: `https://example.com/${n}` })),
} as unknown as ResumeFacts

it.each(['місце роботи', 'освіту', 'мову', 'посилання'])(
  'the resume, «Видалити %s»: one press removes one row',
  (what) => {
    show(
      <ResumeFactsForm
        facts={THREE}
        displayName="Alex Doe"
        disabled={false}
        now={new Date('2026-11-11T12:00:00Z')}
        onSave={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )
    const rows = () => screen.getAllByRole('button', { name: new RegExp(`^Видалити ${what} \\d`) })
    fireEvent.click(rows()[0]!)
    now += 499
    fireEvent.click(rows()[0]!)
    expect(rows()).toHaveLength(2)
    now += 1
    fireEvent.click(rows()[0]!)
    expect(rows()).toHaveLength(1)
  },
)
