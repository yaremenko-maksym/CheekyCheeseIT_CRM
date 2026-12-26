/**
 * share-slider.tsx — unit tests for `<ShareSlider>`.
 *
 * task-i18n-stage3a (Task 1), fix-round 2 (MUT-1/MUT-2). ZERO tests existed
 * for this file before this round — the fix-round-1 mutation-gate follow-up
 * flagged it in "Remaining gap, itemized" (17 survived / 0 no-coverage on a
 * scoped `mutation:changed` run) as pre-existing debt from Steps 1-7.
 *
 * `companyPct = 100 - value` (`value` is the role's own share). The bar
 * shows "N% <label>" once there's room (≥ 12%), otherwise a bare "N%". From 12% the bare form
 * is rendered too, for a segment narrower than the label (container query).
 * 12 is the EXACT boundary where `>=` and `>` first disagree.
 */
import { render, screen, within } from '@testing-library/react'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ShareSlider } from '../share-slider'

function renderSlider(props: Partial<Parameters<typeof ShareSlider>[0]> = {}) {
  return render(<ShareSlider value={50} onChange={vi.fn()} {...props} />, {
    wrapper: I18nTestProvider,
  })
}

describe('ShareSlider — company/role percentage labels (MUT-1)', () => {
  it('shows both sides with their full label when both are ≥ 12%', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 50 })
    // companyPct = 50, seniorPct = 50 — both above the 12% threshold.
    expect(screen.getByText('50% компанії')).toBeInTheDocument()
    expect(screen.getByText('50% сеньйора')).toBeInTheDocument()
  })

  it('the number field has the visible field border (backlog 230)', async () => {
    await loadCatalog('uk')
    renderSlider()
    expect(screen.getByRole('spinbutton')).toHaveClass('border-input-border')
  })

  it('shows a bare percentage for the SENIOR side when it drops below 12%', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 5 })
    // seniorPct = 5 (<12, bare); companyPct = 95 (≥12, labeled).
    expect(screen.getByText('5%')).toBeInTheDocument()
    expect(screen.queryByText('5% сеньйора')).not.toBeInTheDocument()
    expect(screen.getByText('95% компанії')).toBeInTheDocument()
  })

  it('shows a bare percentage for the COMPANY side when it drops below 12%', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 95 })
    // companyPct = 5 (<12, bare); seniorPct = 95 (≥12, labeled).
    expect(screen.getByText('5%')).toBeInTheDocument()
    expect(screen.queryByText('5% компанії')).not.toBeInTheDocument()
    expect(screen.getByText('95% сеньйора')).toBeInTheDocument()
  })

  it('labels BOTH sides at the exact 12% boundary (the only value >= and > disagree on)', async () => {
    await loadCatalog('uk')
    const { rerender } = render(<ShareSlider value={12} onChange={vi.fn()} />, {
      wrapper: I18nTestProvider,
    })
    // seniorPct = 12 (boundary, labeled); companyPct = 88 (labeled).
    expect(screen.getByText('12% сеньйора')).toBeInTheDocument()
    expect(screen.getByText('88% компанії')).toBeInTheDocument()

    rerender(<ShareSlider value={88} onChange={vi.fn()} />)
    // companyPct = 12 (boundary, labeled); seniorPct = 88 (labeled).
    expect(screen.getByText('12% компанії')).toBeInTheDocument()
    expect(screen.getByText('88% сеньйора')).toBeInTheDocument()
  })

  it('carries the same label in the title attribute (tooltip on truncation)', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 50 })
    expect(within(screen.getByTitle('50% компанії')).getByText('50% компанії')).toBeInTheDocument()
    expect(within(screen.getByTitle('50% сеньйора')).getByText('50% сеньйора')).toBeInTheDocument()
  })

  // PR #1611 round 1 (QA-LOW-1): "15% менеджера" was cut to "15% менедж" at 375 px. From 12% the
  // segment renders both forms and its own width picks one; jsdom applies no CSS, so the classes
  // that make the pick are the contract here (the real width is checked in a browser).
  it('lets a narrow segment fall back to the bare percentage (container query)', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 15, min: 0, role: 'MANAGER' })
    const segment = screen.getByTitle('15% менеджера')
    expect(segment).toHaveClass('@container')
    expect(within(segment).getByText('15% менеджера')).toHaveClass('hidden', '@min-[6rem]:inline')
    expect(within(segment).getByText('15%')).toHaveClass('@min-[6rem]:hidden')
  })

  it('uses the DROP role label instead of the default SENIOR one', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 50, role: 'DROP' })
    expect(screen.getByText('50% дропа')).toBeInTheDocument()
  })

  it('both inputs share the role-aware aria-label', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 50, role: 'DROP' })
    const labeled = screen.getAllByLabelText('Частка дропа у відсотках')
    expect(labeled).toHaveLength(2)
  })
})

// manager-role plan PR 2 pinned the share roles; task-manager-share-slider adds the MANAGER's share
// of net profit (checked by `pnpm typecheck`, which covers test files)
describe('ShareSlider — role prop', () => {
  it('accepts only SENIOR, DROP or MANAGER', () => {
    expectTypeOf<Parameters<typeof ShareSlider>[0]['role']>().toEqualTypeOf<
      'SENIOR' | 'DROP' | 'MANAGER' | undefined
    >()
  })
})

describe('ShareSlider — bar widths and the invalid flag', () => {
  it('sizes each bar segment to its own percentage', async () => {
    await loadCatalog('uk')
    renderSlider({ value: 30 })
    expect(screen.getByTitle('70% компанії')).toHaveStyle({ width: '70%' })
    expect(screen.getByTitle('30% сеньйора')).toHaveStyle({ width: '30%' })
  })

  it('marks the number input invalid only while an error is shown', async () => {
    await loadCatalog('uk')
    const { rerender } = renderSlider({ inputTestId: 'share-input' })
    expect(screen.getByTestId('share-input')).not.toHaveAttribute('aria-invalid')
    rerender(<ShareSlider value={50} onChange={vi.fn()} inputTestId="share-input" error />)
    expect(screen.getByTestId('share-input')).toHaveAttribute('aria-invalid', 'true')
  })
})
