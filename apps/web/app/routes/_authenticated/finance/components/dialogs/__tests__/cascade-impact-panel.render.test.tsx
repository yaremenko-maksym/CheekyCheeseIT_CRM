/**
 * task-cascade-preview-ui (task 5) — `CascadeImpactPanel` rendered directly,
 * every branch, both layouts.
 *
 * WHY A SECOND FILE. `cascade-impact-panel.test.tsx` drives the panel through
 * the dialog and asks whether the LOOP works (request → plan → token → 409).
 * This one asks what the panel SHOWS, which is a different question and needs
 * different fixtures: a derivative with no share snapshot, one whose settle is
 * in another currency, one with several warnings at once.
 *
 * BOTH LAYOUTS, ALWAYS. The component renders a table row and a card from the
 * same data and hides one with a Tailwind breakpoint. jsdom applies no CSS, so
 * BOTH are in the DOM here — which is precisely why every assertion names which
 * one it is reading. Testing only the desktop half would leave the entire
 * mobile branch unverified while looking complete; that is what the mutation
 * gate reported before this file existed (74 surviving mutants in one
 * component, nearly all of them in the untested half).
 *
 * The responsive behaviour ITSELF — which layout is actually visible at 320 vs
 * 1440 — is not assertable here for the same reason (no CSS). It was verified
 * by measuring `scrollWidth`/`getBoundingClientRect` in a real Chromium at
 * 320/375/768/1024/1280/1440/1920; see the PR body. The class assertions below
 * pin the two `hidden`/`sm:` switches that carry that behaviour, so the
 * breakpoint cannot be silently changed without this file going red.
 */
import {
  fireEvent,
  render as rtlRender,
  screen,
  within,
  type RenderResult,
} from '@testing-library/react'
import { describe, expect, it, vi, beforeAll } from 'vitest'
import type { ReactElement } from 'react'

import type { CascadeDerivativePlan, CascadeEditPreviewResponse } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

import { CascadeImpactPanel } from '../CascadeImpactPanel'

beforeAll(async () => {
  await loadCatalog('uk')
})

// `CascadeImpactPanel` calls `useLingui()` now — wrap every render (same
// pattern as `cascade-impact-panel.test.tsx`).
function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, { wrapper: I18nTestProvider })
}

function derivative(over: Partial<CascadeDerivativePlan> = {}): CascadeDerivativePlan {
  return {
    id: 'd1',
    type: 'SENIOR_PENDING_PAYOUT',
    receiverName: 'Иван Петров',
    oldAmount: 8000,
    newAmount: 10000,
    recomputedShare: 10000,
    sharePercent: 40,
    currency: 'USDT',
    settledAmount: 0,
    settledCurrency: null,
    remainingToPay: 10000,
    needsReconfirm: false,
    closesObligation: false,
    warnings: [],
    ...over,
  }
}

function preview(
  derivatives: CascadeDerivativePlan[],
  over: Partial<NonNullable<CascadeEditPreviewResponse['plan']>> = {},
): CascadeEditPreviewResponse {
  return {
    editable: true,
    blockedReason: null,
    plan: {
      sourceId: 's1',
      sourceAmountChanged: true,
      oldSourceAmount: 20000,
      newSourceAmount: 25000,
      sourceCurrency: 'USDT',
      derivatives,
      sourceWarnings: [],
      ...over,
    },
    version: 'v1',
  }
}

/** The dialog's own wording for «no answer at all»; the panel just renders what it is handed. */
const NETWORK_TEXT = 'Не вдалося завантажити передперегляд — перевірте з’єднання'

function renderPanel(props: Partial<Parameters<typeof CascadeImpactPanel>[0]> = {}) {
  const onRetry = vi.fn()
  const result = render(
    <CascadeImpactPanel
      preview={preview([derivative()])}
      isLoading={false}
      errorMessage={null}
      onRetry={onRetry}
      staleMessage={null}
      {...props}
    />,
  )
  return { ...result, onRetry }
}

const desktop = () => screen.getByTestId('cascade-derivative-d1')
const mobile = () => screen.getByTestId('cascade-derivative-mobile-d1')
const digits = (el: HTMLElement) => (el.textContent ?? '').replace(/[^\d]/g, '')

describe('CascadeImpactPanel — the source line', () => {
  it('PR-1. shows the amount before and after, in the source currency', () => {
    renderPanel()

    const line = screen.getByTestId('cascade-source-amount')

    expect(digits(line)).toContain('20000')
    expect(digits(line)).toContain('25000')
    expect(line.textContent).toContain('USDT')
  })

  it('PR-2. a warning about the SOURCE row is rendered from the catalog, above the table', () => {
    renderPanel({
      preview: preview([derivative()], {
        sourceWarnings: [{ code: 'SOURCE_SIGNED_INVOICE', params: {} }],
      }),
    })

    expect(
      screen.getByTestId('cascade-source-warning-SOURCE_SIGNED_INVOICE').textContent,
    ).toContain(
      'За цим рядком уже є рахунок, підписаний контрагентом — правка суми не відобразиться в підписаному документі',
    )
  })
})

describe('CascadeImpactPanel — one derivative, both layouts', () => {
  it('PR-3. the senior share reuses the source receiver — the same person', () => {
    renderPanel()

    expect(desktop().textContent).toContain('Сеньйор: Иван Петров')
    expect(mobile().textContent).toContain('Сеньйор: Иван Петров')
  })

  it('PR-4. a drop share is labelled without a name — none is available, and a wrong one is worse', () => {
    // `receiverName: null` is now EXPLICIT. It always had to be for this test to
    // mean what its title says: before UX-7 the fixture silently carried a name
    // and the branch ignored it, so «none is available» described the component's
    // blindness rather than the input.
    renderPanel({
      preview: preview([derivative({ type: 'DROP_PENDING_PAYOUT', receiverName: null })]),
    })

    expect(desktop().textContent).toContain('Частка дропа')
    expect(desktop().textContent).not.toContain('Иван Петров')
    expect(mobile().textContent).toContain('Частка дропа')
    expect(mobile().textContent).not.toContain('Иван Петров')
  })

  it('PR-5. a senior share with no receiver name shows the type alone, not «Синьору undefined»', () => {
    renderPanel({ preview: preview([derivative({ receiverName: null })]) })

    expect(desktop().textContent).not.toContain('Сеньйор')
    expect(desktop().textContent).not.toContain('undefined')
    // And NOT the drop label either: a senior share is not a drop share, and
    // "some label is better than none" is how a receiver gets misattributed.
    expect(desktop().textContent).not.toContain('Частка дропа')
    expect(mobile().textContent).not.toContain('undefined')
  })

  it('PR-41. UX-1 — a SETTLED senior share still names its receiver', () => {
    // THE case this screen exists for: an already-paid share about to be
    // reverted. `settleByAdmin` flips the row IN PLACE, so the snapshot
    // carries its CURRENT type — `SENIOR_INCOME`, not `SENIOR_PENDING_PAYOUT`.
    // Matching only the pending type meant the single most consequential row
    // on the screen — the one whose money is coming back — showed no name.
    renderPanel({
      preview: preview([
        derivative({ type: 'SENIOR_INCOME', needsReconfirm: true, settledAmount: 5000 }),
      ]),
    })

    expect(desktop().textContent).toContain('Сеньйор: Иван Петров')
    expect(mobile().textContent).toContain('Сеньйор: Иван Петров')
  })

  it('PR-42. UX-1 — a SETTLED drop share is still labelled, without inventing a name', () => {
    renderPanel({
      preview: preview([
        derivative({ type: 'PAYOUT_DROP', needsReconfirm: true, receiverName: null }),
      ]),
    })

    // Asserted as "the senior branch did NOT leak into a drop row": checking
    // for «Доля дропа» alone would be vacuous, because that is also exactly
    // what `TYPE_LABEL_MESSAGES.PAYOUT_DROP` prints on the badge. The name stays
    // absent — `CascadeDerivativePlan` carries no receiver, and the SOURCE's
    // receiver is the senior, not the drop.
    expect(desktop().textContent).not.toContain('Сеньйор')
    expect(desktop().textContent).not.toContain('Иван Петров')
    expect(desktop().textContent).toContain('Частка дропа')
  })

  it('PR-44. a settled drop row names itself once, not twice', () => {
    // Nameless on purpose: with a receiver the label reads «Дропу X», which can
    // never collide with the badge, so the duplicate guard this test exists for
    // is only reachable in the nameless case.
    renderPanel({ preview: preview([derivative({ type: 'PAYOUT_DROP', receiverName: null })]) })

    // `TYPE_LABEL_MESSAGES.PAYOUT_DROP` is itself «Частка дропа», so without the
    // duplicate guard the badge and the line under it said the same three words
    // twice. Found by looking at the rendered screen, and pinned here so it
    // cannot come back.
    const occurrences = (desktop().textContent ?? '').split('Частка дропа').length - 1
    expect(occurrences).toBe(1)
  })

  it('PR-45. a PENDING drop row keeps its label — the badge says something else', () => {
    renderPanel({
      preview: preview([derivative({ type: 'DROP_PENDING_PAYOUT', receiverName: null })]),
    })

    // The other side of the same guard: here the badge reads «Ожидаемая выплата
    // дропу», so the label adds information rather than repeating it.
    expect(desktop().textContent).toContain('Очікуваний розрахунок із дропом')
    expect(desktop().textContent).toContain('Частка дропа')
  })

  it('PR-48. UX-7 — a drop share names its receiver too; the server sends it, the screen must not drop it', () => {
    // The asymmetry the spec itself called undesirable (§14.2) and which we
    // then reproduced: after UX-1 the server resolves `receiverName` for EVERY
    // derivative — a live run returned «Viktor Drozhzhyn» for `PAYOUT_DROP` —
    // but the client used it only on the senior branch and drew every drop
    // share anonymously. On a project carrying both shares that is one row with
    // a name and one without, in the same table, from the same data.
    renderPanel({
      preview: preview([derivative({ type: 'PAYOUT_DROP', receiverName: 'Viktor Drozhzhyn' })]),
    })

    expect(desktop().textContent).toContain('Дроп: Viktor Drozhzhyn')
    expect(mobile().textContent).toContain('Дроп: Viktor Drozhzhyn')
  })

  it('PR-46. UX-1 — on an ADMIN_INCOME cascade the share names ITS OWN receiver, not the source’s', () => {
    // The finding that reopened UX-1, reproduced from the live run: the source
    // of an ordinary project income is an `ADMIN_INCOME` whose receiver is the
    // ADMIN, while the senior share belongs to someone else entirely. The panel
    // used to derive the name from the source row, so it printed the admin's
    // name against the senior's money — a WRONG identity, not a missing one, on
    // the screen where an operator decides whose money moves.
    //
    // There is no longer a source-receiver prop to pass: it was deleted with the
    // fix, so the component CANNOT reach for the wrong name. This test pins the
    // positive half — the row prints the identity carried on the row itself.
    renderPanel({
      preview: preview([derivative({ type: 'SENIOR_INCOME', receiverName: 'Nazar Ponomarenko' })]),
    })

    const row = screen.getByTestId('cascade-derivative-d1')
    expect(row.textContent).toContain('Сеньйор: Nazar Ponomarenko')
  })

  it('PR-43. UX-3 — a fully closed row says nothing about a remainder', () => {
    renderPanel({
      preview: preview([
        derivative({ settledAmount: 8000, settledCurrency: 'USDT', remainingToPay: 0 }),
      ]),
    })

    // «осталось 0,00» is not information, it is a line the operator has to read
    // and discard on every already-closed row.
    const cells = within(desktop()).getAllByRole('cell')
    expect(cells[3]?.textContent).toBe('—')
  })

  it('PR-6. both figures of the transition are shown', () => {
    renderPanel()

    expect(digits(desktop())).toContain('8000')
    expect(digits(desktop())).toContain('10000')
    expect(digits(mobile())).toContain('8000')
    expect(digits(mobile())).toContain('10000')
  })

  it('PR-7. no share snapshot ⇒ a dash where the new amount would be, in both layouts', () => {
    renderPanel({
      preview: preview([
        derivative({
          newAmount: null,
          sharePercent: null,
          remainingToPay: null,
          warnings: [{ code: 'NO_SHARE_SNAPSHOT', params: {} }],
        }),
      ]),
    })

    // «10 000» must be gone: there is no recomputed figure, and printing the
    // old one twice would read as "nothing changes".
    expect(digits(desktop())).not.toContain('10000')
    // The dash has to be in the «Было → Стало» CELL. «К доплате» is also a dash
    // on this fixture, so a row-wide assertion passes even when the transition
    // cell prints a fabricated figure instead.
    const cells = within(desktop()).getAllByRole('cell')
    expect(cells[1]?.textContent).toContain('—')
    expect(mobile().textContent).toContain('—')
  })

  it('PR-8. «Виплачено» appears only when something was actually paid', () => {
    renderPanel()

    expect(within(mobile()).queryByText('Виплачено')).toBeNull()

    renderPanel({
      preview: preview([
        derivative({ settledAmount: 5000, settledCurrency: 'USDT', remainingToPay: 5000 }),
      ]),
    })

    const cards = screen.getAllByTestId('cascade-derivative-mobile-d1')
    const withSettle = cards[cards.length - 1]!
    expect(within(withSettle).getByText('Виплачено')).toBeTruthy()
    expect(digits(withSettle)).toContain('5000')
  })

  it('PR-9. a settle in another currency shows ITS currency, and refuses a remainder', () => {
    renderPanel({
      preview: preview([
        derivative({
          settledAmount: 2000,
          settledCurrency: 'UAH',
          remainingToPay: null,
          warnings: [
            {
              code: 'NON_USDT_CURRENCY',
              params: {
                settledCurrencyKnown: 'yes',
                settledAmount: 9000,
                settledCurrency: 'UAH',
                sourceCurrency: 'USDT',
              },
            },
          ],
        }),
      ]),
    })

    // The paid figure is real and belongs on screen; the difference is not
    // computable and must not be invented.
    expect(desktop().textContent).toContain('UAH')
    expect(desktop().textContent).toContain('—')
    expect(mobile().textContent).toContain('UAH')
  })

  it('PR-10. «повернеться в очікування виплати» is shown once per layout, never shared', () => {
    renderPanel({ preview: preview([derivative({ needsReconfirm: true })]) })

    // Two nodes, two ids. One id on two nodes is a strict-mode violation in
    // Playwright and an ambiguous query here — the failure this suffix exists
    // to prevent.
    expect(screen.getByTestId('cascade-derivative-reconfirm-d1')).toBeTruthy()
    expect(screen.getByTestId('cascade-derivative-reconfirm-d1-mobile')).toBeTruthy()
  })

  it('PR-11. a row that is NOT reverting says nothing about reverting', () => {
    renderPanel()

    expect(screen.queryByTestId('cascade-derivative-reconfirm-d1')).toBeNull()
    expect(screen.queryByTestId('cascade-derivative-reconfirm-d1-mobile')).toBeNull()
  })

  it('PR-12. every warning is rendered from the catalog in BOTH layouts, under its own id', () => {
    renderPanel({
      preview: preview([
        derivative({
          warnings: [
            {
              code: 'OVERPAYMENT',
              params: { paid: 'yes', settledAmount: 5000, recomputedShare: 100, currency: 'USDT' },
            },
            { code: 'SIGNED_INVOICE', params: {} },
          ],
        }),
      ]),
    })

    const overpayment = screen.getByTestId('cascade-derivative-warning-d1-OVERPAYMENT')
    // The amounts come through the same formatter as the table (digits + the
    // currency the param names); the sentence is the PAID branch of the select.
    expect(digits(overpayment)).toContain('500000')
    expect(overpayment.textContent).toContain('USDT')
    expect(overpayment.textContent).toContain('рядок залишається оплаченим')
    expect(
      screen.getByTestId('cascade-derivative-warning-d1-SIGNED_INVOICE-mobile').textContent,
    ).toContain(
      'За цим рядком рахунок уже підписано контрагентом — правка не відобразиться в підписаному документі',
    )
  })

  it('PR-13. the mobile card holds no warning block at all when there is nothing to say', () => {
    renderPanel()

    expect(within(mobile()).queryByTestId(/warning/)).toBeNull()
  })

  it('PR-14. several derivatives each get their own row and card', () => {
    renderPanel({
      preview: preview([
        derivative({ id: 'd1' }),
        derivative({ id: 'd2', type: 'DROP_PENDING_PAYOUT' }),
      ]),
    })

    expect(screen.getByTestId('cascade-derivative-d2')).toBeTruthy()
    expect(screen.getByTestId('cascade-derivative-mobile-d2')).toBeTruthy()
  })
})

describe('CascadeImpactPanel — the figures, exactly', () => {
  it('PR-26. a settle with no recorded currency is shown in the row currency, not blank', () => {
    renderPanel({
      preview: preview([derivative({ settledAmount: 5000, settledCurrency: null })]),
    })

    // Read the «Выплачено» CELL, not the whole row: every other cell in it
    // already says USDT, so a row-wide assertion would pass even if this one
    // figure lost its unit.
    const paidCell = within(desktop()).getAllByRole('cell')[2]
    expect(paidCell?.textContent).toContain('USDT')
    expect(paidCell?.textContent).not.toContain('undefined')
  })

  it('PR-27. «К доплате» prints the remainder, and it is not one of the other two figures', () => {
    renderPanel({
      preview: preview([
        derivative({ settledAmount: 5000, settledCurrency: 'USDT', remainingToPay: 4321 }),
      ]),
    })

    // Deliberately a figure that appears nowhere else in the row: if the cell
    // printed the new amount, or a dash, this is what notices.
    expect(digits(desktop())).toContain('4321')
    expect(digits(mobile())).toContain('4321')
  })

  it('PR-28. nothing settled ⇒ the desktop «Виплачено» cell is a dash, not empty', () => {
    renderPanel()

    const cells = within(desktop()).getAllByRole('cell')
    // An empty cell reads as "no data available"; a dash reads as "nothing was
    // paid", which is the fact.
    expect(cells[2]?.textContent).toBe('—')
  })

  it("PR-29. each layout carries ITS OWN badge id — not the other one's", () => {
    renderPanel({ preview: preview([derivative({ needsReconfirm: true })]) })

    // Swapping the two suffixes would leave both ids present and both queries
    // green, while every mobile assertion silently read the desktop node.
    expect(within(desktop()).getByTestId('cascade-derivative-reconfirm-d1')).toBeTruthy()
    expect(within(mobile()).getByTestId('cascade-derivative-reconfirm-d1-mobile')).toBeTruthy()
  })

  it('PR-30. a warning line lives in the layout whose id it carries', () => {
    renderPanel({
      preview: preview([
        derivative({
          warnings: [
            {
              code: 'OVERPAYMENT',
              params: { paid: 'yes', settledAmount: 5000, recomputedShare: 100, currency: 'USDT' },
            },
          ],
        }),
      ]),
    })

    expect(within(desktop()).getByTestId('cascade-derivative-warning-d1-OVERPAYMENT')).toBeTruthy()
    expect(
      within(mobile()).getByTestId('cascade-derivative-warning-d1-OVERPAYMENT-mobile'),
    ).toBeTruthy()
  })

  it('PR-31. a stale plan is not interactive — it is a record, not a control', () => {
    renderPanel({ staleMessage: 'Дані змінилися' })

    // `pointer-events-none` is the behaviour, not the dimming: the plan below a
    // stale banner must not accept a click that would act on a dead figure.
    const dimmed = screen.getByTestId('cascade-plan-body')
    expect(dimmed.className).toContain('pointer-events-none')
  })

  it('PR-32. a fresh plan IS interactive', () => {
    renderPanel()

    expect(screen.getByTestId('cascade-plan-body').className).not.toContain('pointer-events-none')
  })

  it('PR-33. loading wins over a blocked answer — one state at a time', () => {
    renderPanel({
      isLoading: true,
      preview: { editable: false, blockedReason: 'ONCHAIN_DEPOSIT', plan: null, version: null },
    })

    // Showing a refusal for the PREVIOUS amount while the next one is still
    // being computed tells the operator something that is not (yet) true.
    expect(screen.queryByTestId('cascade-blocked-banner')).toBeNull()
    expect(screen.getByTestId('cascade-preview-loading')).toBeTruthy()
  })
})

describe('CascadeImpactPanel — severity is visible, not just present', () => {
  it('PR-34. a blocking warning reads as destructive; a weighable one as a caution', () => {
    renderPanel({
      preview: preview([
        derivative({
          newAmount: null,
          warnings: [
            { code: 'NO_SHARE_SNAPSHOT', params: {} },
            {
              code: 'OVERPAYMENT',
              params: { paid: 'yes', settledAmount: 5000, recomputedShare: 100, currency: 'USDT' },
            },
          ],
        }),
      ]),
    })

    // The two are different kinds of news — one stops the save, the other asks
    // the operator to think — and a single colour for both erases that.
    const blocking = screen.getByTestId('cascade-derivative-warning-d1-NO_SHARE_SNAPSHOT')
    const weighable = screen.getByTestId('cascade-derivative-warning-d1-OVERPAYMENT')
    expect(blocking.className).toContain('text-destructive')
    expect(weighable.className).toContain('text-amber-400')
  })

  it('PR-34b. an obligation-currency mismatch is destructive too — it blocks the save', () => {
    renderPanel({
      preview: preview([
        derivative({
          warnings: [
            {
              code: 'OBLIGATION_CURRENCY_MISMATCH',
              params: { obligationCurrency: 'EUR', sourceCurrency: 'USDT' },
            },
          ],
        }),
      ]),
    })

    // The second member of the blocking set. Written out because a set with one
    // member reads as complete while silently down-grading the other refusal to
    // a caution the operator may dismiss.
    expect(
      screen.getByTestId('cascade-derivative-warning-d1-OBLIGATION_CURRENCY_MISMATCH').className,
    ).toContain('text-destructive')
  })

  it('PR-36. the reverting card is accented too, not only the table row', () => {
    renderPanel({ preview: preview([derivative({ needsReconfirm: true })]) })

    // Mobile is not a lesser rendering: the one accent this screen has must
    // survive the layout the operator most often reads it in.
    expect(mobile().className).toContain('border-amber-500/30')
  })

  it('PR-36b. an ordinary card is NEUTRAL, not borderless — the accent has to mean something', () => {
    renderPanel()

    // If every card lost its neutral surface, the amber one would still stand
    // out and PR-36 would still pass — while the rest of the stack turned into
    // undifferentiated text. The contrast is the signal.
    expect(mobile().className).toContain('border-border')
    expect(mobile().className).not.toContain('border-amber-500/30')
  })

  it('PR-35. the row that will revert is the one marked — the single accent on the screen', () => {
    renderPanel({
      preview: preview([
        derivative({ id: 'd1', needsReconfirm: true }),
        derivative({ id: 'd2', needsReconfirm: false }),
      ]),
    })

    expect(screen.getByTestId('cascade-derivative-d1').className).toContain('border-l-amber-500')
    expect(screen.getByTestId('cascade-derivative-d2').className).not.toContain(
      'border-l-amber-500',
    )
  })
})

describe('CascadeImpactPanel — which layout is which', () => {
  it('PR-15. the table row is hidden below 640px and the card above it', () => {
    renderPanel()

    // The ONE place classes are asserted, and deliberately so: this pair IS the
    // responsive contract (measured in a real browser at seven widths, see the
    // PR). Everything else in this file reads text.
    expect(desktop().className).toContain('hidden')
    expect(desktop().className).toContain('sm:table-row')
    expect(screen.getByTestId('cascade-derivative-mobile-row-d1').className).toContain('sm:hidden')
  })

  it('PR-16. the table header is hidden on mobile too — a header over cards is noise', () => {
    renderPanel()

    const thead = screen.getByTestId('cascade-table-head')
    expect(thead.className).toContain('hidden')
    expect(thead.className).toContain('sm:table-header-group')
  })

  it('PR-17. every column header is a real <th scope="col">', () => {
    renderPanel()

    const headers = screen.getAllByRole('columnheader')
    expect(headers.map((h) => h.textContent)).toEqual([
      'Отримувач',
      'Було → Стало',
      'Виплачено',
      'До доплати',
      'Статус',
    ])
    expect(headers.every((h) => h.getAttribute('scope') === 'col')).toBe(true)
  })
})

describe('CascadeImpactPanel — the states that are not a plan', () => {
  it('PR-18. loading says what is being recomputed, and no plan is shown', () => {
    renderPanel({ isLoading: true })

    expect(screen.getByTestId('cascade-preview-loading').textContent).toContain(
      'Перераховуємо пов’язані виплати',
    )
    expect(screen.queryByTestId('cascade-derivative-d1')).toBeNull()
  })

  it('PR-19. a network failure is named, and retrying calls back', () => {
    const { onRetry } = renderPanel({ errorMessage: NETWORK_TEXT, preview: undefined })
    expect(screen.getByTestId('cascade-preview-retry')).toHaveTextContent('Спробувати ще раз')

    expect(screen.getByTestId('cascade-preview-error').textContent).toContain('перевірте з’єднання')
    fireEvent.click(screen.getByTestId('cascade-preview-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('PR-20. a blocked answer replaces the panel with the server sentence', () => {
    renderPanel({
      preview: {
        editable: false,
        blockedReason: 'LINKED_TO_PAYOUT_REQUEST',
        plan: null,
        version: null,
      },
    })

    expect(screen.getByTestId('cascade-blocked-banner').textContent).toContain(
      'включено до оформленої заявки на виплату',
    )
    expect(screen.queryByTestId('cascade-derivative-d1')).toBeNull()
  })

  it('PR-20b. a payout row is refused with the payout sentence, not the payout-request one', () => {
    renderPanel({
      preview: { editable: false, blockedReason: 'PAYOUT_FAMILY', plan: null, version: null },
    })

    // The two refusals written for this screen sit next to each other in one
    // `Record`; a wrong key returns the WRONG sentence, and both are plausible
    // enough that nobody would notice on a screenshot.
    expect(screen.getByTestId('cascade-blocked-banner').textContent).toContain(
      'підтверджена виконаним переказом',
    )
  })

  it('PR-21. a blocked answer with NO reason still says something, not «undefined»', () => {
    renderPanel({
      preview: { editable: false, blockedReason: null, plan: null, version: null },
    })

    const banner = screen.getByTestId('cascade-blocked-banner')
    expect(banner.textContent).toContain('Правка суми для цього рядка недоступна')
    expect(banner.textContent).not.toContain('undefined')
  })

  it('PR-39. COPY-M-8 — a refusal is announced as a refusal, not as «передперегляд оновлено»', () => {
    renderPanel({
      preview: { editable: false, blockedReason: 'ONCHAIN_DEPOSIT', plan: null, version: null },
    })

    // The banner is not in the live region, so «Предпросмотр обновлён» was the
    // ONLY thing a screen-reader user heard here — the opposite of what the
    // screen says.
    const live = screen.getByTestId('cascade-preview-status')
    expect(live.textContent).not.toContain('оновлено')
    expect(live.textContent).toContain('заборонена')
  })

  it('PR-40. COPY-M-7 — the network banner stacks on mobile, like its neighbour', () => {
    renderPanel({ errorMessage: NETWORK_TEXT, preview: undefined })

    // Measured by the copy reviewer: inline button ⇒ 135px text column ⇒ five
    // lines. The stale banner one block over already solves this with
    // `flex-col sm:flex-row`; parity, not a new pattern.
    const banner = screen.getByTestId('cascade-preview-error')
    expect(banner.className).toContain('flex-col')
    expect(banner.className).toContain('sm:flex-row')
    expect(screen.getByTestId('cascade-preview-retry').className).toContain('w-full')
  })

  it('PR-41. QA-MED-1 — a network failure is announced to a screen reader too, not left silent', () => {
    // SPEC-M-2 (spec-review, PR #613 round 2): QA-MED-1 shipped as a manual,
    // live-reproduced fix (an XHR intercept in a real browser, per the fixing
    // commit's own body) with no automated regression test — the ONE finding
    // among 107/109/110/111/112/113 that landed without one. Before the fix
    // the status branch only handled `isLoading` / `preview.editable` /
    // `preview` — a genuine network failure (`errorMessage` set, `preview`
    // undefined) fell through every branch to the empty string, so a sighted
    // operator saw the red banner (PR-19) while a screen-reader user heard
    // nothing at all. This pins the branch PR-19 cannot see: PR-19 only reads
    // the VISIBLE banner, never the `aria-live` region.
    renderPanel({ errorMessage: NETWORK_TEXT, preview: undefined })

    const live = screen.getByTestId('cascade-preview-status')
    expect(live.textContent).toBe(NETWORK_TEXT)
  })

  it('PR-22. an empty plan says there is nothing to recompute', () => {
    renderPanel({ preview: preview([]) })

    expect(screen.getByTestId('cascade-preview-empty').textContent).toContain(
      'не пов’язана з виплатами',
    )
  })

  it('PR-23. a stale plan stays on screen, dimmed, with one way forward', () => {
    const { onRetry } = renderPanel({ staleMessage: 'Дані змінилися з моменту перегляду' })

    expect(screen.getByTestId('cascade-stale-banner').textContent).toContain('Дані змінилися')
    // Still visible — the operator has to see WHAT went out of date.
    expect(screen.getByTestId('cascade-derivative-d1')).toBeTruthy()
    fireEvent.click(screen.getByTestId('cascade-refresh-preview'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('PR-24. a fresh plan carries no stale banner', () => {
    renderPanel()

    expect(screen.queryByTestId('cascade-stale-banner')).toBeNull()
  })

  it('PR-25. the status line for a screen reader is polite and atomic, not the whole table', () => {
    renderPanel({ isLoading: true })

    const live = screen.getByTestId('cascade-preview-status')
    // Announcing the entire table on every keystroke is worse than announcing
    // nothing — the live region is the one-line status, never the plan.
    expect(live.getAttribute('aria-live')).toBe('polite')
    expect(live.getAttribute('aria-atomic')).toBe('true')
    expect(live.textContent).toContain('Перераховуємо')
  })

  it('PR-37. once the plan is in, the status line says so — silence reads as "still working"', () => {
    renderPanel()

    // A live region that announces the start and never the end leaves a
    // screen-reader user waiting for an update that already happened.
    expect(screen.getByTestId('cascade-preview-status').textContent).toBe('Передперегляд оновлено')
  })

  it('PR-38. with nothing requested at all the status line is empty, not stale', () => {
    renderPanel({ preview: undefined })

    expect(screen.getByTestId('cascade-preview-status').textContent).toBe('')
  })
})
