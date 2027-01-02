import { useEffect, useRef, useState } from 'react'
import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'
import { LOCALES, type Locale, type SessionUser } from '@crm/shared'
import { RecordSection } from './RecordSection'
import { SegmentedToggle } from '@/components/ui/segmented-toggle'
import { useAuth } from '@/context/auth'
import { api } from '@/lib/axios'
import { getApiErrorMessage, isUserSavedViewUnavailable } from '@/lib/axios-utils'
import {
  activateLocale,
  consumeLocaleSwitchFocus,
  markLocaleConfirmedByUser,
  requestLocaleSwitchFocus,
} from '@/lib/i18n'
import { dismissUndoOf, UNDO_MOVED, undoToast } from '@/lib/undo-toast'
import { cn } from '@/lib/utils'

/**
 * task-i18n-stage2 (Task 7) — self-service interface language switch, shown
 * only on the viewer's OWN profile overview (`OverviewTab` gates the render
 * on `mode === 'self'` — see there). Two radio-style buttons, uk/en.
 *
 * Deliberately no optimistic switch: `users.locale` on the server (Task 3)
 * is the source of truth, so `activateLocale` (the browser-side catalog
 * swap + `<html lang>` + `pref_locale` cookie — see `@/lib/i18n`) only runs
 * AFTER the PATCH resolves. A request that never reaches the server, or
 * comes back 4xx/5xx, must never leave the UI showing a locale the backend
 * does not know about (spec §4.6 / plan Task 7 Step 2).
 */
// Each language's own name for itself — not translated (a literal, same as
// the plan's Step 2 snippet: "Українська"/"English" name themselves).
// eslint-disable-next-line lingui/no-unlocalized-strings -- language names, not UI copy: a language never needs translating into itself
const LOCALE_LABELS: Record<Locale, string> = { uk: 'Українська', en: 'English' }

const FAILED = msg`Не вдалося змінити мову інтерфейсу. Спробуйте ще раз`

export function LanguageSection({ current }: { current: Locale }) {
  const { user, invalidate } = useAuth()
  const { t } = useLingui()
  // Tracks whether a choice is in flight — dims the wrapper (`opacity-60` +
  // `aria-busy`) and guards re-entry in `choose` below, blocking a second
  // click from firing a second PATCH before the first one's activation +
  // invalidation finished (the exact race the "no optimistic switch" rule
  // above is protecting against). Deliberately NOT wired to
  // `SegmentedToggle`'s `disabled` prop — see `choose`'s comment (UX-M-2).
  // Also deliberately NOT `pointer-events-none` on the wrapper (PR #696
  // fix-round 3, UX-M-3): that class makes the wrapper miss the browser's
  // hit-test, so a real mouse click during `pending` lands on nothing and
  // Chromium drops focus to `<body>` — the exact same symptom UX-M-2 fixed,
  // just via a different trigger. Leaving pointer input on the button and
  // relying on the JS-level guard below keeps the click landing ON the
  // button, so focus never has anywhere else to go.
  const [pending, setPending] = useState(false)
  // fix-round 2 (CI-2, UX-M-3 regression) — see `lib/i18n.ts`'s doc comment
  // on `consumeLocaleSwitchFocus`: `LocaleScopedApp` remounts this whole
  // component on a locale change, recreating the button `choose` below just
  // gave focus to. `wrapperRef` lets the mount effect below re-find that
  // button by testid in the FRESH DOM once it exists.
  const wrapperRef = useRef<HTMLDivElement>(null)

  // Mount-only (not per-render): a remount IS a fresh mount, and this must
  // fire exactly once per one — re-focusing on every re-render would steal
  // focus back from wherever the user moved it to since. (Intentionally
  // omits `current` from deps — react-hooks/exhaustive-deps is not
  // configured in this project's eslint, same precedent as UserDialog.tsx.)
  useEffect(
    () => {
      const wanted = consumeLocaleSwitchFocus()
      // `current`'s type is `Locale` (never `null`), so `wanted !== current`
      // alone already excludes `wanted === null` — that extra disjunct would
      // be a genuinely equivalent mutant (unkillable by any correctly-typed
      // test, fix-round 3 mutation-gate run) if it were still written out.
      if (wanted !== current) return
      // Stryker disable next-line OptionalChaining: wrapperRef.current is always attached by the time a mount effect runs, and once the guard above returns wanted===current, one of SegmentedToggle's two always-rendered buttons — both null checks are unreachable through this component's own render logic, not merely hard to reach through a test.
      // (Longer version: `wrapperRef.current` is always attached by the time a
      // mount effect runs — React sets refs before effects fire — and once the
      // guard above returns, `wanted === current`, one of the two buttons
      // `SegmentedToggle` always renders (`options={LOCALES.map(...)}` in the
      // JSX below), so `.querySelector(...)` always finds it. Fix-round 3
      // mutation-gate run.)
      wrapperRef.current
        ?.querySelector<HTMLButtonElement>(`[data-testid="locale-option-${wanted}"]`)
        ?.focus()
    },
    // Stryker disable next-line ArrayDeclaration: this dependency array is compared by VALUE not reference, so any constant-literal replacement behaves identically to [] — a primitive element is Object.is-equal to itself across every render, genuinely equivalent, not merely hard to reach.
    [],
  )

  async function choose(locale: Locale) {
    // `pending` half is back (PR #696 fix-round 2, UX-M-2) — fix-round 1
    // removed the whole guard as dead code because `SegmentedToggle`'s
    // `disabled` prop (bound to `pending`) made the buttons unclickable at
    // the DOM level while a choice was in flight. That very `disabled` is
    // what UX-M-2 found: Chromium drops DOM focus to `<body>` when a
    // focused button is disabled mid-interaction, and never restores it.
    // `SegmentedToggle` below no longer receives `disabled`, so `pending`
    // is guarded here instead — a second click/keypress while a request is
    // in flight is now a no-op rather than a second PATCH. Covered by the
    // "re-entry guard" unit test below.
    //
    // Stryker disable next-line ConditionalExpression: `locale === current`
    // stays genuinely unreachable through the UI — `SegmentedToggle`'s own
    // onClick (`if (option.value === value) return`) and its keydown
    // handler (`if (target.value !== value) { onChange(target.value) }`)
    // already stop it from ever calling `choose` with the active locale,
    // same as when fix-round 1 removed this exact clause for the same
    // reason. Kept anyway as defence-in-depth for a future caller of
    // `choose` that does not go through `SegmentedToggle` — deleting it
    // would silently re-open that door with nothing left to catch it.
    if (pending || locale === current) return
    setPending(true)
    dismissUndoOf('locale')
    try {
      await api.patch('/users/me', { locale })
      // Both markers below MUST be set before `activateLocale` — that call
      // is what flips `i18n.locale` and triggers `LocaleScopedApp`'s remount
      // (see `lib/i18n.ts` doc comments on both functions).
      markLocaleConfirmedByUser(locale)
      requestLocaleSwitchFocus(locale)
      await activateLocale(locale)
      invalidate()
      undoToast({
        message: msg`Мову інтерфейсу змінено`,
        subject: 'locale',
        undo: async () => {
          const { data: now } = await api.get<SessionUser>('/auth/me')
          // Stryker disable next-line OptionalChaining: equivalent, the switch stands only on the page of who is signed in
          if (now.id !== user?.id || now.locale !== locale) {
            // First the language of the account, then the words in it.
            await activateLocale(now.locale)
            invalidate()
            toast.error(i18n._(UNDO_MOVED))
            return
          }
          await api.patch('/users/me', { locale: current })
          markLocaleConfirmedByUser(current)
          await activateLocale(current)
          invalidate()
        },
        // In the language of the page by then.
        onError: (err) => {
          // The choice is saved: the refetched account activates it.
          if (isUserSavedViewUnavailable(err)) {
            invalidate()
            toast.error(getApiErrorMessage(err))
          } else toast.error(i18n._(FAILED))
        },
      })
    } catch (err) {
      // CR-M-3 follow-up ("точка 3", PR #706 fix-round 3 review): if
      // `activateLocale` throws after a successful PATCH, the focus request
      // queued above would otherwise sit unconsumed and steal focus on some
      // LATER, unrelated mount of this component. Discard it here — a no-op
      // when nothing was queued (e.g. the PATCH itself failed, before this
      // line ever ran).
      consumeLocaleSwitchFocus()
      // The choice is saved: the refetched account activates it.
      if (isUserSavedViewUnavailable(err)) {
        invalidate()
        toast.error(getApiErrorMessage(err))
        return
      }
      // Fixed catalog string, NOT `getApiErrorMessage(err)` — that helper
      // can surface a Russian `STATUS_MESSAGES` string or backend message
      // (copy-review COPY-H-1, PR #696 fix-round 1). This toast has exactly
      // one scenario ("could not save the language choice"), so a catalog
      // string beats trying to relay whatever the backend said.
      toast.error(i18n._(FAILED))
    } finally {
      setPending(false)
    }
  }

  return (
    <RecordSection title={<Trans>Мова інтерфейсу</Trans>}>
      {/* Wrapper carries the pending state instead of `disabled` on
            `SegmentedToggle` (UX-M-2, PR #696 fix-round 2): a disabled
            button loses DOM focus to `<body>` in Chromium and it is never
            restored. `opacity-60` signals the wait visually; `aria-busy`
            announces it to assistive tech. Deliberately no
            `pointer-events-none` here (UX-M-2's first attempt, reverted in
            fix-round 3 as UX-M-3): blocking the hit-test the same way
            `disabled` blocked it reproduces the identical `<body>`
            focus-loss on a second real mouse click during `pending`, just
            through a different mechanism. Clicks stay routed to the
            button; re-entry is guarded in `choose` above instead. */}
      <div
        ref={wrapperRef}
        aria-busy={pending}
        data-testid="locale-switcher-wrapper"
        className={cn(pending && 'opacity-60')}
      >
        <SegmentedToggle
          value={current}
          onChange={choose}
          options={LOCALES.map((locale) => ({
            value: locale,
            label: LOCALE_LABELS[locale],
          }))}
          ariaLabel={t`Мова інтерфейсу`}
          testId="locale-option"
          layoutId="locale-switcher"
          className="w-fit"
        />
      </div>
    </RecordSection>
  )
}
