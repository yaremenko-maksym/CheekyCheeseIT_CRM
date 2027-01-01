/**
 * task-i18n-stage3b (Task 2 / PR2). `HrChipsField` previously had NO
 * dedicated test file — mutation-gate round confirmed this by surviving the
 * `selected`/`available` useMemo derivations (ArrowFunction/MethodExpression
 * mutants): UserDialog's own suite never exercises 2+ HR users at once, so
 * the actual `.map/.find/.filter` logic that turns `selectedIds` into chip
 * objects and the remainder into the "Add HR" dropdown was never directly
 * observed by a test.
 */

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { Trans } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { HrChipsField } from '../HrChipsField'

function hr(id: string, displayName: string): UserProfileDto {
  return {
    id,
    displayName,
    email: `${id}@example.com`,
    avatarUrl: null,
  } as unknown as UserProfileDto
}

const HR_A = hr('hr-a', 'Алла HR')
const HR_B = hr('hr-b', 'Богдан HR')
const HR_C = hr('hr-c', 'Віра HR')

describe('HrChipsField', () => {
  it('renders the empty-state hint when there are no HR users', async () => {
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByText('HR ще немає — спершу додайте HR')).toBeInTheDocument()
  })

  it('COPY-M-10: a caller-supplied emptyStateText replaces the default (ADMIN-only) hint', async () => {
    // RejoinTeamDialog is SENIOR-facing — a SENIOR cannot "add HR"
    // themselves, so it must override the default ADMIN-oriented text.
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
        emptyStateText={<Trans>HR ще немає — зверніться до адміністратора</Trans>}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByText('HR ще немає — зверніться до адміністратора')).toBeInTheDocument()
    expect(screen.queryByText('HR ще немає — спершу додайте HR')).not.toBeInTheDocument()
  })

  it('`selected` resolves selectedIds to the matching HR objects (real .map/.find), skipping stale ids', async () => {
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[HR_A, HR_B, HR_C]}
        // 'hr-ghost' has no matching entry in hrUsers — the `.filter((u):
        // u is UserProfileDto => !!u)` step must drop it, not crash.
        selectedIds={['hr-a', 'hr-ghost', 'hr-c']}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('user-dialog-hr-chip-hr-a')).toHaveTextContent('Алла HR')
    expect(screen.getByTestId('user-dialog-hr-chip-hr-c')).toHaveTextContent('Віра HR')
    expect(screen.queryByTestId('user-dialog-hr-chip-hr-b')).not.toBeInTheDocument()
  })

  it.each([
    {
      chip: 'the only HR, whose chip has no button, can take the focus',
      onlyHr: true,
      focus: '-1',
    },
    { chip: 'a chip with a button leaves the focus to it', onlyHr: false, focus: null },
  ])('CR-L-9: $chip', async ({ onlyHr, focus }) => {
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[HR_A]}
        selectedIds={['hr-a']}
        onChange={vi.fn()}
        required
        onlyHr={onlyHr}
      />,
      { wrapper: I18nTestProvider },
    )
    const chip = screen.getByTestId('user-dialog-hr-chip-hr-a')
    expect(chip.getAttribute('tabindex')).toBe(focus)
    expect(chip.classList.contains('focus-visible:ring-1')).toBe(onlyHr)
  })

  it('backlog 554: an option without an email (a SENIOR reader) shows the name only', async () => {
    await loadCatalog('uk')
    const onChange = vi.fn()
    render(
      <HrChipsField
        hrUsers={[{ id: 'hr-d', displayName: 'Дарина HR' }, HR_B]}
        selectedIds={[]}
        onChange={onChange}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    const [plain, full] = await screen.findAllByRole('option')
    expect(plain).toHaveTextContent(/Дарина HR$/)
    expect(full).toHaveTextContent('hr-b@example.com')
    fireEvent.click(plain!)
    expect(onChange).toHaveBeenCalledWith(['hr-d'])
  })

  it('the search matches the name and the email, never the id', async () => {
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[{ id: 'cafe-01', displayName: 'Дарина HR' }, HR_B]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    const input = screen.getByPlaceholderText('Пошук за ім’ям або email…')
    const found = (text: string) => {
      fireEvent.change(input, { target: { value: text } })
      return screen.queryAllByRole('option').map((o) => o.dataset['testid'])
    }
    expect(found('Дарина')).toEqual(['user-dialog-hr-option-cafe-01'])
    expect(found('hr-b@example')).toEqual(['user-dialog-hr-option-hr-b'])
    expect(found('cafe')).toEqual([])
    expect(found('Богдан HR hr-b@')).toEqual(['user-dialog-hr-option-hr-b'])
  })

  it('the search text names the email only when the list has emails', async () => {
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[
          { id: 'hr-d', displayName: 'Дарина HR' },
          { id: 'hr-e', displayName: 'Єва HR' },
        ]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    fireEvent.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    expect(screen.getByPlaceholderText('Пошук за ім’ям…')).toBeInTheDocument()
  })

  it('CR-H-2: the remove-chip button carries the "Прибрати {name}" aria-label', async () => {
    // mutation-gate survivor: `aria-label={t\`Прибрати ${u.displayName}\`}`
    // (StringLiteral, `t\`\`` loses both the text and the name substitution)
    // — no test read the attribute before this (pattern already established
    // for the identical case in UserRow.test.tsx).
    await loadCatalog('uk')
    render(
      <HrChipsField
        hrUsers={[HR_A, HR_B, HR_C]}
        selectedIds={['hr-a']}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('user-dialog-hr-remove-hr-a')).toHaveAttribute(
      'aria-label',
      'Прибрати Алла HR',
    )
  })

  it('`available` excludes already-selected HR from the add-dropdown options (real .filter)', async () => {
    await loadCatalog('uk')
    const user = (await import('@testing-library/user-event')).default.setup()
    render(
      <HrChipsField
        hrUsers={[HR_A, HR_B, HR_C]}
        selectedIds={['hr-a']}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    expect(screen.getByTestId('user-dialog-hr-option-hr-b')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-hr-option-hr-c')).toBeInTheDocument()
    expect(screen.queryByTestId('user-dialog-hr-option-hr-a')).not.toBeInTheDocument()
  })

  it('the field label shows "HR" with no selection, and "HR (обрано: N)" once N are selected', async () => {
    await loadCatalog('uk')
    const { rerender } = render(
      <HrChipsField
        hrUsers={[HR_A, HR_B]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByText('HR', { selector: 'label, span, div' })).toBeInTheDocument()
    rerender(
      <HrChipsField
        hrUsers={[HR_A, HR_B]}
        selectedIds={['hr-a']}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
    )
    expect(screen.getByText('HR (обрано: 1)')).toBeInTheDocument()
  })

  it('the add-dropdown search placeholder and the "nothing found" empty state are localized', async () => {
    await loadCatalog('uk')
    const user = (await import('@testing-library/user-event')).default.setup()
    render(
      <HrChipsField
        hrUsers={[HR_A, HR_B]}
        selectedIds={[]}
        onChange={vi.fn()}
        required={false}
        onlyHr={false}
      />,
      { wrapper: I18nTestProvider },
    )
    await user.click(screen.getByTestId('user-dialog-hr-add-trigger'))
    const input = screen.getByPlaceholderText('Пошук за ім’ям або email…')
    expect(input).toBeInTheDocument()
    await user.type(input, 'zzz-no-such-name')
    expect(await screen.findByText('Нічого не знайдено')).toBeInTheDocument()
  })
})
